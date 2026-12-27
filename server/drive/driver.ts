import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import type { H3Event } from 'h3';
import type { Card } from '../../board/card.js';
import { sessionOf } from '../gate/gate.js';
import type { Store } from '../gate/store.js';
import { canWrite } from '../gate/write.js';
import { boardStore, boardWrites } from '../plugins/request-gate.js';
import { validText, type Row, type Write } from './ledger.js';
import { runVerb } from './verbs.js';

// lstart survives exec. A reused numeric PID alone is never authority to signal.
function start(pid: number): string | null {
  try {
    return (
      execFileSync('/bin/ps', ['-p', String(pid), '-o', 'lstart='], {
        encoding: 'utf8',
        env: { LC_ALL: 'C' },
        timeout: 2000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim() || null
    );
  } catch {
    return null;
  }
}

// EPERM is a group owned by someone else. Once a group is gone or
// inaccessible we must never use that number again, even for escalation.
function group(pid: number, signal: NodeJS.Signals | 0 = 0): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ESRCH' || code === 'EPERM') return false;
    throw err;
  }
}

async function retire(child: string): Promise<number | null> {
  const { pid, stamp } = JSON.parse(child);
  if (!Number.isSafeInteger(pid) || pid <= 1 || !stamp) throw new Error('Invalid process record');
  if (!group(pid)) return null;
  const actual = start(pid);
  if (actual && actual !== stamp) return null;
  if (actual && !group(pid, 'SIGTERM')) return null;
  const deadline = Date.now() + 5000;
  while (group(pid)) {
    if (Date.now() >= deadline) {
      // A helper can outlive its leader. There is no longer proof of who
      // owns that group. Keep the pane closed, without signalling it.
      if (!actual) return pid;
      const current = start(pid);
      if (!current) return pid;
      if (current !== stamp || !group(pid, 'SIGKILL')) return null;
      return group(pid) ? pid : null;
    }
    await delay(50);
  }
  return null;
}

type Lookup = (key: string, own?: string) => Card | undefined;

export class Driver {
  private readonly recovering = new Map<string, Promise<void>>();
  private readonly tails = new Map<string, Promise<void>>();
  private readonly waiters: Array<() => void> = [];
  private active = 0;

  constructor(
    private readonly store: Store,
    private readonly enabled: boolean,
    private readonly lookup: Lookup,
    private readonly env = process.env,
    private readonly changed = () => {},
    private readonly readFleet: () => Promise<boolean> = async () => false,
  ) {
    // Read-only boards own cleanup too. A helper left over from a crash
    // must not type when its input box clears.
    const panes = new Map<string, Row[]>();
    for (const row of store.ledger.running()) {
      const rows = panes.get(row.pane) ?? [];
      rows.push(row);
      panes.set(row.pane, rows);
    }
    for (const [pane, rows] of panes) {
      store.ledger.retiringPane(pane, true);
      const ready = this.recover(pane, rows);
      this.recovering.set(pane, ready);
      void ready.catch(() => console.error('Board could not retire a previous write'));
    }
  }

  private async recover(pane: string, rows: Row[]): Promise<void> {
    const ledger = this.store.ledger;
    const waiting = new Map<string, number>();
    await Promise.all(
      rows.map(async (row) => {
        const pid = row.child ? await retire(row.child) : null;
        if (pid) waiting.set(row.id, pid);
        ledger.finish(row.id, { state: 'unsure', reason: 'Board restarted. Look at the pane' }, !!pid);
      }),
    );
    this.recovering.delete(pane);
    // The first wait is bounded. After that an orphan only needs a group
    // probe: we have no authority to signal it or to trust a new leader.
    const drain = () => {
      for (const [id, pid] of waiting) {
        if (group(pid)) continue;
        ledger.finish(id, { state: 'unsure', reason: 'Board restarted. Look at the pane' });
        waiting.delete(id);
      }
      if (waiting.size) setTimeout(drain, 1000).unref();
      else ledger.retiringPane(pane, false);
      this.changed();
    };
    drain();
  }

  private check(w: Write, own?: string): Card {
    if (this.store.ledger.blocked(w.pane)) throw new Error('Waiting for the previous write process to exit');
    const card = this.lookup(w.pane, own);
    if (
      typeof w.action !== 'string' ||
      !card ||
      card.key !== w.pane ||
      card.session !== w.session ||
      card.actions[w.action] !== null ||
      (w.action !== 'fork' && card.pane?.roostId !== w.pane)
    )
      throw new Error('Action unavailable');
    if (['approve', 'deny', 'option'].includes(w.action)) {
      if (!w.fingerprint || w.fingerprint !== card.dialog?.fingerprint) throw new Error('Dialog changed');
    } else if (w.fingerprint !== undefined) throw new Error('Unexpected dialog');
    if (w.action !== 'pin' && w.action !== 'unpin' && !w.session) throw new Error('Missing session');
    if (w.action === 'stop' && (w.turn !== card.turn || !Number.isSafeInteger(w.turn))) throw new Error('Turn changed');
    if (w.action === 'option' && (!Number.isSafeInteger(w.option) || w.option! < 1)) throw new Error('Invalid option');
    return card;
  }

  async write(session: string | undefined, key: unknown, input: Write): Promise<Row> {
    if (!session || !canWrite(this.store, this.enabled, session, key)) throw new Error('Write refused');
    // Only frozen action fields enter the digest. In particular the key
    // is a credential, never a ledger column.
    const w = { ...input };
    if (
      Object.keys(w).some(
        (k) => !['id', 'action', 'pane', 'session', 'text', 'turn', 'option', 'fingerprint'].includes(k),
      ) ||
      typeof w.id !== 'string' ||
      !w.id ||
      typeof w.action !== 'string' ||
      typeof w.pane !== 'string' ||
      !w.pane ||
      (w.text !== undefined && typeof w.text !== 'string') ||
      (w.session !== null && typeof w.session !== 'string') ||
      (w.turn !== undefined && !Number.isSafeInteger(w.turn)) ||
      (w.option !== undefined && !Number.isSafeInteger(w.option)) ||
      (w.fingerprint !== undefined && typeof w.fingerprint !== 'string')
    )
      throw new Error('Invalid write');
    await this.recovering.get(w.pane);
    if (!canWrite(this.store, this.enabled, session, key)) throw new Error('Write refused');
    const ledger = this.store.ledger;
    const prior = ledger.take(w, session, () => this.check(w));
    if (prior) return prior;
    if (['reply', 'queue', 'sendNow', 'rename'].includes(w.action) && !validText(w.text)) {
      const refused = ledger.finish(w.id, {
        state: 'failed',
        delivery: 'none',
        reason: 'Not sent: invalid or oversized text',
      });
      this.changed();
      return refused;
    }
    if (w.action === 'queue') {
      this.changed();
      return ledger.row(w.id)!;
    }
    // A waiter joins the global pool only at the head of its pane. Otherwise
    // four replies to one slow pane could keep every other pane waiting.
    const previous = this.tails.get(w.pane);
    const task = this.dispatch(previous, session, key, w);
    const pending = setTimeout(() => this.changed(), 2000);
    const tail = task.then(
      () => {},
      () => {},
    );
    this.tails.set(w.pane, tail);
    try {
      return await task;
    } finally {
      clearTimeout(pending);
      if (this.tails.get(w.pane) === tail) this.tails.delete(w.pane);
      this.changed();
    }
  }

  private async dispatch(previous: Promise<void> | undefined, session: string, key: unknown, w: Write): Promise<Row> {
    await previous;
    if (this.active === 4) await new Promise<void>((resolve) => this.waiters.push(resolve));
    else this.active++;
    const ledger = this.store.ledger;
    let released = false;
    try {
      // The last published status can still show the pane at rest even
      // after roost has begun a turn. A waiting writer needs a later sample.
      if (previous && !(await this.readFleet())) throw new Error('Fleet read failed');
      // A browser can be removed during the sample. Pins have no later
      // process-release check to catch a revoked key.
      if (!canWrite(this.store, this.enabled, session, key)) throw new Error('Write refused');
      const card = this.check(w, w.id);
      if (w.action === 'pin' || w.action === 'unpin') {
        ledger.pin(w.pane, w.action === 'pin');
        return ledger.finish(w.id, { state: 'done', reason: w.action === 'pin' ? 'Pinned' : 'Unpinned' });
      }
      const r = await runVerb(w, session, card, this.env, (pid) => {
        const stamp = start(pid);
        if (!stamp || !canWrite(this.store, this.enabled, session, key)) throw new Error('Launch refused');
        this.check(w, w.id);
        ledger.record(w.id, JSON.stringify({ pid, stamp }));
        released = true;
      });
      return ledger.finish(w.id, r);
    } catch {
      // A persistence failure after release must never turn into permission
      // to try again, even if we lost the result.
      if (released) return ledger.finish(w.id, { state: 'unsure', reason: 'Look at the pane' });
      return ledger.finish(w.id, { state: 'failed', delivery: 'none', reason: 'Write refused before launch' });
    } finally {
      const next = this.waiters.shift();
      if (next) next();
      else this.active--;
    }
  }
}

let driver: Driver | undefined;
export function startDriver(lookup: Lookup, changed: () => void, readFleet: () => Promise<boolean>): void {
  if (boardStore) driver = new Driver(boardStore, boardWrites, lookup, process.env, changed, readFleet);
}

export function drive(event: H3Event, key: unknown, w: Write) {
  const session = sessionOf(event);
  if (!boardStore || !driver || !canWrite(boardStore, boardWrites, session, key)) throw new Error('Write refused');
  return driver.write(session, key, w);
}

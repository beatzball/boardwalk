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

function alive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw e;
  }
}

async function retire(child: string): Promise<void> {
  const { pid, stamp } = JSON.parse(child);
  if (!Number.isSafeInteger(pid) || pid <= 1 || !stamp) throw new Error('Invalid process record');
  if (!alive(pid)) return;
  const actual = start(pid);
  if (actual && actual !== stamp) return;
  // A missing leader can leave descendants. Wait for that group to drain
  // without signalling a process whose identity cannot be verified.
  const signal = (sig: NodeJS.Signals) => {
    try {
      process.kill(-pid, sig);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
    }
  };
  if (actual) signal('SIGTERM');
  const deadline = Date.now() + 5000;
  while (alive(pid)) {
    if (Date.now() >= deadline) {
      const current = start(pid);
      if (current === stamp) signal('SIGKILL');
      else if (current) return;
    }
    await delay(25);
  }
}

export class Driver {
  private readonly ready: Promise<void>;
  private readonly tails = new Map<string, Promise<void>>();
  private readonly waiters: Array<() => void> = [];
  private active = 0;

  constructor(
    private readonly store: Store,
    private readonly enabled: boolean,
    private readonly lookup: (key: string) => Card | undefined,
    private readonly env = process.env,
    private readonly changed = () => {},
  ) {
    this.ready = enabled ? this.recover() : Promise.resolve();
    // A cleanup failure keeps the gate closed. Surface it to every caller,
    // including one that arrives long after startup completed.
    void this.ready.catch(() => console.error('Board could not retire previous writes'));
  }

  private async recover(): Promise<void> {
    // Every row here predates this board. A missing group or an open gate
    // is no proof of delivery. Recovery never calls the dispatch path.
    const rows = this.store.ledger.running();
    await Promise.all(rows.map((row) => row.child && retire(row.child)));
    for (const row of rows)
      this.store.ledger.finish(row.id, { state: 'unsure', reason: 'Board restarted. Look at the pane' });
    if (rows.length) this.changed();
  }

  private check(w: Write): Card {
    const card = this.lookup(w.pane);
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
    await this.ready;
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
      if (!canWrite(this.store, this.enabled, session, key)) throw new Error('Write refused');
      const card = this.check(w);
      if (w.action === 'pin' || w.action === 'unpin') {
        ledger.pin(w.pane, w.action === 'pin');
        return ledger.finish(w.id, { state: 'done', reason: w.action === 'pin' ? 'Pinned' : 'Unpinned' });
      }
      const r = await runVerb(w, session, card, this.env, (pid) => {
        const stamp = start(pid);
        if (!stamp || !canWrite(this.store, this.enabled, session, key)) throw new Error('Launch refused');
        this.check(w);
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
export function startDriver(lookup: (key: string) => Card | undefined, changed: () => void): void {
  if (boardStore) driver = new Driver(boardStore, boardWrites, lookup, process.env, changed);
}

export function drive(event: H3Event, key: unknown, w: Write) {
  const session = sessionOf(event);
  if (!boardStore || !driver || !canWrite(boardStore, boardWrites, session, key)) throw new Error('Write refused');
  return driver.write(session, key, w);
}

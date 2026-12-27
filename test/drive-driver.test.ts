import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterAll, afterEach, expect, it, vi } from 'vitest';
import { paneCard } from '../server/board/build.js';
import { allowed } from '../server/drive/rules.js';
import { facts } from './lib/fleet-facts.js';
import { Store } from '../server/gate/store.js';
import { Driver } from '../server/drive/driver.js';
import { command, result } from '../server/drive/verbs.js';
import { card } from './lib/cards.js';

const dir = mkdtempSync(join(tmpdir(), 'drive-'));
const store = Store.open(dir);
const { id, key } = store.createSession(Date.now(), 'write');
const pane = 'p-test';
const write = { id: 'first', action: 'reply', pane, session: 'agent', text: '-hello\n$(false)' } as const;
const target = card({ key: pane, session: 'agent', actions: { reply: null } });
const log = join(dir, 'log');
const env = { PATH: process.env.PATH, ROOST_HOME: dir, ROOST_SOCKET_FLAG: '-L', ROOST_SOCKET: 'test' };
afterAll(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});
const driver = new Driver(store, true, () => target, env);
beforeEach(() => {
  mkdirSync(join(dir, 'bin'), { recursive: true });
  writeFileSync(log, '');
  writeFileSync(
    join(dir, 'bin/roost'),
    `#!/bin/sh
printf '%s\\n' "$@" >> "${log}"
cat >> "${log}"
echo '{"started":true,"turn":5}'
`,
    { mode: 0o700 },
  );
});
afterEach(() => {
  target.session = 'agent';
});

it('checks rights before looking up an ID, sends once and keeps text out of results and audit', async () => {
  for (const [session, token] of [
    [undefined, key],
    [id, undefined],
    [id, 'wrong'],
    [store.createSession().id, key],
  ]) {
    await expect(driver.write(session, token, write)).rejects.toThrow();
  }
  await expect(new Driver(store, false, () => target, env).write(id, key, write)).rejects.toThrow();
  const [first, duplicate] = await Promise.all([driver.write(id, key, write), driver.write(id, key, write)]);
  expect(duplicate.state).toBe('running');
  expect(first).toMatchObject({ state: 'done', turn: 5, text: null });
  expect(await driver.write(id, key, write)).toEqual(first);
  await expect(driver.write(id, key, { ...write, text: 'different' })).rejects.toThrow();
  expect(readFileSync(log, 'utf8')).toBe(
    [
      'send',
      '--json',
      '--from',
      'board:' + id.slice(0, 8),
      '--expect-session',
      'agent',
      '--input-wait',
      '30',
      pane,
      write.text,
      '',
    ].join('\n'),
  );
  expect(store.auditRows().filter((r) => r.write_id === write.id)).toHaveLength(1);
  expect(JSON.stringify(store.auditRows())).not.toContain('hello');
});

it('refuses oversized text before launch and rechecks a waiting write', async () => {
  const before = readFileSync(log, 'utf8');
  expect((await driver.write(id, key, { ...write, id: 'big', text: 'é'.repeat(32769) })).state).toBe('failed');
  const pending = driver.write(id, key, { ...write, id: 'changed' });
  await Promise.resolve();
  target.session = 'other';
  expect((await pending).state).toBe('failed');
  expect(readFileSync(log, 'utf8')).toBe(before);
});

it.each([
  [0, '{"started":false}', 'done'],
  [0, '{}', 'unsure'],
  [4, '', 'done'],
  [1, '{"delivery":"none"}', 'failed'],
  [1, '{"delivery":"sent"}', 'unsure'],
  [1, '{"delivery":"maybe"}', 'unsure'],
  [1, '{}', 'unsure'],
  [1, 'bad', 'unsure'],
  [0, 'bad', 'unsure'],
] as const)('maps %s %s without echoing a reply', (code, stdout, state) => {
  const r = result(write, { code, stdout, stderr: write.text, outcome: code ? 'exit' : 'ok' });
  expect(r.state).toBe(state);
  expect(r.reason).not.toContain('hello');
});

it.each(['timeout', 'capped', 'not-found', 'error'] as const)('maps %s', (outcome) => {
  expect(result(write, { outcome, code: null, stdout: '', stderr: '' }).state).toBe(
    ['timeout', 'capped'].includes(outcome) ? 'unsure' : 'failed',
  );
});

it.each([
  ['approve', 0, 'Approved'],
  ['deny', 0, 'Denied'],
  ['option', 0, 'Option 2'],
  ['approve', 6, 'Already answered'],
  ['deny', 7, 'now asks'],
  ['option', 8, 'in its pane'],
  ['option', 9, 'in its pane'],
  ['approve', 10, 'Look at the pane'],
  ['stop', 0, 'Stopped'],
  ['close', 0, 'Closed'],
  ['fork', 0, 'Starting'],
  ['reply', 3, 'dialog'],
  ['reply', 6, 'input box'],
  ['reply', 9, 'new turn'],
  ['reply', 10, 'agent left'],
  ['reply', 11, 'another conversation'],
] as const)('%s exit %i has a safe message', (action, code, words) => {
  const fingerprint = ['approve', 'deny', 'option'].includes(action) ? 'fp' : undefined;
  const r = result(
    { ...write, action, fingerprint, option: 2 },
    {
      code,
      outcome: code ? 'exit' : 'ok',
      stdout: JSON.stringify({ started: true, delivery: code ? 'none' : 'sent' }),
      stderr: write.text,
    },
  );
  expect(r.reason).toContain(words);
  expect(r.state).toBe(!code ? 'done' : fingerprint && code === 10 ? 'unsure' : 'failed');
});

it('answers by fingerprint even across tabs and never retries an unknown result', async () => {
  const request = { kind: 'permission', fingerprint: 'fp', harness: 'claude', options: null, answered: null };
  const blocked = facts({ sessionId: 'agent', roostId: pane, shell: false }, { state: 'blocked', dialog: request });
  const live = (_pane: string, own?: string) => {
    const current = paneCard(blocked, Date.now(), dir);
    // The detail read established that this exact request is complete.
    current.dialog = { kind: request.kind, fingerprint: request.fingerprint, openedAt: 1, answerable: true, why: null };
    store.ledger.decorate(current, own);
    current.actions = allowed(current, blocked, true, Date.now());
    return current;
  };
  const run = new Driver(store, true, live, env);
  writeFileSync(
    join(dir, 'bin/roost'),
    `#!/bin/sh
echo key >> "${log}"
exit 10
`,
  );
  const answer = { id: 'a', pane, session: 'agent', action: 'approve', fingerprint: 'fp' } as const;
  const pending = run.write(id, key, answer);
  const tab = store.createSession(Date.now(), 'write');
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(live(pane).actions.approve).toBeTruthy();
  await expect(run.write(tab.id, tab.key, { ...answer, action: 'deny', id: 'b' })).rejects.toThrow();
  expect((await pending).state).toBe('unsure');
  const dialog = live(pane);
  expect(dialog.dialog?.answerable).toBe(false);
  dialog.dialog!.fingerprint = 'another';
  dialog.dialog!.answerable = true;
  store.ledger.decorate(dialog);
  expect(dialog.dialog?.answerable).toBe(true);
  expect(readFileSync(log, 'utf8').match(/^key$/gm)).toHaveLength(1);
});

it('uses the session, turn and fingerprint seen at the press', () => {
  expect(command({ ...write, action: 'stop', turn: 7 }, id, target)).toEqual([
    'interrupt',
    '--json',
    '--expect-session',
    'agent',
    '--turn',
    '7',
    pane,
  ]);
  expect(command({ ...write, action: 'close' }, id, target)).toEqual([
    'close',
    '--json',
    '--expect-session',
    'agent',
    pane,
  ]);
  expect(command({ ...write, action: 'option', option: 2, fingerprint: 'abc' }, id, target)).toEqual([
    'answer',
    '--json',
    '--expect',
    'abc',
    pane,
    '--option',
    '2',
  ]);
  expect(command({ ...write, afterTurn: 4 }, id, target).slice(-4)).toEqual(['--expect-turn', '4', pane, write.text]);
});

it('orders writes by pane, rechecks the head, and limits simultaneous panes to four', async () => {
  const { existsSync } = await import('node:fs');
  const track = join(dir, 'order');
  writeFileSync(
    join(dir, 'bin/roost'),
    `#!/bin/sh
for arg do last=$arg; done
echo "$last" >> "${track}"
while [ ! -f "${dir}/$last" ]; do sleep 0.03; done
echo '{"started":false}'
`,
  );
  const pool = new Driver(
    store,
    true,
    (p) => card({ key: p, session: 'agent', actions: { reply: null } }),
    env,
    () => {},
    async () => true,
  );
  const submit = (p: string, text: string) => pool.write(id, key, { ...write, pane: p, id: text, text });
  const jobs = [
    submit('p-a', 'one'),
    submit('p-a', 'two'),
    submit('p-b', 'three'),
    submit('p-c', 'four'),
    submit('p-d', 'five'),
    submit('p-e', 'six'),
  ];
  const seen = () => (existsSync(track) ? readFileSync(track, 'utf8').trim().split('\n') : []);
  try {
    await expect.poll(() => seen().sort(), { timeout: 10000 }).toEqual(['five', 'four', 'one', 'three']);
    writeFileSync(join(dir, 'one'), '');
    await expect.poll(seen, { timeout: 10000 }).toContain('six');
    expect(seen()).not.toContain('two');
  } finally {
    for (const name of ['one', 'two', 'three', 'four', 'five', 'six']) writeFileSync(join(dir, name), '');
    expect((await Promise.all(jobs)).map((r) => r.state)).toEqual(Array(6).fill('done'));
  }
  expect(seen().indexOf('one')).toBeLessThan(seen().indexOf('two'));
});

it('checks the key again when a stored write reaches the head', async () => {
  const visitor = store.createSession(Date.now(), 'write');
  const run = new Driver(store, true, () => target, env);
  writeFileSync(
    join(dir, 'bin/roost'),
    `#!/bin/sh
while [ ! -f "${dir}/front" ]; do sleep 0.03; done
echo '{"started":false}'
`,
  );
  const blocker = run.write(id, key, { ...write, id: 'front', text: 'front' });
  const pending = run.write(visitor.id, visitor.key, { ...write, id: 'revoked' });
  await new Promise<void>((r) => setImmediate(r));
  expect(store.ledger.row('revoked')?.state).toBe('running');
  store.removeBrowser(visitor.id);
  writeFileSync(join(dir, 'front'), '');
  await blocker;
  expect((await pending).state).toBe('failed');
});

it('holds a queued reply across session changes and does not start it on a read board', async () => {
  const busy = card({ key: pane, session: 'agent', actions: { queue: null } });
  const run = new Driver(store, true, () => busy, env);
  const item = { ...write, action: 'queue', id: 'later' } as const;
  expect((await run.write(id, key, item)).state).toBe('queued');
  busy.session = 'another';
  store.ledger.decorate(busy);
  expect(busy.queue).toMatchObject({ count: 1, held: expect.any(String) });
  expect(JSON.stringify(busy)).not.toContain(write.text);
  const off = new Driver(store, false, () => busy, env);
  await expect(off.write(id, key, item)).rejects.toThrow();
  expect(store.ledger.row(item.id)?.state).toBe('queued');
});

it('keeps pins on disk and removes failed text on dismissal without freeing the ID', async () => {
  const run = new Driver(store, true, () => card({ key: pane, session: 'agent', actions: { pin: null } }), env);
  await run.write(id, key, { id: 'pin', pane, action: 'pin', session: 'agent' });
  await driver.write(id, key, { ...write, id: 'to-dismiss', text: 'too large'.repeat(8192) });
  const second = Store.open(dir);
  try {
    const copy = card({ key: pane });
    second.ledger.decorate(copy);
    expect(copy.pinned).toBe(true);
    second.ledger.dismiss('to-dismiss');
    expect(second.ledger.row('to-dismiss')?.text).toBeNull();
    expect(second.ledger.row('to-dismiss')?.state).toBe('failed');
  } finally {
    second.close();
  }
});

it.each(['working', 'failed', 'in flight', 'expired', 'stopped', 'revoked'])(
  'waits for a read begun after the first turn, then refuses on %s',
  async (outcome) => {
    const { FleetSource } = await import('../server/board/fleet-source.js');
    const { recordedPane, snapshot } = await import('./lib/fleet-facts.js');
    const request = { ...write, pane: 'p-wait', text: 'typed' };
    const p = recordedPane('%1', { roostId: request.pane, sessionId: 'agent', state: 'idle', shell: false });
    const panes = [p];
    if (outcome === 'expired') {
      for (let n = 2; n <= 5; n++) panes.push({ ...p, id: '%' + n, roostId: 'p-slot-' + n });
    }
    const idle = snapshot(panes, { startedAt: Date.now(), panesAt: Date.now() });
    let release!: (answer: typeof idle) => void;
    const held = new Promise<typeof idle>((resolve) => {
      release = resolve;
    });
    let stale!: (answer: typeof idle) => void;
    const earlier = new Promise<typeof idle>((resolve) => {
      stale = resolve;
    });
    let reads = 0;
    const fleet = new FleetSource({
      marks: store,
      now: Date.now,
      home: dir,
      project: async () => null,
      fileStamp: async () => null,
      summarise: async () => {
        throw new Error('No transcript');
      },
      reader: {
        read: async () => {
          if (++reads === 1) return idle;
          return outcome === 'in flight' && reads === 2 ? earlier : held;
        },
        readEventLog: async () => ({ ok: false, end: 'log-off', warnings: [], lines: [], cursor: null, skipped: 0 }),
        followEvents: () => ({ stop() {} }),
        readReply: async () => ({ ok: false, warnings: [] }),
      },
    });
    const runner = new Driver(
      store,
      true,
      (p, own) => fleet.writeCard(p, own),
      env,
      () => {},
      () => fleet.readForWrite(),
    );
    fleet.start();
    try {
      await fleet.ready();
      const open = join(dir, 'slot-open');
      writeFileSync(
        join(dir, 'bin/roost'),
        `#!/bin/sh
for arg do last=$arg; done
echo "$last" >> "${log}"
if [ "$last" = busy ]; then
  while [ ! -f "${open}" ]; do sleep 0.03; done
fi
echo '{"started":true,"turn":10}'
`,
      );
      if (outcome === 'expired') vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const visitor = outcome === 'revoked' ? store.createSession(Date.now(), 'write') : null;
      const before = outcome === 'in flight' ? fleet.readForWrite() : undefined;
      const one = runner.write(id, key, { ...request, id: 'one-' + outcome });
      const two = visitor
        ? runner.write(visitor.id, visitor.key, {
            action: 'pin',
            id: 'two-' + outcome,
            pane: request.pane,
            session: 'agent',
          })
        : runner.write(id, key, { ...request, id: 'two-' + outcome });
      expect((await one).state).toBe('done');
      expect(reads).toBe(2);
      if (before) {
        stale(idle);
        expect(await before).toBe(true);
        expect(reads).toBe(3);
      }
      expect(store.ledger.row('two-' + outcome)?.child).toBeNull();
      if (visitor) {
        expect(fleet.writeCard(request.pane)?.pinned).toBe(false);
        store.removeBrowser(visitor.id);
        release(idle);
        expect(await two).toMatchObject({ state: 'failed', delivery: 'none' });
        expect(fleet.writeCard(request.pane)?.pinned).toBe(false);
        return;
      }
      if (outcome === 'stopped') {
        const next = fleet.readForWrite();
        fleet.stop();
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(store.ledger.row('two-' + outcome)?.state).toBe('failed');
        expect(await next).toBe(false);
        expect(await two).toMatchObject({ state: 'failed', delivery: 'none' });
        return;
      }
      if (outcome === 'expired') {
        // Occupy the other three slots. Only expiry can admit the fifth pane.
        const submit = (n: number) =>
          runner.write(id, key, { ...write, pane: 'p-slot-' + n, id: 'slot-' + n, text: n === 5 ? 'free' : 'busy' });
        const busy = [submit(2), submit(3), submit(4)];
        const free = submit(5);
        try {
          await vi.advanceTimersByTimeAsync(14_999);
          expect(store.ledger.row('two-expired')?.state).toBe('running');
          expect(store.ledger.row('slot-5')?.child).toBeNull();
          await vi.advanceTimersByTimeAsync(1);
          expect(store.ledger.row('two-expired')).toMatchObject({ state: 'failed', delivery: 'none' });
          expect((await free).state).toBe('done');
          expect(reads).toBe(2);
          expect(await two).toMatchObject({ state: 'failed', delivery: 'none' });
          release(idle);
          await new Promise<void>((resolve) => setImmediate(resolve));
          expect(store.ledger.row('two-expired')?.state).toBe('failed');
        } finally {
          writeFileSync(open, '');
          await Promise.all([...busy, free]);
        }
        expect(readFileSync(log, 'utf8').trim().split('\n').sort()).toEqual(['busy', 'busy', 'busy', 'free', 'typed']);
        return;
      }
      release(
        snapshot([{ ...p, state: outcome === 'failed' ? 'idle' : 'working' }], {
          startedAt: Date.now(),
          panesAt: Date.now(),
          ok: outcome !== 'failed',
        }),
      );
      expect(await two).toMatchObject({ state: 'failed', delivery: 'none' });
      expect(readFileSync(log, 'utf8')).toBe('typed\n');
    } finally {
      stale(idle);
      release(idle);
      fleet.stop();
      vi.useRealTimers();
    }
  },
);

it.each(['different start', 'EPERM', 'missing leader'])('isolates a group with %s', async (condition) => {
  const { vi } = await import('vitest');
  const { spawn } = await import('node:child_process');
  const leader = spawn('/bin/sh', ['-c', 'sleep 60 & echo ready; wait'], {
    detached: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  await new Promise<void>((resolve) => leader.stdout.once('data', () => resolve()));
  const pid = leader.pid!;
  const interrupted = { ...write, id: condition };
  store.ledger.take(interrupted, id, () => {});
  store.ledger.record(interrupted.id, JSON.stringify({ pid, stamp: 'another instant' }));
  const realKill = process.kill;
  const calls: unknown[] = [];
  const spy = vi.spyOn(process, 'kill').mockImplementation((n, sig) => {
    if (n !== -pid) return realKill(n, sig);
    calls.push(sig);
    if (condition === 'EPERM') throw Object.assign(new Error('Denied'), { code: 'EPERM' });
    if (sig !== 0) throw new Error('Unidentified group was signalled');
    return realKill(n, 0);
  });
  const release = () => {
    try {
      realKill(-pid, 'SIGKILL');
    } catch {
      /* gone */
    }
  };
  try {
    if (condition === 'missing leader') {
      await new Promise<void>((resolve) => {
        leader.once('exit', () => resolve());
        leader.kill('SIGKILL');
      });
      expect(realKill(-pid, 0)).toBe(true);
    }
    const run = new Driver(store, true, (p) => card({ key: p, session: 'agent', actions: { reply: null } }), env);
    const other = run.write(id, key, { ...write, id: 'other-' + condition, pane: 'p-free' }).catch(() => undefined);
    await expect.poll(() => store.ledger.row('other-' + condition)?.state, { timeout: 1600 }).toBe('done');
    await other;
    if (condition === 'missing leader') {
      await expect.poll(() => store.ledger.row(condition)?.state, { timeout: 8000 }).toBe('unsure');
      const view = card({ key: pane });
      store.ledger.decorate(view);
      expect(view.reason).toContain('previous');
      await expect(run.write(id, key, { ...write, id: 'blocked' })).rejects.toThrow();
      release();
      await expect.poll(() => store.ledger.row(condition)?.child, { timeout: 4000 }).toBeNull();
    }
    expect(store.ledger.row(condition)?.state).toBe('unsure');
    expect(calls.every((sig) => sig === 0)).toBe(true);
    if (condition === 'different start') expect(realKill(-pid, 0)).toBe(true);
    expect((await run.write(id, key, { ...write, id: 'free-' + condition })).state).toBe('done');
  } finally {
    release();
    spy.mockRestore();
  }
});

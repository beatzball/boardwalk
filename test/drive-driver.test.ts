import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterAll, afterEach, expect, it } from 'vitest';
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
  mkdirSync(join(dir, 'bin'),{recursive:true});
  writeFileSync(log,'');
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
  const dialog = card({
    key: pane,
    session: 'agent',
    actions: { approve: null, deny: null },
    dialog: { kind: 'permission', fingerprint: 'fp', openedAt: 1, answerable: true, why: null },
  });
  const run = new Driver(store, true, () => dialog, env);
  writeFileSync(
    join(dir, 'bin/roost'),
    `#!/bin/sh
echo key >> "${log}"
exit 10
`,
  );
  const answer = { id: 'a', pane, session: 'agent', action: 'approve', fingerprint: 'fp' } as const;
  const pending = run.write(id, key, answer);
  await expect(run.write(id, key, { ...answer, action: 'deny', id: 'b' })).rejects.toThrow();
  expect((await pending).state).toBe('unsure');
  store.ledger.decorate(dialog);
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
  const pool = new Driver(store, true, (p) => card({ key: p, session: 'agent', actions: { reply: null } }), env);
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
  await driver.write(id,key,{...write,id:'to-dismiss',text:'too large'.repeat(8192)});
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

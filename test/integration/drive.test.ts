import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { Driver } from '../../server/drive/driver.js';
import { Store } from '../../server/gate/store.js';
import { card } from '../lib/cards.js';

// Run a real, independently killable board. Node strips the types, but the
// source tree's relative .js imports still need the same mapping as vitest.
const board = `
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
registerHooks({resolve(spec,ctx,next){
  if(spec.startsWith('.') && spec.endsWith('.js') && ctx.parentURL){
    const url = new URL(spec.slice(0,-3)+'.ts',ctx.parentURL);
    if(existsSync(url)) return {url:url.href,shortCircuit:true};
  }
  return next(spec,ctx);
}});
const { Driver } = await import('./server/drive/driver.ts');
const { Store } = await import('./server/gate/store.ts');
const { card } = await import('./test/lib/cards.ts');
const { STEP, ROOST_HOME, SESSION, TOKEN, ITEM } = process.env;
const store = Store.open(ROOST_HOME);
const w = JSON.parse(ITEM);
const die = () => process.kill(process.pid,'SIGKILL');
const driver = new Driver(store,true,()=>card({key:w.pane,session:w.session,actions:{reply:null}}));
if (STEP === 'row') store.ledger.take = after(store.ledger.take,die);
if (STEP === 'shell') store.ledger.record = die;
if (STEP === 'group') store.ledger.record = after(store.ledger.record,die);
function after(fn,action){
  return function(...args){ const r = fn.apply(this,args); action(); return r; };
}
await driver.write(SESSION,TOKEN,w);
`;

it.each(['row', 'shell', 'group', 'released', 'waiting', 'typed', 'silent'])(
  'recovers after %s without replay',
  async (step) => {
    const dir = mkdtempSync(join(tmpdir(), 'drive-crash-'));
    const store = Store.open(dir);
    const { id, key } = store.createSession(Date.now(), 'write');
    const w = { id: 'once', session: 'agent', pane: 'p-test', action: 'reply', text: 'only once' } as const;
    const env = {
      PATH: process.env.PATH,
      HOME: dir,
      ROOST_HOME: dir,
      ROOST_SOCKET: 'test',
      ROOST_SOCKET_FLAG: '-L',
      STEP: step,
      SESSION: id,
      TOKEN: key,
      ITEM: JSON.stringify(w),
    };
    mkdirSync(join(dir, 'bin'));
    writeFileSync(
      join(dir, 'bin/roost'),
      `#!/bin/sh
cd "$ROOST_HOME" || exit 1
if [ "$STEP" = released ]; then
  kill -KILL "$PPID"
  exit 1
fi
printf '%s\\n' "$@" >> args
cat >> stdin
if [ "$STEP" = waiting ]; then
  exec 2>/dev/null
  trap 'echo stopped > stopped; exit 1' TERM
  kill -KILL "$PPID"
  while [ ! -f clear ]; do sleep 0.05; done
fi
echo typed >> log
if [ "$STEP" = typed ]; then kill -KILL "$PPID"; fi
`,
      { mode: 0o700 },
    );
    try {
      const crash = spawnSync(
        process.execPath,
        ['--experimental-transform-types', '--input-type=module', '-e', board],
        { env, encoding: 'utf8', timeout: 15000 },
      );
      if (step === 'silent') expect(crash.status, crash.stderr).toBe(0);
      expect(crash.signal, crash.stderr).toBe(step === 'silent' ? null : 'SIGKILL');
      const target = card({ key: w.pane, session: w.session, actions: { reply: null } });
      const readonly = new Driver(store, false, () => target, env);
      await expect(readonly.write(id, key, w)).rejects.toThrow();
      await expect.poll(() => store.ledger.row(w.id)?.state, { timeout: 8000 }).toBe('unsure');
      if (step === 'waiting') expect(existsSync(join(dir, 'stopped'))).toBe(true);
      writeFileSync(join(dir, 'clear'), '');
      const restarted = new Driver(store, true, () => target, env);
      const row = await restarted.write(id, key, w);
      expect(row.state).toBe('unsure');
      expect(row.child).toBeNull();

      expect((await restarted.write(id, key, w)).state).toBe('unsure');
      await expect(restarted.write(id, key, { ...w, text: 'changed' })).rejects.toThrow();
      const file = join(dir, 'log');
      expect(existsSync(file) ? readFileSync(file, 'utf8') : '').toBe(
        ['typed', 'silent'].includes(step) ? 'typed\n' : '',
      );
      expect(existsSync(join(dir, 'args'))).toBe(['waiting', 'typed', 'silent'].includes(step));
      if (existsSync(join(dir, 'args'))) {
        expect(readFileSync(join(dir, 'args'), 'utf8')).toContain(w.text);
        expect(readFileSync(join(dir, 'stdin'), 'utf8')).toBe('');
      }
    } finally {
      writeFileSync(join(dir, 'clear'), '');
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

it('gives a timed out group five seconds for cleanup before escalating', async () => {
  const { runChild } = await import('../../server/fleet/run.js');
  const dir = mkdtempSync(join(tmpdir(), 'drive-limit-'));
  try {
    writeFileSync(
      join(dir, 'standin'),
      `#!/bin/sh
trap 'echo term >> "$HOME/events"' TERM
echo ready > "$HOME/events"
while :; do sleep 0.05; done
`,
      { mode: 0o700 },
    );
    const before = Date.now();
    const r = await runChild(join(dir, 'standin'), [], {
      env: { HOME: dir, PATH: process.env.PATH },
      timeoutMs: 500,
      beforeRelease: () => {},
    });
    expect(r.outcome).toBe('timeout');
    expect(readFileSync(join(dir, 'events'), 'utf8')).toBe('ready\nterm\n');
    expect(Date.now() - before).toBeGreaterThanOrEqual(5400);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('caps output from a released child and keeps the outcome unknown', async () => {
  const { runChild } = await import('../../server/fleet/run.js');
  const child = await runChild(process.execPath, ['-e', 'console.log("x".repeat(1000))'], {
    env: {},
    timeoutMs: 5000,
    capBytes: 128,
    beforeRelease: () => {},
  });
  expect(child.outcome).toBe('capped');
  expect(child.stdout).toBe('');
});

it('accepts a single frozen write from two requests and records the exact argument once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'drive-twice-'));
  const store = Store.open(dir);
  try {
    const { id, key } = store.createSession(Date.now(), 'write');
    const pane = 'p-test';
    const session = 'agent';
    const write = { id: 'freeze', pane, session, action: 'reply', text: '-one\ntwo\nthree' } as const;
    const env = { PATH: process.env.PATH, HOME: dir, ROOST_HOME: dir, ROOST_SOCKET: 'test', ROOST_SOCKET_FLAG: '-L' };
    mkdirSync(join(dir, 'bin'));
    writeFileSync(
      join(dir, 'bin/roost'),
      `#!/bin/sh
cd "$ROOST_HOME" || exit 1
printf '%s\\000' "$@" >> args
cat >> stdin
echo '{"started":true,"turn":7}'
`,
      { mode: 0o700 },
    );
    const target = card({ key: pane, session, actions: { reply: null } });
    const driver = new Driver(store, true, () => target, env);
    const [one, two] = await Promise.all([driver.write(id, key, write), driver.write(id, key, write)]);
    expect(one.state).toBe('done');
    expect(two.state).toBe('running');
    expect((await driver.write(id, key, write)).turn).toBe(7);
    await expect(driver.write(id, key, { ...write, text: 'new' })).rejects.toThrow();
    expect(
      readFileSync(join(dir, 'args'), 'utf8')
        .split('\0')
        .filter((s) => s === write.text),
    ).toHaveLength(1);
    expect(readFileSync(join(dir, 'stdin'), 'utf8')).toBe('');
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('waits for a helper that ignores TERM and closes every pipe', async () => {
  const { runChild } = await import('../../server/fleet/run.js');
  const dir = mkdtempSync(join(tmpdir(), 'drive-helper-'));
  let leader = 0;
  try {
    const r = await runChild(
      '/bin/sh',
      [
        '-c',
        `
      (trap '' TERM; echo ready > "$HOME/ready"; exec sleep 30) </dev/null >/dev/null 2>&1 &
      wait
    `,
      ],
      {
        env: { HOME: dir, PATH: process.env.PATH },
        timeoutMs: 500,
        beforeRelease: (pid) => {
          leader = pid;
        },
      },
    );
    expect(existsSync(join(dir, 'ready'))).toBe(true);
    expect(r.outcome).toBe('timeout');
    await expect
      .poll(
        () => {
          try {
            process.kill(-leader, 0);
            return true;
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'ESRCH') return false;
            throw err;
          }
        },
        { timeout: 3000 },
      )
      .toBe(false);
  } finally {
    if (leader)
      try {
        process.kill(-leader, 'SIGKILL');
      } catch {
        /* gone */
      }
    rmSync(dir, { recursive: true, force: true });
  }
});

it('ignores late input errors and treats a forged launch refusal as unknown', async () => {
  const { runChild } = await import('../../server/fleet/run.js');
  const { Socket } = await import('node:net');
  const { vi } = await import('vitest');
  const original = Socket.prototype.end;
  let fired = false;
  const mock = vi.spyOn(Socket.prototype, 'end').mockImplementation(function (
    this: InstanceType<typeof Socket>,
    ...args: unknown[]
  ) {
    const result = Reflect.apply(original, this, args);
    if (args[0] === 'go\n')
      queueMicrotask(() => {
        fired = true;
        this.emit('error', new Error('late'));
      });
    return result;
  });
  try {
    const options = { env: {}, timeoutMs: 2000, beforeRelease: () => {} };
    const delivered = await runChild('/bin/sh', ['-c', 'echo delivered'], options);
    expect(fired).toBe(true);
    expect(delivered.outcome).toBe('ok');
    const spoof = await runChild('/bin/sh', ['-c', 'echo unavailable; exit 127'], options);
    expect(spoof.outcome).toBe('exit');
    expect((await runChild('/no/such/file', [], options)).outcome).toBe('not-found');
  } finally {
    mock.mockRestore();
  }
});

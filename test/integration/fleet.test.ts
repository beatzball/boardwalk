/**
 * The fleet reader (issue #4) against a real throwaway roost server.
 *
 * The reader is given the server's environment (test/lib/roost-server.ts,
 * sandboxEnv): ROOST_HOME, ROOST_SOCKET as the server's socket PATH and
 * ROOST_SOCKET_FLAG `-S`, exactly what roost hands an extension that
 * declares `needs: ["fleet"]`. So it reaches this server by its path and no
 * other: never by a name, and never the live `-L roost` fleet.
 *
 * Writes to the real home are the run's to catch: scripts/with-canary fails
 * the run when anything lands in the canary home or the run's token turns up
 * under the real ~/.config/roost or the real pane records, and
 * test/integration/canary.test.ts proves it catches both. The last test here
 * checks the canary directly as well, so a failure points at this file.
 */
import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFleetReader, roostTarget, type FleetReader, type FleetSnapshot, type RoostEvent } from '../../server/fleet/index.js';
import { startRoostServer, type FakeAgent, type RoostServer } from '../lib/roost-server.js';
import { waitFor } from '../lib/wait.js';

let server: RoostServer;
let reader: FleetReader;
let env: NodeJS.ProcessEnv;
/** Make the stand-in `claude` list `id` (a pane's session) and OUTSIDE. */
let writeAgents: (id: string) => void;
const OUTSIDE = 'ffffffff-0000-4000-8000-000000000001';

beforeAll(async () => {
  server = await startRoostServer();
  // A stand-in `claude` first on the PATH, so the test runs the same where
  // Claude Code is installed and where it is not (CI). It lists one session
  // that a pane holds and one that none does.
  const bin = path.join(server.dir, 'fake-bin');
  mkdirSync(bin, { recursive: true });
  const agents = (id: string) => JSON.stringify([
    { sessionId: id, cwd: server.dir, kind: 'interactive', startedAt: 1796183000000, status: 'busy' },
    { sessionId: OUTSIDE, cwd: server.dir, kind: 'interactive', startedAt: 1796183100000, status: 'idle' },
  ]);
  writeFileSync(path.join(bin, 'agents.json'), '[]');
  writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\ncat "${bin}/agents.json"\n`);
  chmodSync(path.join(bin, 'claude'), 0o755);
  env = { ...server.env, PATH: `${bin}:${server.env.PATH}` };
  reader = createFleetReader({ env, outsideEveryMs: 0 });
  writeAgents = (id) => writeFileSync(path.join(bin, 'agents.json'), agents(id));
});

afterAll(async () => {
  await server?.stop();
});

/** Read until `check` holds: roost reports a badge a moment after it lands. */
async function readUntil(check: (s: FleetSnapshot) => boolean, what: string): Promise<FleetSnapshot> {
  return waitFor(async () => {
    const s = await reader.read();
    return check(s) ? s : undefined;
  }, { what });
}

const pane = (s: FleetSnapshot, agent: FakeAgent) => s.panes.find((p) => p.id === agent.pane);

describe('the fleet reader on a throwaway roost server', () => {
  it('addresses the server by -S and its socket path, never by a name', () => {
    const found = roostTarget(env);
    expect(found).toMatchObject({ ok: true, target: { flag: '-S', socket: server.socket } });
    expect(server.socket.startsWith(server.dir)).toBe(true);
  });

  it('reports two panes badged with roost state, with the right states', async () => {
    const one = await server.spawnAgent({ name: 'one' });
    const two = await server.spawnAgent({ name: 'two' });
    // `working` and `done` here are the fake agent's plain `roost state`
    // calls, from inside each pane.
    await one.run('working');
    await two.run('working');
    await two.run('done');
    const snap = await readUntil(
      (s) => pane(s, one)?.state === 'working' && pane(s, two)?.state === 'done',
      'the reader to report one working and two done',
    );
    expect(snap).toMatchObject({ ok: true, running: true });
    expect(pane(snap, one)).toMatchObject({ harness: 'claude', sessionId: one.sessionId, cwd: one.cwd, windowName: 'one', shell: false });
    expect(pane(snap, two)).toMatchObject({ harness: 'claude', sessionId: two.sessionId, cwd: two.cwd, windowName: 'two' });
    expect(pane(snap, one)!.since).toEqual(expect.any(Number));
    expect(pane(snap, one)!.roostId).toMatch(/^p-[a-z0-9]{3}-[a-z0-9]{3}-[a-z0-9]$/);
    // The server's first pane is a plain shell: in the ID map, not a card.
    expect(snap.ids['%0']).toBeDefined();
    expect(snap.panes.find((p) => p.id === '%0')).toBeUndefined();
    // Only this server's panes: each card's directory is under its folder.
    for (const p of snap.panes) expect(p.cwd?.startsWith(server.dir)).toBe(true);
    expect(snap.warnings).toEqual([]);
  });

  it('reads the pane options: what a dialog asks, why a pane failed, and background work', async () => {
    const asks = await server.spawnAgent({ name: 'asks' });
    await asks.working();
    await asks.blocked('Bash', { command: 'npm test' });
    const fails = await server.spawnAgent({ name: 'fails' });
    await fails.working();
    await fails.error('rate_limit');
    const holds = await server.spawnAgent({ name: 'holds' });
    await holds.working();
    await holds.background(2);
    const snap = await reader.read();
    expect(pane(snap, asks)).toMatchObject({ state: 'blocked', dialog: { kind: 'permission', answered: null }, options: { blockedOn: 'Bash: npm test' } });
    expect(pane(snap, fails)).toMatchObject({ state: 'error' });
    expect(pane(snap, fails)!.options!.errorReason).toContain('rate_limit');
    expect(pane(snap, holds)).toMatchObject({ state: 'working', background: 2 });
  });

  it('keeps a pane whose agent left while working, as a shell (row 2)', async () => {
    const left = await server.spawnAgent({ name: 'left' });
    await left.working();
    await left.die();
    const snap = await reader.read();
    // No harness under the shell: the process check found the agent gone.
    expect(pane(snap, left)).toMatchObject({ shell: true, state: 'working', agentsAlive: [] });
  });

  it('finds a harness alive under a pane, by the name its process runs under (row 2)', async () => {
    const named = await server.spawnAgent({ name: 'named', processName: 'claude' });
    const plain = await server.spawnAgent({ name: 'plain' });
    const snap = await reader.read();
    expect(pane(snap, named)!.agentsAlive).toEqual(['claude']);
    // A fake agent with no harness name is `node`, which is no harness.
    expect(pane(snap, plain)!.agentsAlive).toEqual([]);
  });

  it('lists a Claude Code session no pane holds, and not one a pane holds', async () => {
    const held = await server.spawnAgent({ name: 'held' });
    writeAgents(held.sessionId);
    const snap = await reader.read();
    expect(snap.outside.map((o) => o.sessionId)).toEqual([OUTSIDE]);
    expect(snap.outside[0]).toMatchObject({ status: 'idle', startedAt: 1796183100 });
  });

  it('reads the event log, and follows it', async () => {
    const log = await reader.readEventLog();
    expect(log.ok).toBe(true);
    if (!log.ok) return;
    expect(log.lines.length).toBeGreaterThan(0);
    expect(log.cursor).toBe(log.lines[log.lines.length - 1]!.cursor);

    const mover = await server.spawnAgent({ name: 'mover' });
    const seen: RoostEvent[] = [];
    const follow = reader.followEvents({ since: log.cursor, onLine: (e) => seen.push(e), onEnd: () => undefined });
    try {
      await mover.run('working');
      const line = await waitFor(() => seen.find((e) => e.pane === mover.pane && e.to === 'working'), {
        what: 'the follow to print the mover going to working',
      });
      expect(line).toMatchObject({ event: 'state', from: null, sessionId: mover.sessionId });
      // Nothing from before the cursor came again.
      expect(seen.some((e) => log.lines.some((l) => l.cursor === e.cursor))).toBe(false);
    } finally {
      follow.stop();
    }
  });

  it('reads and follows a fan-out without a warning, and resumes after its last line (roost 0.16.0, issue #63)', async () => {
    const start = await reader.readEventLog();
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    const seen: string[] = [];
    const unused: string[] = [];
    const unreadable: string[] = [];
    const follow = reader.followEvents({
      since: start.cursor,
      onLine: (e) => seen.push(`${e.event} ${e.pane}`),
      onUnused: (cursor) => unused.push(cursor),
      onSkip: (line) => unreadable.push(line),
      onEnd: () => undefined,
    });
    let id = '';
    try {
      const task = path.join(server.dir, 'fanout-task.md');
      writeFileSync(task, 'A task.\n');
      const made = await server.roost(['fanout', 'new', '--cwd', path.join(server.dir, 'work')]);
      expect(made).toMatchObject({ code: 0 });
      id = made.stdout.trim();
      // `--no-prompt`: a plain shell takes no first prompt, and is the worker.
      const added = await server.roost(['fanout', 'add', '--no-prompt', id, 'one', task, '/bin/sh']);
      expect(added).toMatchObject({ code: 0 });
      const worker = added.stdout.trim();
      expect((await server.roost(['fanout', 'done', id, 'one'])).code).toBe(0);
      expect((await server.roost(['fanout', 'wait', id, '30'])).code).toBe(0);
      // fanout-new and fanout-finish name no pane: their cursors come, and nothing else.
      await waitFor(() => (unused.length >= 2 && seen.includes(`fanout-done ${worker}`) ? true : undefined), {
        what: 'the follow to give the fan-out lines',
      });
      expect(seen).toEqual([`fanout-add ${worker}`, `fanout-done ${worker}`]);
      expect(unused).toHaveLength(2);
      expect(unreadable).toEqual([]);
    } finally {
      follow.stop();
      if (id) await server.roost(['fanout', 'forget', id]);
    }

    const log = await reader.readEventLog();
    expect(log).toMatchObject({ ok: true, skipped: 0, warnings: [] });
    if (!log.ok) return;
    // The last line is fanout-finish. It is not a line for a pane, but the
    // cursor is its, and roost takes that cursor back: nothing comes after it.
    expect(log.cursor).toBe(unused[1]);
    expect(log.lines.some((e) => e.cursor === log.cursor)).toBe(false);
    expect(await reader.readEventLog(log.cursor)).toMatchObject({ ok: true, lines: [], skipped: 0, warnings: [] });
  });

  it('reads a recorded reply', async () => {
    const replies = await server.spawnAgent({ name: 'replies' });
    await replies.working();
    await replies.done('The tests pass.');
    const r = await reader.readReply(replies.pane);
    expect(r).toMatchObject({ ok: true, reply: { source: 'reply', state: 'done', stale: false, text: 'The tests pass.', final: true } });
  });

  it('says roost is not running, and the follow says no server, on a socket with no server', async () => {
    const none = { ...env, ROOST_SOCKET: path.join(server.dir, 'none', 'roost') };
    const down = createFleetReader({ env: none });
    const snap = await down.read();
    expect(snap).toMatchObject({ ok: true, running: false, panes: [], outside: [] });
    expect(snap.warnings).toEqual([{ code: 'roost-down', text: 'roost is not running' }]);
    const end = await new Promise<string>((resolve) => {
      down.followEvents({ onLine: () => undefined, onEnd: (why) => resolve(why) });
    });
    expect(end).toBe('no-server');
    expect(existsSync(path.join(server.dir, 'none'))).toBe(false);
  });

  it('wrote nothing where only the real home would be', () => {
    const canary = process.env.BOARDWALK_CANARY;
    expect(canary).toBeTruthy();
    for (const sub of ['xdg-config', 'xdg-state', 'roost-records']) {
      expect(existsSync(path.join(canary!, sub)) ? readdirSync(path.join(canary!, sub)) : []).toEqual([]);
    }
  });
});

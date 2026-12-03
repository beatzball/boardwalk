/**
 * The board's model of the fleet (server/board/fleet-source.ts) against a real
 * throwaway roost server and fake agents: real `status --json`, real event
 * lines followed as they are written, real transcripts and real recorded
 * replies. The unit tests (test/board-*.test.ts) cover each rule; this checks
 * that they hold against what roost really prints.
 *
 * The source gets the server's environment, as the board does under
 * `roost board`, and a stand-in `claude` that lists no session, so no real
 * Claude Code session is read.
 */
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Card } from '../../board/card.js';
import { createFleetSource, type FleetSource } from '../../server/board/fleet-source.js';
import { FleetModel } from '../../server/board/model.js';
import { gitProject } from '../../server/board/project.js';
import type { BoardChange } from '../../server/board/source.js';
import { createFleetReader } from '../../server/fleet/index.js';
import { startRoostServer, type FakeAgent, type RoostServer } from '../lib/roost-server.js';
import { waitFor } from '../lib/wait.js';

let server: RoostServer;
let env: NodeJS.ProcessEnv;
let source: FleetSource;
const changes: BoardChange[] = [];

function makeSource(): FleetSource {
  return createFleetSource({
    reader: createFleetReader({ env }),
    project: (dir) => gitProject(dir, env),
    home: server.dir,
  });
}

beforeAll(async () => {
  server = await startRoostServer();
  const bin = path.join(server.dir, 'fake-bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\necho "[]"\n');
  chmodSync(path.join(bin, 'claude'), 0o755);
  env = { ...server.env, PATH: `${bin}:${server.env.PATH}` };
});

afterAll(async () => {
  source?.stop();
  await server?.stop();
});

const cards = () => source.snapshot({ session: null }).cards;
const cardOf = (agent: FakeAgent): Card | undefined => cards().find((c) => c.pane?.id === agent.pane);

/** Wait until the source's card for `agent` matches. */
function cardUntil(agent: FakeAgent, check: (c: Card) => boolean, what: string): Promise<Card> {
  return waitFor(
    () => {
      const c = cardOf(agent);
      return c && check(c) ? c : undefined;
    },
    { what, limitMs: 15_000 },
  );
}

describe('the model against a real roost', () => {
  let working: FakeAgent;
  let blocked: FakeAgent;
  let done: FakeAgent;

  beforeAll(async () => {
    working = await server.spawnAgent({ name: 'working-agent' });
    blocked = await server.spawnAgent({ name: 'blocked-agent' });
    done = await server.spawnAgent({ name: 'done-agent' });
    await working.working();
    await blocked.working();
    await blocked.blocked('Bash', { command: 'rm -rf build/' });
    await done.working();
    await done.done('Finished.');
    source = makeSource();
    source.start();
    await source.ready();
    source.subscribe({ session: null }, (c) => changes.push(c));
  });

  it('puts each agent in its column from the first build', () => {
    expect(cardOf(working)).toMatchObject({ column: 'working', chip: 'working', name: 'working-agent' });
    expect(cardOf(blocked)).toMatchObject({ column: 'attention', chip: 'needs-you' });
    expect(cardOf(blocked)!.reason).toContain('rm -rf build/');
    expect(cardOf(done)).toMatchObject({ column: 'done', group: 'done', chip: 'done' });
    expect(source.snapshot({ session: null }).warnings).toEqual([]);
  });

  it('sends a state change as one card line, from the event log, within a second', async () => {
    changes.length = 0;
    await done.run('working');
    const t0 = Date.now();
    await waitFor(() => changes.find((c) => c.t === 'card' && c.card.pane?.id === done.pane && c.card.column === 'working'), {
      what: 'a card line moving done-agent to WORKING',
      limitMs: 5_000,
    });
    const ms = Date.now() - t0;
    process.stderr.write(`board-source: state change to card line in ${ms} ms\n`);
    expect(ms).toBeLessThan(1_000);
  });

  it('removes a working pane closed with roost close --force', async () => {
    const leaving = await server.spawnAgent({ name: 'force-closed-agent' });
    await leaving.working();
    const { key } = await cardUntil(leaving, (c) => c.column === 'working', 'force-closed-agent in WORKING');
    expect((await server.roost(['close', '--force', leaving.pane])).code).toBe(0);
    expect(await leaving.expectClosed()).toMatchObject({ from: 'working', reason: 'roost close --force' });
    await waitFor(() => changes.some((c) => c.t === 'gone' && c.key === key), { what: 'the card to be removed' });
    expect(cardOf(leaving)).toBeUndefined();
  });

  it('keeps an exited pane that was blocked, as died (row 1)', async () => {
    const leaving = await server.spawnAgent({ name: 'leaving-agent' });
    await leaving.working();
    await leaving.blocked();
    const { key } = await cardUntil(leaving, (c) => c.column === 'attention', 'leaving-agent in ATTENTION');
    expect(await leaving.close()).toMatchObject({ from: 'blocked', reason: 'exited', exit_status: null, exit_signal: null });
    const died = await cardUntil(leaving, (c) => c.group === 'ended', 'leaving-agent in Ended unexpectedly');
    expect(died).toMatchObject({
      key,
      name: leaving.name,
      column: 'done',
      group: 'ended',
      chip: 'failed',
      reason: 'died: the pane closed while it was blocked (the pane program exited)',
    });
  });

  it('keeps a working pane that exits 1 and removes one that exits 0 (#109)', async (ctx) => {
    ctx.skip(!(await server.tmuxSupportsExitStatus()), 'Native exit details require tmux 3.6 or later');
    const crash = await server.spawnAgent({ name: 'exit-one', captureExit: true });
    const normal = await server.spawnAgent({ name: 'exit-zero', captureExit: true });
    await crash.working();
    await normal.working();
    const { key: crashedKey } = await cardUntil(crash, (c) => c.column === 'working', 'exit-one in WORKING');
    const { key: normalKey } = await cardUntil(normal, (c) => c.column === 'working', 'exit-zero in WORKING');

    expect(await crash.close(1)).toMatchObject({ from: 'working', reason: 'exited', exit_status: 1, exit_signal: null });
    const died = await cardUntil(crash, (c) => c.group === 'ended', 'exit-one in Ended unexpectedly');
    expect(died).toMatchObject({ key: crashedKey, column: 'done', chip: 'failed',
      reason: 'died: the pane closed while it was working (exited with status 1)',
    });
    expect(source.target(crashedKey)).toMatchObject({ open: false, card: { reason: died.reason } });

    expect(await normal.close(0)).toMatchObject({ from: 'working', reason: 'exited', exit_status: 0, exit_signal: null });
    await waitFor(() => changes.some((c) => c.t === 'gone' && c.key === normalKey), { what: 'exit-zero to leave the board' });
    expect(cardOf(normal)).toBeUndefined();
  });
});

describe('row 2 against real process trees (#93, #109)', () => {
  const DIED = 'died: the agent left and a shell has the pane';
  const SHELL = /^(sh|bash|dash|zsh|fish)$/;

  /**
   * Read `status` `reads` times in a row into a model of its own, as the
   * source does at each status read, and give the agent's card after the
   * last. A model of its own, so the count of reads is this test's alone.
   */
  async function cardAfterReads(agent: FakeAgent, reads: number, processCheck = true): Promise<Card | undefined> {
    const reader = createFleetReader({ env, processCheck });
    const model = new FleetModel(server.dir);
    for (let i = 0; i < reads; i += 1) {
      const snap = await reader.read();
      expect(snap.ok).toBe(true);
      // Each read must see the shell, or the test proves nothing.
      expect(snap.panes.find((p) => p.id === agent.pane)?.command).toMatch(SHELL);
      model.applySnapshot(snap);
    }
    return model.cards(Date.now()).find((c) => c.pane?.id === agent.pane);
  }

  it('keeps an agent that runs a long shell command in the foreground in WORKING', async () => {
    const agent = await server.spawnAgent({ name: 'long-command', processName: 'claude' });
    await agent.working();
    const pane = await agent.foreground(120);
    expect(pane.state).toBe('working');
    expect(pane.agent_alive).toBe(true);
    expect(await cardAfterReads(agent, 3, false)).toMatchObject({ column: 'working', chip: 'working', reason: null });

    // Simulate a pane with no process stamp so this also exercises the
    // fallback on roost that cannot report liveness for a particular pane.
    expect((await server.tmux(['set-option', '-pu', '-t', agent.pane, '@roost-agent-process'])).code).toBe(0);
    const snap = await createFleetReader({ env }).read();
    expect(snap.panes.find((p) => p.id === agent.pane)).toMatchObject({ shell: true, agentAlive: null, agentsAlive: ['claude'] });
    // Three reads in a row with the shell in the pane, where row 2 needs two.
    expect(await cardAfterReads(agent, 3)).toMatchObject({ column: 'working', chip: 'working', reason: null });

    // The planted control: the same pane, with the process check off, is
    // died. So the check, and nothing else, keeps the card above in WORKING.
    expect(await cardAfterReads(agent, 2, false)).toMatchObject({ column: 'attention', chip: 'failed', reason: DIED });
  });

  it('marks an agent that exits and leaves its shell as died', async () => {
    const agent = await server.spawnAgent({ name: 'left-agent', processName: 'claude' });
    await agent.working();
    expect((await agent.die()).agent_alive).toBe(false);
    expect(await cardAfterReads(agent, 1)).toMatchObject({ column: 'working', chip: 'working' });
    expect(await cardAfterReads(agent, 2)).toMatchObject({ column: 'attention', chip: 'failed', reason: DIED });
  });
});

describe("a recorded reply, for a harness whose transcript the board does not read", () => {
  it('is read with --turn N, which roost answers from the record', async () => {
    const agent = await server.spawnAgent({ name: 'opencode-agent', harness: 'opencode' });
    await agent.working();
    // roost's own Stop hook records the reply and sets the badge in one call,
    // so the line that ends the turn names that turn.
    await agent.run(`hook done --stop-hook stop.json ${JSON.stringify({ last_assistant_message: 'All tests pass. Merge it?' })}`);
    await agent.expectState('asking');
    const line = (await server.events(agent.pane)).find((e) => e.to === 'asking');
    expect(line).toMatchObject({ from: 'working', reason: 'question', turn: 1 });

    // What roost answers for that turn: the record.
    const read = await server.roost(['read', '--json', '--turn', String(line!.turn), agent.pane]);
    expect(JSON.parse(read.stdout)).toMatchObject({ source: 'record', stale: false, text: 'All tests pass. Merge it?' });

    // And the card shows it, and asks its question in WAITING (row 11).
    const card = await cardUntil(agent, (c) => c.reply !== null, 'the opencode card to show its reply');
    expect(card).toMatchObject({
      column: 'waiting',
      reason: 'All tests pass. Merge it?',
      reply: { text: 'All tests pass. Merge it?', final: true },
      prompt: null,
    });
  });
});

describe('when roost stops', () => {
  it('the board empties and says roost is not running', async () => {
    const other = await startRoostServer();
    const otherEnv = { ...other.env, PATH: env.PATH };
    const s = createFleetSource({ reader: createFleetReader({ env: otherEnv }), project: async () => null, home: other.dir });
    try {
      const agent = await other.spawnAgent({ name: 'lone-agent' });
      await agent.working();
      s.start();
      await s.ready();
      expect(s.snapshot({ session: null }).cards).toHaveLength(1);
      await other.stop();
      await waitFor(
        () => {
          const now = s.snapshot({ session: null });
          return now.cards.length === 0 && now.warnings.some((w) => w.code === 'roost-down');
        },
        { what: 'the board to empty and warn that roost is not running', limitMs: 15_000 },
      );
    } finally {
      s.stop();
      await other.stop();
    }
  });
});

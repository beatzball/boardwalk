/**
 * The harness, used the way every later issue will use it: a throwaway roost
 * server, fake agents driven through the states the card spec names, and
 * each state read back through roost's own commands (`status --json`,
 * `read --json`, `events`), which are what the board reads.
 *
 * The first test is issue #3's sample: one agent through three states. The
 * rest reach every roost state the truth table in
 * docs/airig/specs/2026-12-01-phase1-card-contract.md (section 7) reads:
 * `working`, `blocked`, `done`, `idle`, `error`, no badge, background work, an
 * agent that died, and a pane that closed.
 */
import { existsSync, readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startRoostServer, type RoostServer } from '../lib/roost-server.js';

let server: RoostServer;

beforeAll(async () => {
  server = await startRoostServer();
});

afterAll(async () => {
  await server?.stop();
});

/** `from>to` for each state line of a pane's events. */
async function moves(pane: string): Promise<string[]> {
  return (await server.events(pane)).filter((e) => e.event === 'state').map((e) => `${e.from}>${e.to}`);
}

describe('a throwaway roost server', () => {
  it('runs on a -S socket inside its own directory, and lists only its own panes', async () => {
    expect(server.socket).toBe(`${server.dir}/roost`);
    expect(server.env.HOME?.startsWith(server.dir)).toBe(true);
    expect(server.env.TMUX).toBeUndefined();

    const st = await server.status();
    expect(st).toMatchObject({ running: true, socket: server.socket, socket_kind: 'path' });
    // The first pane, a plain shell, and nothing else. A pane from the live
    // fleet here would mean roost was asked about the wrong server.
    expect(st.panes.map((p) => [p.id, p.state])).toEqual([['%0', null]]);
  });
});

describe('one fake agent through three states (the sample test)', () => {
  it('goes working, then blocked on a dialog, then done with a reply', async () => {
    const agent = await server.spawnAgent({ name: 'sample' });
    expect(await agent.status()).toMatchObject({
      command: 'node',
      state: null,
      harness: 'claude',
      session_id: agent.sessionId,
      cwd: agent.cwd,
      transcript: agent.transcript,
    });

    await agent.working();

    const blocked = await agent.blocked('Bash', { command: 'npm test' });
    expect(blocked.dialog).toMatchObject({ harness: 'claude', kind: 'permission', answered: null });

    await agent.done('All 12 tests pass.');
    const read = await server.roost(['read', '--json', agent.pane]);
    expect(read.code).toBe(0);
    expect(JSON.parse(read.stdout)).toMatchObject({ source: 'reply', state: 'done', stale: false, text: 'All 12 tests pass.' });

    expect(await moves(agent.pane)).toEqual(['null>working', 'working>blocked', 'blocked>done']);
    const blockedLine = (await server.events(agent.pane)).find((e) => e.to === 'blocked');
    expect(blockedLine?.reason).toBe('Bash: npm test');
    expect(blockedLine?.session_id).toBe(agent.sessionId);
  });
});

describe('every state the card truth table reads', () => {
  it('idle', async () => {
    const agent = await server.spawnAgent({ name: 'idle' });
    await agent.working();
    await agent.idle();
    expect(await moves(agent.pane)).toEqual(['null>working', 'working>idle']);
  });

  it('error, with the reason roost records from the API error', async () => {
    const agent = await server.spawnAgent({ name: 'error' });
    await agent.working();
    await agent.error('rate_limit');
    const read = JSON.parse((await server.roost(['read', '--json', agent.pane])).stdout);
    expect(read.error_reason).toContain('rate_limit');
    const line = (await server.events(agent.pane)).find((e) => e.to === 'error');
    expect(line?.reason).toContain('rate_limit');
  });

  it('background work holds the pane at working, with a count', async () => {
    const agent = await server.spawnAgent({ name: 'background' });
    await agent.working();
    const held = await agent.background(2);
    expect(held).toMatchObject({ state: 'working', background: 2 });
    const read = JSON.parse((await server.roost(['read', '--json', agent.pane])).stdout);
    expect(read).toMatchObject({ final: false, background: 2 });
  });

  it('no badge yet: identified, with no state', async () => {
    const agent = await server.spawnAgent({ name: 'fresh' });
    expect(await agent.status()).toMatchObject({ state: null, harness: 'claude', session_id: agent.sessionId });
  });

  it('a died agent: a shell has the pane and the badge stays', async () => {
    const agent = await server.spawnAgent({ name: 'died' });
    await agent.working();
    const after = await agent.die();
    expect(after.state).toBe('working');
    expect(after.session_id).toBe(agent.sessionId);
  });

  it('a closed pane: roost logs it closed, from its last state', async () => {
    const agent = await server.spawnAgent({ name: 'closed' });
    await agent.working();
    const line = await agent.close();
    expect(line).toMatchObject({ event: 'closed', from: 'working', to: null });
  });

  it('a transcript from the fixtures, with this agent filled in', async () => {
    const agent = await server.spawnAgent({ name: 'transcript' });
    expect(existsSync(agent.transcript)).toBe(false);
    await agent.transcriptAppend('claude-turn-question.jsonl');
    const records = readFileSync(agent.transcript, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { sessionId: string; cwd: string; type: string });
    expect(records.map((r) => r.type)).toEqual(['user', 'assistant', 'system']);
    expect(new Set(records.map((r) => r.sessionId))).toEqual(new Set([agent.sessionId]));
    expect(new Set(records.map((r) => r.cwd))).toEqual(new Set([agent.cwd]));
    expect((await agent.status())?.transcript).toBe(agent.transcript);
  });

  it('a command the agent does not know fails the step, and says why', async () => {
    const agent = await server.spawnAgent({ name: 'refuses' });
    await expect(agent.run('dance')).rejects.toThrow(/unknown command: dance/);
    // The agent goes on reading its command file after a failed step.
    await agent.working();
  });
});

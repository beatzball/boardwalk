/**
 * What roost keeps for a turn the owner types into the pane, rather than one
 * started with `roost send` (issue #84). The card detail puts roost's
 * recorded reply among the transcript's messages (server/board/detail.ts,
 * `withRoostReply`), and where it goes depends on this.
 *
 * A typed turn reaches roost only through the harness's hooks: Claude Code's
 * UserPromptSubmit runs `roost-agent-state working --prompt-hook`, and its
 * Stop runs `roost-agent-state done --stop-hook` with the reply. The fake
 * agent runs roost's own hook script with those payloads, from inside its
 * pane, as Claude Code does. A `roost send` turn is the same hooks after
 * `send` pastes the text.
 *
 * Measured on roost 0.17.0, 2026-12-02 (docs/findings.md): roost keeps a
 * reply for every turn that ends with words, typed or sent, numbered in one
 * sequence. Only `sent_by` tells them apart: `null` for a typed turn.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startRoostServer, type FakeAgent, type RoostServer } from '../lib/roost-server.js';
import { waitFor } from '../lib/wait.js';

let server: RoostServer;
let agent: FakeAgent;

beforeAll(async () => {
  server = await startRoostServer();
  agent = await server.spawnAgent({ name: 'typed-turns' });
});

afterAll(async () => {
  await server?.stop();
});

interface Read {
  source: string;
  stale: boolean;
  turn: number | null;
  text: string;
  sent_by: string | null;
}

async function read(...args: string[]): Promise<Read> {
  const r = await server.roost(['read', '--json', ...args, agent.pane]);
  expect(r.code, r.stderr).toBe(0);
  return JSON.parse(r.stdout) as Read;
}

/** A turn as Claude Code's hooks report it, whoever typed the prompt. */
async function hookTurn(prompt: string, reply: string): Promise<void> {
  await agent.run(
    `hook working --prompt-hook stop.json ${JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt })}`,
  );
  await agent.expectState('working');
  await agent.run(`hook done --stop-hook stop.json ${JSON.stringify({ last_assistant_message: reply })}`);
  await agent.expectState('done');
}

describe('a turn the owner types into the pane', () => {
  it('is kept as a numbered turn, like a roost send turn, with no sender', async () => {
    await hookTurn('typed first', 'Typed reply one.');
    expect(await read()).toMatchObject({ source: 'reply', stale: false, turn: 1, text: 'Typed reply one.', sent_by: null });

    // A roost send turn: send pastes the text and waits for the turn to
    // start, which the agent's prompt hook reports.
    const sending = server.roost(['send', '--json', '--from', 'probe', agent.pane, 'sent second']);
    await waitFor(async () => (await agent.status())?.state === 'done', { what: 'the pane to be done before the send' });
    await agent.run(
      `hook working --prompt-hook stop.json ${JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: 'sent second' })}`,
    );
    const sent = await sending;
    expect(sent.code, sent.stderr).toBe(0);
    expect(JSON.parse(sent.stdout)).toMatchObject({ turn: 2, sent_by: 'probe' });
    await agent.run(`hook done --stop-hook stop.json ${JSON.stringify({ last_assistant_message: 'Sent reply two.' })}`);
    await agent.expectState('done');
    expect(await read()).toMatchObject({ source: 'reply', stale: false, turn: 2, text: 'Sent reply two.', sent_by: 'probe' });

    await hookTurn('typed third', 'Typed reply three.');
    expect(await read()).toMatchObject({ source: 'reply', stale: false, turn: 3, text: 'Typed reply three.', sent_by: null });
    // Each typed turn's reply stays readable by its number.
    expect(await read('--turn', '1')).toMatchObject({ source: 'record', turn: 1, text: 'Typed reply one.', sent_by: null });
  });

  it('reads as stale while the next typed turn runs', async () => {
    await agent.run(
      `hook working --prompt-hook stop.json ${JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: 'typed fourth' })}`,
    );
    await agent.expectState('working');
    expect(await read()).toMatchObject({ source: 'reply', stale: true, turn: 3, text: 'Typed reply three.' });
    await agent.run(`hook done --stop-hook stop.json ${JSON.stringify({ last_assistant_message: 'Typed reply four.' })}`);
    await agent.expectState('done');
    expect(await read()).toMatchObject({ stale: false, turn: 4, text: 'Typed reply four.' });
  });
});

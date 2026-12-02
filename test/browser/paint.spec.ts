/**
 * First paint at 60 cards (card spec, section 9, "Targets"; issue #7, "Done
 * when"): the page, rendered from the model, in under 300 ms, measured from
 * the request to the last byte.
 *
 * The method: a throwaway roost server with 60 panes, each one a shell that
 * reports to roost as Claude Code would (`roost identify`, then `roost state`)
 * and then sleeps, so 60 panes cost 60 `sleep` processes and not 60 agents.
 * Each has a transcript (a fixture, filled in), so its card carries a reply
 * and a context bar like a real one. The board is the built server. After
 * the first request (which may wait for the first build), the page is asked
 * for 25 times in a row, each timed from just before the request is sent to
 * the last byte read, over loopback. That is an upper bound on the server's
 * own time. The test prints the median and the slowest, and fails when the
 * median is 300 ms or more.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { FIXTURES, shq, startRoostServer, type RoostServer } from '../lib/roost-server.js';
import { waitFor } from '../lib/wait.js';
import { expect, startBoard, test, type StartedBoard } from './fixtures.js';

const PANES = 60;
const STATES = ['working', 'done', 'idle', 'blocked'] as const;
const TRANSCRIPT = readFileSync(path.join(FIXTURES, 'transcripts/claude-turn-done.jsonl'), 'utf8');

let server: RoostServer;
let board: StartedBoard;

/** One pane that says it is Claude Code in `state`, then sleeps. */
async function reportingPane(n: number): Promise<void> {
  const name = `agent-${String(n).padStart(2, '0')}`;
  const sessionId = `${String(1000 + n).padStart(8, '0')}-0000-4000-8000-${server.token}`;
  const cwd = path.join(server.dir, 'work', name);
  const transcript = path.join(server.dir, 'claude/projects', cwd.replace(/[/.]/g, '-'), `${sessionId}.jsonl`);
  mkdirSync(cwd, { recursive: true });
  mkdirSync(path.dirname(transcript), { recursive: true });
  writeFileSync(
    transcript,
    TRANSCRIPT.replaceAll('{{session_id}}', sessionId)
      .replaceAll('{{cwd}}', cwd)
      .replaceAll('{{now}}', new Date().toISOString()),
  );
  const state = STATES[n % STATES.length]!;
  const script = '"$1" identify --session "$2" --cwd "$3" --harness claude --transcript "$4" && "$1" state "$5" && exec sleep 3600';
  const roost = path.join(server.roostHome, 'bin/roost');
  const cmd = ['exec /bin/sh -c', shq(script), 'pane', roost, sessionId, cwd, transcript, state]
    .map((w, i) => (i < 2 ? w : shq(w)))
    .join(' ');
  const made = await server.tmux(['new-window', '-d', '-n', name, '-c', cwd, cmd]);
  if (made.code !== 0) throw new Error(`new-window failed: ${made.stderr}`);
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startRoostServer();
  for (let n = 0; n < PANES; n += 1) await reportingPane(n);
  await waitFor(
    async () => (await server.status()).panes.filter((p) => p.command === 'sleep' && p.state !== null).length === PANES,
    { what: `roost to list ${PANES} panes with a badge`, limitMs: 120_000, everyMs: 250 },
  );
  board = await startBoard(server);
});

test.afterAll(async () => {
  await board?.stop();
  await server?.stop();
});

test(`first paint at ${PANES} cards is under 300 ms`, async () => {
  const cookie = `${board.session.name}=${board.session.value}`;
  const get = async () => {
    const t0 = performance.now();
    const res = await fetch(board.url, { headers: { cookie } });
    const body = await res.text();
    return { ms: performance.now() - t0, status: res.status, body };
  };

  const first = await get();
  expect(first.status).toBe(200);
  expect(first.body.match(/<article class="card/g)?.length, 'every pane is a card in the first paint').toBe(PANES);

  const times: number[] = [];
  for (let i = 0; i < 25; i += 1) times.push((await get()).ms);
  times.sort((a, b) => a - b);
  const median = times[Math.floor(times.length / 2)]!;
  const slowest = times[times.length - 1]!;
  const line =
    `paint.spec: ${PANES} cards, ${Math.round(first.body.length / 1024)} KiB of HTML; ` +
    `first request ${first.ms.toFixed(0)} ms; then median ${median.toFixed(1)} ms, slowest ${slowest.toFixed(1)} ms over 25`;
  process.stderr.write(`${line}\n`);
  expect(median).toBeLessThan(300);
});

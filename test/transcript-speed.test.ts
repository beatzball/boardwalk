/**
 * Issue #5: only the tail of a large transcript is read, and a 200 MB
 * transcript is summarised in under 50 ms. The files are built here, in the
 * system temp folder, from made-up records, and removed after.
 *
 * The far part of each file is tool traffic, as most of a long real
 * transcript is, so the reader cannot skip it by its record type alone.
 */
import { closeSync, mkdtempSync, openSync, rmSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { summariseClaude, summariseCodex } from '../server/transcript/index.js';

const MB = 1024 * 1024;
const BUDGET_MS = 50;
const SESSION = '0a0a0a0a-0000-4000-8000-00000000beef';
const CODEX_ID = '019a0000-0000-7000-8000-00000000beef';

let dir: string;

/** Writes `bytes` of `pattern`, repeated, then the tail lines. */
function build(path: string, head: string[], pattern: string[], bytes: number, tail: string[]): void {
  const fd = openSync(path, 'w');
  try {
    for (const l of head) writeSync(fd, `${l}\n`);
    const unit = `${pattern.join('\n')}\n`;
    const chunk = Buffer.from(unit.repeat(Math.max(1, Math.floor(MB / Buffer.byteLength(unit)))));
    for (let n = 0; n < bytes; n += chunk.length) writeSync(fd, chunk);
    for (const l of tail) writeSync(fd, `${l}\n`);
  } finally {
    closeSync(fd);
  }
}

const claudeBase = (uuid: string, at: string) =>
  `"uuid":"${uuid}","timestamp":"${at}","cwd":"/work/big","sessionId":"${SESSION}","version":"2.1.334","gitBranch":"main"`;

/** One tool call and its result, about 4 KB. */
function claudeToolPair(n: number): string[] {
  const at = '2026-12-01T09:00:00.000Z';
  return [
    `{"parentUuid":null,"isSidechain":false,"type":"assistant","message":{"id":"msg_f${n}","type":"message","role":"assistant","model":"claude-opus-5-5","content":[{"type":"tool_use","id":"toolu_f${n}","name":"Read","input":{"file_path":"src/file${n}.ts"}}],"stop_reason":"tool_use","usage":{"input_tokens":1,"cache_creation_input_tokens":0,"cache_read_input_tokens":90000,"output_tokens":40}},"requestedModel":"claude-opus-5-5",${claudeBase(`fa-${n}`, at)}}`,
    `{"parentUuid":"fa-${n}","isSidechain":false,"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_f${n}","content":"${'line of source code; '.repeat(180)}"}]},"toolUseResult":{"type":"text"},${claudeBase(`fu-${n}`, at)}}`,
  ];
}

const claudePrompt = (text: string, at: string) =>
  `{"parentUuid":null,"isSidechain":false,"type":"user","message":{"role":"user","content":"${text}"},"origin":{"kind":"human"},"promptSource":"typed",${claudeBase('p-1', at)}}`;

/** A transcript of `total` bytes whose last prompt is `promptBack` bytes from the end. */
function buildClaude(path: string, total: number, promptBack: number): void {
  const pairs = [0, 1, 2, 3, 4, 5, 6, 7].flatMap(claudeToolPair);
  const turn: string[] = [];
  const unit = `${pairs.join('\n')}\n`;
  for (let n = 0; n < promptBack; n += unit.length) turn.push(...pairs);
  build(
    path,
    [claudePrompt('An old prompt', '2026-12-01T08:00:00.000Z')],
    pairs,
    total - promptBack,
    [
      claudePrompt('Find the slow query', '2026-12-01T10:00:00.000Z'),
      ...turn,
      `{"parentUuid":"x","isSidechain":false,"type":"assistant","message":{"id":"msg_end","type":"message","role":"assistant","model":"claude-opus-5-5","content":[{"type":"text","text":"The slow query is the report join."}],"stop_reason":"end_turn","usage":{"input_tokens":3,"cache_creation_input_tokens":1000,"cache_read_input_tokens":250000,"output_tokens":400}},"requestedModel":"claude-opus-5-5",${claudeBase('a-end', '2026-12-01T10:30:00.000Z')}}`,
      `{"parentUuid":"a-end","isSidechain":false,"type":"system","subtype":"turn_duration","durationMs":1800000,${claudeBase('s-end', '2026-12-01T10:30:00.100Z')}}`,
      `{"type":"custom-title","customTitle":"slow query","sessionId":"${SESSION}"}`,
    ],
  );
}

const codexItem = (turn: string, item: string, at: string) =>
  `{"timestamp":"${at}","type":"event_msg","payload":{"type":"item_completed","thread_id":"${CODEX_ID}","turn_id":"${turn}","started_at_ms":0,"completed_at_ms":0,"item":${item}}}`;

function buildCodex(path: string, total: number, promptBack: number): void {
  const at = '2026-12-01T09:00:00.000Z';
  const calls = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((n) => [
    `{"timestamp":"${at}","type":"response_item","payload":{"type":"custom_tool_call","status":"completed","call_id":"call_f${n}","name":"exec","input":"cat src/file${n}.ts"}}`,
    `{"timestamp":"${at}","type":"response_item","payload":{"type":"custom_tool_call_output","call_id":"call_f${n}","output":"${'line of source code; '.repeat(180)}"}}`,
  ]);
  const unit = `${calls.join('\n')}\n`;
  const turn: string[] = [];
  for (let n = 0; n < promptBack; n += unit.length) turn.push(...calls);
  build(
    path,
    [
      `{"timestamp":"2026-12-01T08:00:00.000Z","type":"session_meta","payload":{"id":"${CODEX_ID}","cwd":"/work/big","originator":"codex-tui","cli_version":"0.171.0","source":"cli"}}`,
    ],
    calls,
    total - promptBack,
    [
      `{"timestamp":"2026-12-01T10:00:00.000Z","type":"event_msg","payload":{"type":"task_started","turn_id":"t-9","model_context_window":258400,"turn_attribution":{"turn_trigger":"user"}}}`,
      `{"timestamp":"2026-12-01T10:00:00.100Z","type":"turn_context","payload":{"cwd":"/work/big","model":"codex-model-a"}}`,
      codexItem('t-9', '{"type":"UserMessage","id":"i-1","content":[{"type":"text","text":"Find the slow query"}]}', '2026-12-01T10:00:00.200Z'),
      ...turn,
      codexItem('t-9', '{"type":"AgentMessage","id":"i-2","content":[{"type":"Text","text":"The slow query is the report join."}],"phase":"final_answer"}', '2026-12-01T10:30:00.000Z'),
      `{"timestamp":"2026-12-01T10:30:00.100Z","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":200000,"output_tokens":400,"total_tokens":200400},"model_context_window":258400}}}`,
      `{"timestamp":"2026-12-01T10:30:00.200Z","type":"event_msg","payload":{"type":"task_complete","turn_id":"t-9","last_agent_message":"The slow query is the report join."}}`,
    ],
  );
}

/** The median of five timed runs, after one run to warm the file cache. */
async function timed<T>(run: () => Promise<T>): Promise<{ ms: number; result: T }> {
  let result = await run();
  const times: number[] = [];
  for (let i = 0; i < 5; i++) {
    const t = performance.now();
    result = await run();
    times.push(performance.now() - t);
  }
  times.sort((a, b) => a - b);
  return { ms: times[2]!, result };
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'boardwalk-speed-'));
  buildClaude(join(dir, 'claude-200mb.jsonl'), 200 * MB, 1 * MB);
  buildClaude(join(dir, 'claude-prompt-7mb.jsonl'), 40 * MB, 7 * MB);
  buildClaude(join(dir, 'claude-prompt-20mb.jsonl'), 40 * MB, 20 * MB);
  buildCodex(join(dir, 'codex-200mb.jsonl'), 200 * MB, 1 * MB);
}, 120_000);

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('a large transcript', () => {
  it(`Claude Code: 200 MB, prompt 1 MB from the end, in under ${BUDGET_MS} ms`, async () => {
    const { ms, result } = await timed(() => summariseClaude(join(dir, 'claude-200mb.jsonl')));
    console.log(`Claude Code 200 MB: ${ms.toFixed(1)} ms`);
    expect(result).toMatchObject({
      title: 'slow query',
      turn: 'over',
      prompt: { text: 'Find the slow query' },
      reply: { text: 'The slow query is the report join.', final: true },
      context: { used: 3 + 1000 + 250000 + 400, window: 1_000_000 },
    });
    expect(ms).toBeLessThan(BUDGET_MS);
  });

  it(`Codex: 200 MB, prompt 1 MB from the end, in under ${BUDGET_MS} ms`, async () => {
    const { ms, result } = await timed(() => summariseCodex(join(dir, 'codex-200mb.jsonl')));
    console.log(`Codex 200 MB: ${ms.toFixed(1)} ms`);
    expect(result).toMatchObject({
      version: '0.171.0',
      turn: 'over',
      prompt: { text: 'Find the slow query' },
      reply: { text: 'The slow query is the report join.', final: true },
      context: { used: 200400, window: 258400 },
    });
    expect(ms).toBeLessThan(BUDGET_MS);
  });

  it('finds a prompt 7 MB back, the farthest one measured', async () => {
    const { ms, result } = await timed(() => summariseClaude(join(dir, 'claude-prompt-7mb.jsonl')));
    console.log(`Claude Code, prompt 7 MB back: ${ms.toFixed(1)} ms`);
    expect(result.prompt?.text).toBe('Find the slow query');
  });

  it('stops at the 16 MiB cap: a prompt 20 MB back is unknown, and the rest is still known', async () => {
    const { ms, result } = await timed(() => summariseClaude(join(dir, 'claude-prompt-20mb.jsonl')));
    console.log(`Claude Code, prompt 20 MB back: ${ms.toFixed(1)} ms`);
    expect(result.prompt).toBeNull();
    expect(result).toMatchObject({ turn: 'over', title: 'slow query', reply: { final: true } });
  });
});

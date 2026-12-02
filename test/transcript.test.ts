/**
 * The transcript summary (issue #5): one test per rule, each over a small
 * fixture transcript written by hand under test/fixtures/transcripts. Nothing
 * in them comes from a real conversation. The rules, and how each was
 * measured, are in docs/findings.md, "Transcripts".
 */
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  claudeSubagents,
  contextWindow,
  endsOnQuestion,
  PECK_CLOSING_LINE,
  questionLine,
  readsTranscript,
  summariseClaude,
  summariseCodex,
  summariseTranscript,
  type TranscriptSummary,
} from '../server/transcript/index.js';
import { codexHomeOf, rolloutSessionId } from '../server/transcript/codex.js';
import { ClaudeSummary, queuedPrompts } from '../server/transcript/claude.js';

const FIXTURES = fileURLToPath(new URL('./fixtures/transcripts/', import.meta.url));
const claude = (name: string) => summariseClaude(join(FIXTURES, 'claude', name));
const ROLLOUTS = join(FIXTURES, 'codex', 'sessions', '2026', '12', '01');
const codexFile = (id: string, time: string) => join(ROLLOUTS, `rollout-2026-12-01T${time}-${id}.jsonl`);
const PARSER = codexFile('019a0000-0000-7000-8000-00000000c0de', '10-00-00');
const DATABASE = codexFile('019a0000-0000-7000-8000-0000000000aa', '09-30-00');
const EXEC = codexFile('019a0000-0000-7000-8000-0000000000bb', '11-00-00');

/** Epoch seconds, as the summary gives times. */
const at = (iso: string) => Math.floor(Date.parse(iso) / 1000);

const UNKNOWN_FIELDS: (keyof TranscriptSummary)[] = [
  'version',
  'sessionId',
  'title',
  'dir',
  'branch',
  'model',
  'prompt',
  'reply',
  'question',
  'turn',
  'turnAt',
  'pending',
  'context',
  'apiError',
  'source',
];

describe('Claude Code: a finished turn', () => {
  it('gives every field from the tail', async () => {
    const s = await claude('turn-over.jsonl');
    expect(s).toMatchObject({
      harness: 'claude',
      problem: null,
      version: '2.1.334',
      sessionId: '0a0a0a0a-0000-4000-8000-000000000001',
      model: 'claude-opus-5-5',
      turn: 'over',
      turnAt: at('2026-12-01T10:00:10.000Z'),
      pending: [],
      queued: [],
      apiError: null,
      question: null,
      source: null,
    });
  });

  it('names the chat by its newest /rename title', async () => {
    expect((await claude('turn-over.jsonl')).title).toBe('health check');
  });

  it('takes the directory and branch from the newest record that has them', async () => {
    const s = await claude('turn-over.jsonl');
    expect(s.dir).toBe('/work/demo/.claude/worktrees/health');
    expect(s.branch).toBe('health');
  });

  it('gives the last prompt a person typed, and when', async () => {
    expect((await claude('turn-over.jsonl')).prompt).toEqual({
      text: 'Add a health check to the server',
      at: at('2026-12-01T10:00:00.000Z'),
    });
  });

  it('gives the reply that ended the turn, joined across its records, as final', async () => {
    expect((await claude('turn-over.jsonl')).reply).toEqual({
      text: 'Added `/health`.\n\nIt answers 200 with the uptime.',
      at: at('2026-12-01T10:00:10.000Z'),
      final: true,
    });
  });

  it('counts context use from the last reply: input, both cache counts and output', async () => {
    expect((await claude('turn-over.jsonl')).context).toEqual({ used: 5 + 200 + 3000 + 300, window: 1_000_000 });
  });

  it('has no title when the chat was never renamed, and not the automatic one', async () => {
    expect((await claude('tool-running.jsonl')).title).toBeNull();
  });
});

describe('Claude Code: a turn that is running', () => {
  it('reads a tool result as a turn still running', async () => {
    const s = await claude('tool-running.jsonl');
    expect(s.turn).toBe('running');
    expect(s.turnAt).toBe(at('2026-12-01T10:10:04.000Z'));
  });

  it('lists the tool call the last message still waits on, and not the one with a result', async () => {
    expect((await claude('tool-running.jsonl')).pending).toEqual([{ id: 'toolu_12', name: 'Read', questions: null }]);
  });

  it('gives the newest reply text as not final', async () => {
    expect((await claude('tool-running.jsonl')).reply).toEqual({
      text: 'I will read both files.',
      at: at('2026-12-01T10:10:03.000Z'),
      final: false,
    });
  });

  it('takes the window from the full model name when the one asked for is an alias', async () => {
    const b = new ClaudeSummary();
    b.push({
      type: 'assistant',
      requestedModel: 'opus',
      message: { id: 'm', model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [], usage: { input_tokens: 7 } },
    });
    expect(b.finish().context).toEqual({ used: 7, window: 1_000_000 });
  });

  it('takes the window from the [1m] model asked for', async () => {
    expect((await claude('tool-running.jsonl')).context).toEqual({ used: 2 + 400000 + 50, window: 1_000_000 });
  });

  it('gives a question tool its questions and options', async () => {
    const s = await claude('question-tool.jsonl');
    expect(s.turn).toBe('running');
    expect(s.pending).toEqual([
      {
        id: 'toolu_21',
        name: 'AskUserQuestion',
        questions: [
          { text: 'Which name should the service use?', header: 'Name', multiSelect: false, options: ['harbor', 'pier'] },
        ],
      },
    ]);
  });

  it('still lists a parallel call that waits after a prompt is taken mid-turn', async () => {
    const s = await claude('parallel-mid-turn.jsonl');
    expect(s.turn).toBe('running');
    expect(s.prompt?.text).toBe('use the changelog too');
    expect(s.queued).toEqual([]);
    expect(s.pending).toEqual([
      {
        id: 'toolu_a2',
        name: 'AskUserQuestion',
        questions: [{ text: 'Which version number?', header: 'Version', multiSelect: false, options: ['1.0.0', '0.9.0'] }],
      },
    ]);
  });
});

describe('Claude Code: how a turn ends', () => {
  it('gives the question a final reply ends on', async () => {
    const s = await claude('ends-on-question.jsonl');
    expect(s.turn).toBe('over');
    expect(s.question).toBe('**Shall I open the pull request?**');
  });

  it('shows the token count with no window for a model the table does not know', async () => {
    expect((await claude('ends-on-question.jsonl')).context).toEqual({ used: 4 + 1500 + 30, window: null });
  });

  it("reads Claude Code's own interrupt record as interrupted, past its synthetic reply", async () => {
    const s = await claude('interrupted.jsonl');
    expect(s.turn).toBe('interrupted');
    expect(s.turnAt).toBe(at('2026-12-01T11:00:04.200Z'));
    expect(s.pending).toEqual([]);
    expect(s.reply).toBeNull();
  });

  it('reads an API error in place of a reply as a failed turn, with its kind', async () => {
    const s = await claude('api-error.jsonl');
    expect(s.turn).toBe('error');
    expect(s.apiError).toEqual({
      kind: 'server_error',
      detail: 'connection_failed',
      text: 'API Error: Connection error.',
      at: at('2026-12-01T12:01:30.000Z'),
    });
    expect(s.prompt?.text).toBe('And the metrics?');
  });

  it('does not show an API error as the reply; the reply before it is not final', async () => {
    expect((await claude('api-error.jsonl')).reply).toEqual({
      text: 'The logs are clean.',
      at: at('2026-12-01T12:00:05.000Z'),
      final: false,
    });
  });

  it('reads an API error that stops on a tool call as a turn still running', async () => {
    const s = await claude('api-error-mid-turn.jsonl');
    expect(s.turn).toBe('running');
    expect(s.apiError).toBeNull();
    // The turn went past the error, so the call before it still waits.
    expect(s.pending).toEqual([{ id: 'toolu_61', name: 'Bash', questions: null }]);
  });
});

describe('Claude Code: what counts as a prompt', () => {
  it('skips task notifications, meta records and local slash commands', async () => {
    const s = await claude('harness-turns.jsonl');
    expect(s.prompt).toEqual({ text: 'Watch the build', at: at('2026-12-01T13:00:00.000Z') });
    // The local command after the reply starts no turn.
    expect(s.turn).toBe('over');
    expect(s.reply).toMatchObject({ text: 'The build passed.', final: true });
  });

  it('shows a slash command a person typed as they typed it', async () => {
    const s = await claude('skill-prompt.jsonl');
    expect(s.prompt).toEqual({ text: '/postmerge 12', at: at('2026-12-01T13:30:00.000Z') });
    expect(s.turn).toBe('running');
  });

  it('counts the prompt of a claude -p run', async () => {
    const s = await claude('sdk-prompt.jsonl');
    expect(s.prompt?.text).toBe('List the open issues');
    expect(s.turn).toBe('running');
  });

  it('counts a prompt taken mid-turn as the last prompt', async () => {
    expect((await claude('mid-turn-queue.jsonl')).prompt).toEqual({
      text: 'also update the docs',
      at: at('2026-12-01T14:00:12.000Z'),
    });
  });

  it('cuts a prompt at 200 characters', async () => {
    // Covered through the shared helper: one long prompt in a fixture would
    // only repeat it.
    const { firstChars } = await import('../server/transcript/text.js');
    expect(firstChars('x'.repeat(250), 200)).toHaveLength(200);
    expect(firstChars(`${'x'.repeat(199)}😀`, 200)).toBe('x'.repeat(199));
  });
});

describe('Claude Code: the input queue', () => {
  it('lists prompts still queued, oldest first, without task notifications or absorbed prompts', async () => {
    const s = await claude('mid-turn-queue.jsonl');
    expect(s.queued).toEqual(['then run the tests', 'and push it']);
    expect(s.pending).toEqual([{ id: 'toolu_82', name: 'Edit', questions: null }]);
  });

  it('empties the queue on popAll', async () => {
    expect((await claude('queue-popall.jsonl')).queued).toEqual([]);
  });

  it('takes a dequeue from the front', () => {
    const op = (operation: string, content?: string) => ({ type: 'queue-operation', operation, content });
    expect(queuedPrompts([op('enqueue', 'a'), op('enqueue', 'b'), op('dequeue')])).toEqual(['b']);
    expect(queuedPrompts([op('dequeue'), op('remove', 'nothing'), op('enqueue', 'c')])).toEqual(['c']);
  });
});

describe('Claude Code: subagent records beside the transcript', () => {
  it('counts them, and those that finished', async () => {
    expect(await claudeSubagents(join(FIXTURES, 'claude', 'with-subagents.jsonl'))).toEqual({ total: 2, finished: 1 });
  });

  it('is null when there are none', async () => {
    expect(await claudeSubagents(join(FIXTURES, 'claude', 'turn-over.jsonl'))).toBeNull();
  });
});

describe('Codex: a finished turn', () => {
  it('gives every field from the rollout and the index', async () => {
    const s = await summariseCodex(PARSER);
    expect(s).toMatchObject({
      harness: 'codex',
      problem: null,
      version: '0.171.0',
      sessionId: '019a0000-0000-7000-8000-00000000c0de',
      source: 'cli',
      model: 'codex-model-a',
      turn: 'over',
      turnAt: at('2026-12-01T10:06:00.000Z'),
      pending: [],
      queued: null,
      apiError: null,
      branch: null,
    });
  });

  it('names the thread by its newest line in session_index.jsonl', async () => {
    expect((await summariseCodex(PARSER)).title).toBe('parser cleanup');
  });

  it('takes the directory from the newest turn context', async () => {
    expect((await summariseCodex(PARSER)).dir).toBe('/work/parser/pkg');
  });

  it('counts a prompt typed mid-turn as the last prompt', async () => {
    expect((await summariseCodex(PARSER)).prompt).toEqual({
      text: 'keep the old exports too',
      at: at('2026-12-01T10:05:30.000Z'),
    });
  });

  it('gives the final answer as the final reply, and the question it ends on', async () => {
    const s = await summariseCodex(PARSER);
    expect(s.reply).toEqual({
      text: 'Split into lexer.ts and parser.ts, and kept the old exports.\n\nWant me to run the tests?',
      at: at('2026-12-01T10:05:59.000Z'),
      final: true,
    });
    expect(s.question).toBe('Want me to run the tests?');
  });

  it('takes context use and the window from the last token count', async () => {
    expect((await summariseCodex(PARSER)).context).toEqual({ used: 12000, window: 258400 });
  });
});

describe('Codex: other states', () => {
  it('reads a turn with no task_complete as running, waiting on its question tool', async () => {
    const s = await summariseCodex(DATABASE);
    expect(s.turn).toBe('running');
    expect(s.title).toBe('database choice');
    expect(s.pending).toEqual([
      {
        id: 'call_q',
        name: 'request_user_input_async',
        questions: [{ text: 'Which database?', header: null, multiSelect: false, options: ['sqlite', 'postgres'] }],
      },
    ]);
    expect(s.reply).toEqual({ text: 'Two choices fit.', at: at('2026-12-01T09:30:05.000Z'), final: false });
    // No token count yet: unknown, not zero.
    expect(s.context).toBeNull();
  });

  it('reads turn_aborted as interrupted, and says a codex exec started it', async () => {
    const s = await summariseCodex(EXEC);
    expect(s.turn).toBe('interrupted');
    expect(s.turnAt).toBe(at('2026-12-01T11:00:05.000Z'));
    expect(s.source).toBe('exec');
    expect(s.title).toBeNull();
    expect(s.prompt?.text).toBe('Summarise the error log');
  });

  it('finds the session id in the file name and CODEX_HOME above the day folder', () => {
    expect(rolloutSessionId(PARSER)).toBe('019a0000-0000-7000-8000-00000000c0de');
    expect(codexHomeOf(PARSER)).toBe(join(FIXTURES, 'codex'));
    expect(codexHomeOf('/elsewhere/rollout.jsonl')).toBeNull();
  });
});

describe('a transcript that cannot be read', () => {
  for (const harness of ['claude', 'codex'] as const) {
    it(`${harness}: a missing file is unknown in every field, and says why`, async () => {
      const s = await summariseTranscript(join(FIXTURES, 'no-such-file.jsonl'), harness);
      expect(s.problem).toBe('missing');
      for (const f of UNKNOWN_FIELDS) expect(s[f], f).toBeNull();
      expect(s.queued).toBeNull();
    });

    it(`${harness}: an empty file is unknown in every field`, async () => {
      const s = await summariseTranscript(join(FIXTURES, 'claude', 'empty.jsonl'), harness);
      expect(s.problem).toBe('empty');
      for (const f of UNKNOWN_FIELDS) expect(s[f], f).toBeNull();
    });

    it(`${harness}: a file that is one line cut off is unknown in every field`, async () => {
      const s = await summariseTranscript(join(FIXTURES, 'claude', 'only-partial.jsonl'), harness);
      expect(s.problem).toBeNull();
      for (const f of UNKNOWN_FIELDS) expect(s[f], f).toBeNull();
    });

    it(`${harness}: a directory is unreadable, not a crash`, async () => {
      const s = await summariseTranscript(join(FIXTURES, 'claude'), harness);
      expect(s.problem).toBe('unreadable');
    });
  }

  it('reads the complete lines before a last line cut mid-write', async () => {
    const s = await claude('truncated.jsonl');
    expect(s.prompt?.text).toBe('Add a health check to the server');
    // The newest complete record is the first reply's tool call.
    expect(s.turn).toBe('running');
    expect(s.title).toBe('an older name');
  });

  it('only Claude Code and Codex have a reader', () => {
    expect(readsTranscript('claude')).toBe(true);
    expect(readsTranscript('codex')).toBe(true);
    expect(readsTranscript('opencode')).toBe(false);
    expect(readsTranscript(null)).toBe(false);
  });
});

describe('the question test (card spec, section 7; changed 2026-12-02, #28)', () => {
  it.each([
    ['Shall I merge it?', true],
    ['Shall I merge it?\n\n\n', true],
    ['**Shall I merge it?**', true],
    ['Run `npm test?`', true],
    ['_Ready?_  ', true],
    ['Is it done? Yes.', false],
    ['Done.', false],
    ['', false],
    // The cases in #28: a question followed by its options, or by a note in brackets.
    ['Shall I merge it?\n\n- yes, now\n- no, wait for CI', true],
    ['Want me to push it? (It is not pushed yet.)', true],
    ['Want me to?\n\n- yes\n- no', true],
    // A closing sentence after the list is the last line, and it is no question.
    ['Shall I merge it?\n\n- yes, now\n- no, wait for CI\n\nI will wait until then.', false],
    ['Which one?\n1. the first\n2. the second', true],
    ['Which one?\n  * nested\n    - deeper', true],
    ['Want me to push it?\n\n(It is not pushed yet.)', true],
    ['Push it? _(see (a) and (b))_', true],
    ['- is this a question?\n- or this?', false],
    ['Here is the list:\n- what is x?', false],
    // A question inside the note is dropped with the note.
    ['Merge it (or wait?)', false],
    ['Push it? (see a', false],
  ])('%j ends on a question: %s', (text, expected) => {
    expect(endsOnQuestion(text)).toBe(expected);
  });

  it('gives the line it found, which the card shows', () => {
    expect(questionLine('Shall I merge it?\n\n- yes, now\n- no, wait for CI')).toBe('Shall I merge it?');
    expect(questionLine('Want me to push it? (It is not pushed yet.)')).toBe('Want me to push it?');
    expect(questionLine('**Shall I merge it?**\n')).toBe('**Shall I merge it?**');
    expect(questionLine('Done.')).toBeNull();
  });

  it('shows the question line on the card, not the last list item', () => {
    const b = new ClaudeSummary();
    b.push({
      type: 'assistant',
      message: {
        id: 'm',
        model: 'claude-opus-5-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Tests pass.\n\nShall I merge it?\n\n- yes, now\n- no, wait for CI' }],
      },
    });
    expect(b.finish().question).toBe('Shall I merge it?');
  });

  it('takes linear time on a very long run of spaces, marks, brackets or list items', () => {
    // A regular expression took 1.7 s on a run of 40,000 spaces, and four
    // times that for twice the run. These are 250,000 long.
    const run = 250_000;
    const cases: [string, boolean][] = [
      [`Is it?${'*'.repeat(run)}x`, false],
      [`a${' '.repeat(run)}b`, false],
      [`Is it?${' *_)`'.repeat(run / 5)}`, true],
      [`Done.${'\n \t'.repeat(run / 3)}`, false],
      [`Pick one?\n${'- an option\n'.repeat(run / 12)}`, true],
      [`Pick one?\n${' '.repeat(run)}- an option`, true],
      [`Push it? ${'('.repeat(run)}${')'.repeat(run)}`, true],
      [`Push it? ${')'.repeat(run)}`, true],
      [`Push it ${'('.repeat(run)}`, false],
      [`${'1'.repeat(run)}. a?`, false],
    ];
    const t = performance.now();
    for (const [text, expected] of cases) expect(endsOnQuestion(text), text.slice(0, 20)).toBe(expected);
    expect(performance.now() - t).toBeLessThan(100);
  });
});

describe('the peck rule of the question test (card spec, section 7; #73)', () => {
  // Written by hand in the peck skill's format: questions, the assumptions, the closing line.
  const peck = [
    'The plan is ready. Two things change what I build.',
    '',
    '**Q1 · Where the cache lives**',
    'It can live in memory or on disk. Memory is lost on a restart.',
    '*Recommend:* on disk, so a restart keeps it.',
    '',
    '**Q2 · Should old entries expire?**',
    'A day is enough for every case I found.',
    '*Recommend:* yes, after a day.',
    '',
    '**Assuming, unless you say otherwise:**',
    '- the cache is per user',
    '',
    PECK_CLOSING_LINE,
  ].join('\n');

  it('a reply that ends on the closing line is WAITING, though no line ends with "?"', () => {
    expect(endsOnQuestion(peck)).toBe(true);
    expect(endsOnQuestion(`${peck}\n\n  \n`)).toBe(true);
    expect(endsOnQuestion(`${peck}   `)).toBe(true);
  });

  it('shows the first question of the peck, the **Q1 line', () => {
    expect(questionLine(peck)).toBe('**Q1 · Where the cache lives**');
  });

  it('shows the **Q1 line nearest the closing line, not an earlier one or a Q10', () => {
    const two = ['**Q1 · an earlier round**', '', 'Thanks. Round two:', '', '**Q1 · Which port?**', PECK_CLOSING_LINE].join('\n');
    expect(questionLine(two)).toBe('**Q1 · Which port?**');
    const ten = ['**Q1 · First**', '**Q10 · Tenth**', PECK_CLOSING_LINE].join('\n');
    expect(questionLine(ten)).toBe('**Q1 · First**');
    expect(questionLine(`  **Q1**\n${PECK_CLOSING_LINE}`)).toBe('**Q1**');
  });

  it('shows the closing line when the questions are not in this reply', () => {
    expect(questionLine(`The questions are in my last message.\n\n${PECK_CLOSING_LINE}`)).toBe(PECK_CLOSING_LINE);
    expect(questionLine(`> ${PECK_CLOSING_LINE}`)).toBe(PECK_CLOSING_LINE);
  });

  it('takes the closing line as the skill quotes it, with one ">"', () => {
    expect(endsOnQuestion(`**Q1 · Pick one**\n\n> ${PECK_CLOSING_LINE}`)).toBe(true);
    expect(endsOnQuestion(`**Q1 · Pick one**\n\n>${PECK_CLOSING_LINE}`)).toBe(true);
    expect(questionLine(`**Q1 · Pick one**\n\n> ${PECK_CLOSING_LINE}`)).toBe('**Q1 · Pick one**');
  });

  it.each([
    // Another wording is not the fixed line.
    ['reworded', '**Q1 · Pick one**\n\nReply `defaults` to take my recommendations.'],
    ['without the backticks', '**Q1 · Pick one**\n\nReply defaults to take every recommendation, or answer only the ones you want to change.'],
    ['cut short', '**Q1 · Pick one**\n\nReply `defaults` to take every recommendation, or answer only the ones you'],
    ['with more after it on the line', `**Q1 · Pick one**\n\n${PECK_CLOSING_LINE} Then I build it.`],
    ['in italics', `**Q1 · Pick one**\n\n*${PECK_CLOSING_LINE}*`],
    ['quoted twice', `**Q1 · Pick one**\n\n> > ${PECK_CLOSING_LINE}`],
    ['as a list item', `**Q1 · Pick one**\n\n- ${PECK_CLOSING_LINE}`],
    // The closing line, then a sentence after it: the last line is the sentence.
    ['followed by a line', `**Q1 · Pick one**\n\n${PECK_CLOSING_LINE}\n\nI am off to lunch.`],
  ])('%s is not a peck', (_, text) => {
    expect(endsOnQuestion(text)).toBe(false);
  });

  it('the question mark rule still applies to a reply that is no peck', () => {
    expect(questionLine(`${PECK_CLOSING_LINE}\n\nShall I merge it?`)).toBe('Shall I merge it?');
  });

  it('takes linear time on a long run of spaces, quote marks or lines with no **Q1', () => {
    const run = 250_000;
    const cases: [string, string | null][] = [
      [`${' '.repeat(run)}${PECK_CLOSING_LINE}${' '.repeat(run)}`, PECK_CLOSING_LINE],
      [`${'>'.repeat(run)} ${PECK_CLOSING_LINE}`, null],
      [`${'**Q\n'.repeat(run / 4)}${PECK_CLOSING_LINE}`, PECK_CLOSING_LINE],
      [`${'**Q11\n'.repeat(run / 6)}${PECK_CLOSING_LINE}`, PECK_CLOSING_LINE],
      [`**Q1 · first\n${'x\n'.repeat(run / 2)}${PECK_CLOSING_LINE}`, '**Q1 · first'],
      [`${`${PECK_CLOSING_LINE}\n`.repeat(run / 90)}Done.`, null],
    ];
    const t = performance.now();
    for (const [text, expected] of cases) expect(questionLine(text), text.slice(0, 20)).toBe(expected);
    expect(performance.now() - t).toBeLessThan(100);
  });
});

describe('the context window table', () => {
  it.each([
    ['claude-opus-5-5', 1_000_000],
    ['claude-fable-5-2', 1_000_000],
    ['claude-haiku-4-5', 200_000],
    ['claude-haiku-4-5-20251001', 200_000],
    ['claude-sonnet-4-5-20250929[1m]', 1_000_000],
    ['claude-unknown-9', null],
    [null, null],
  ])('%s has a window of %s', (model, window) => {
    expect(contextWindow(model)).toBe(window);
  });
});

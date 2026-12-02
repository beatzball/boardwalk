/**
 * The conversation view (issue #5): the visible messages, oldest first,
 * without tool traffic, sidechains or harness turns; `!` commands with their
 * output; a page at a time from the end, with a cursor to load earlier ones.
 */
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readConversation, type ChatMessage } from '../server/transcript/index.js';

const FIXTURES = fileURLToPath(new URL('./fixtures/transcripts/', import.meta.url));
const CLAUDE = join(FIXTURES, 'claude', 'conversation.jsonl');
const CODEX = join(
  FIXTURES,
  'codex',
  'sessions',
  '2026',
  '12',
  '01',
  'rollout-2026-12-01T10-00-00-019a0000-0000-7000-8000-00000000c0de.jsonl',
);

const brief = (m: ChatMessage) => ({ role: m.role, text: m.text, ...(m.output !== undefined ? { output: m.output } : {}), ...(m.midTurn ? { midTurn: true } : {}) });

describe('Claude Code conversation', () => {
  it('shows the visible messages oldest first, and nothing else', async () => {
    const page = await readConversation(CLAUDE, 'claude');
    expect(page.problem).toBeNull();
    expect(page.before).toBeNull();
    expect(page.messages.map(brief)).toEqual([
      { role: 'user', text: 'Show me the files' },
      { role: 'assistant', text: 'Here they are.' },
      // Two records of one reply are one message; the sidechain's words are not shown.
      { role: 'assistant', text: 'There are two files.\n\nBoth are small.' },
      { role: 'shell', text: 'git status', output: 'On branch main\nwarning: one stale ref' },
      { role: 'user', text: 'Commit them' },
      // The task notification is the harness's; the prompt taken mid-turn is the person's.
      { role: 'user', text: 'with a short message', midTurn: true },
      { role: 'error', text: 'API Error: Connection error.' },
    ]);
  });

  it('gives each message an id that stays the same from page to page', async () => {
    const all = await readConversation(CLAUDE, 'claude');
    const last = await readConversation(CLAUDE, 'claude', { limit: 2 });
    expect(last.messages.map((m) => m.id)).toEqual(all.messages.slice(-2).map((m) => m.id));
    expect(new Set(all.messages.map((m) => m.id)).size).toBe(all.messages.length);
    expect(all.messages[0]!.at).toBe(Math.floor(Date.parse('2026-12-01T15:00:00.000Z') / 1000));
  });

  it('loads earlier pages from the cursor, with no gap and no repeat', async () => {
    const all = (await readConversation(CLAUDE, 'claude')).messages.map((m) => m.id);
    for (const limit of [1, 2, 3]) {
      const seen: string[] = [];
      let before: number | undefined;
      for (let pages = 0; pages < 20; pages++) {
        const page = await readConversation(CLAUDE, 'claude', { limit, before });
        seen.unshift(...page.messages.map((m) => m.id));
        expect(page.messages.length).toBeLessThanOrEqual(limit);
        if (page.before === null) break;
        before = page.before;
      }
      expect(seen, `limit ${limit}`).toEqual(all);
    }
  });

  it('keeps a reply whole across a page boundary, and a command with its output', async () => {
    const all = (await readConversation(CLAUDE, 'claude')).messages;
    let before: number | undefined;
    const seen: ChatMessage[] = [];
    do {
      const page = await readConversation(CLAUDE, 'claude', { limit: 1, before });
      seen.unshift(...page.messages);
      before = page.before ?? undefined;
    } while (before !== undefined);
    // One message a page: the two-record reply and the command with its
    // output still come out whole.
    expect(seen.map(brief)).toEqual(all.map(brief));
  });

  it('goes on from where a small read cap stopped', async () => {
    const all = (await readConversation(CLAUDE, 'claude')).messages.map((m) => m.id);
    const seen: string[] = [];
    let before: number | undefined;
    for (let pages = 0; pages < 200; pages++) {
      const page = await readConversation(CLAUDE, 'claude', { before, cap: 700 });
      seen.unshift(...page.messages.map((m) => m.id));
      if (page.before === null) break;
      expect(page.before).toBeLessThan(before ?? Infinity);
      before = page.before;
    }
    expect(seen).toEqual(all);
  });

  it('is empty, and says why, for a file it cannot read', async () => {
    expect(await readConversation(join(FIXTURES, 'nope.jsonl'), 'claude')).toEqual({
      messages: [],
      before: null,
      problem: 'missing',
    });
    expect((await readConversation(join(FIXTURES, 'claude', 'only-partial.jsonl'), 'claude')).messages).toEqual([]);
  });
});

describe('Codex conversation', () => {
  it('shows prompts and the agent messages, without tool calls or added context', async () => {
    const page = await readConversation(CODEX, 'codex');
    expect(page.messages.map(brief)).toEqual([
      { role: 'user', text: 'Read the parser and list its entry points' },
      { role: 'assistant', text: 'It has three entry points.' },
      { role: 'user', text: 'Now split it into two files' },
      { role: 'assistant', text: 'Splitting it now.' },
      { role: 'user', text: 'keep the old exports too' },
      {
        role: 'assistant',
        text: 'Split into lexer.ts and parser.ts, and kept the old exports.\n\nWant me to run the tests?',
      },
    ]);
  });
});

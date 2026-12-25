/**
 * The card detail (issue #8): what the server reads for one card, how
 * roost's reply joins the transcript's conversation, how the page keeps it
 * current, and how it travels in the page. The browser suite
 * (test/browser/detail.spec.ts) checks what is drawn, against a real roost.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { html } from 'lit';
import { render } from '@lit-labs/ssr';
import { collectResult } from '@lit-labs/ssr/lib/render-result.js';
import {
  afterEarlier,
  afterNewest,
  conversationMark,
  detailPath,
  NEW_CONVERSATION,
  withEarlier,
  withNewest,
  type CardDetail,
  type DetailMessage,
  type EarlierPage,
} from '../board/detail.js';
import { decodePageDetail, encodePageDetail, keyFromParam, loadPageDetail, setDetailLoader } from '../board/page-detail.js';
import { conversationOf, readCardDetail, readEarlier, UNKNOWN_CARD, withRoostReply, type DetailDeps } from '../server/board/detail.js';
import { renderMarkdown } from '../server/board/markdown.js';
import { MemorySource } from '../server/board/source.js';
import type { ReplyRead, ReplyResult } from '../server/fleet/index.js';
import type { ChatMessage, ConversationOptions, ConversationPage } from '../server/transcript/index.js';
import { MESSAGE_CHARS } from '../server/transcript/text.js';
import '../pages/card/[key].js';
import { card } from './lib/cards.js';
import type { H3Event } from 'h3';

const reply = (fields: Partial<ReplyRead> = {}): ReplyRead => ({
  pane: '%3',
  source: 'reply',
  state: 'done',
  stale: false,
  errorReason: null,
  turn: 4,
  text: 'Merged the fix.',
  lossy: false,
  sentBy: null,
  final: true,
  background: null,
  ...fields,
});

const chat = (id: number, role: ChatMessage['role'], text: string): ChatMessage => ({ id: String(id), role, text, at: 1_796_183_000 + id });

const TWO_TURNS: ChatMessage[] = [
  chat(10, 'user', 'Fix the bug.'),
  chat(20, 'assistant', 'Looking at it.'),
  chat(30, 'assistant', 'Fixed **it**.'),
  chat(40, 'user', 'Now merge it.'),
  chat(50, 'assistant', 'Merging.'),
  chat(60, 'assistant', 'Merged the fix (from the transcript).'),
];

interface Calls {
  conversation: { path: string; opts: ConversationOptions }[];
  replies: string[];
}

function deps(
  page: ConversationPage | null,
  read: ReplyResult | null,
  calls: Calls = { conversation: [], replies: [] },
): DetailDeps {
  return {
    conversation: async (path, _harness, opts) => {
      calls.conversation.push({ path, opts });
      if (!page) throw new Error('unreadable');
      return page;
    },
    readReply: async (pane) => {
      calls.replies.push(pane);
      if (!read) throw new Error('roost is gone');
      return read;
    },
    render: renderMarkdown,
    now: () => 1_796_183_200_000,
  };
}

const page = (messages: ChatMessage[], before: number | null = null): ConversationPage => ({ messages, before, problem: null });

/** A source with one Claude Code card whose transcript is at `/t/a.jsonl`. */
function sourceWith(fields: Parameters<typeof card>[0] = {}, target: Partial<Parameters<MemorySource['setTarget']>[1]> = {}) {
  const c = card({ key: 'p-abc-def-g', name: 'api', ...fields });
  const s = new MemorySource([c]);
  s.setTarget(c.key, {
    open: true,
    replyPane: 'p-abc-def-g',
    transcript: { path: '/t/a.jsonl', harness: 'claude' },
    ...target,
  });
  return { s, c };
}

describe('reading a card', () => {
  it('returns the conversation while the first review is still pending', async () => {
    const { s, c } = sourceWith();
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const requests: string[] = [];
    const source = Object.assign(s, { reviewDetail(key: string) { requests.push(key); return pending; } });
    try {
      const detail = await readCardDetail(source, c.key, 'm-1', deps(page(TWO_TURNS), null));
      expect(detail.messages.length).toBeGreaterThan(0);
      expect(requests).toEqual([c.key]);
    } finally {
      release();
    }
  }, 1500);


  it('a key the board does not know opens nothing, and says why', async () => {
    const d = await readCardDetail(new MemorySource(), 'p-zzz-zzz-z', 'm-1', deps(null, null));
    expect(d).toMatchObject({ key: 'p-zzz-zzz-z', model: 'm-1', card: null, status: 'unknown', messages: [], notes: [UNKNOWN_CARD] });
  });

  it('reads the newest page of the transcript, 100 messages, and roost read for the pane', async () => {
    const { s, c } = sourceWith();
    const calls: Calls = { conversation: [], replies: [] };
    const same = reply({ text: 'Merged the fix (from the transcript).' });
    const d = await readCardDetail(s, c.key, 'm-1', deps(page(TWO_TURNS, 7), { ok: true, reply: same }, calls));
    expect(calls.conversation).toEqual([{ path: '/t/a.jsonl', opts: { limit: 100 } }]);
    expect(calls.replies).toEqual(['p-abc-def-g']);
    expect(d.status).toBe('open');
    expect(d.card?.key).toBe(c.key);
    expect(d.before).toBe(7);
    expect(d.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'assistant', 'user', 'assistant', 'assistant']);
  });

  it('prompts stay text; the agent\'s words are Markdown', async () => {
    const { s, c } = sourceWith();
    const d = await readCardDetail(s, c.key, 'm-1', deps(page(TWO_TURNS), { ok: true, reply: reply() }));
    expect(d.messages[0]).toMatchObject({ text: 'Fix the bug.', html: null });
    expect(d.messages[2]).toMatchObject({ text: null, html: '<p>Fixed <strong>it</strong>.</p>\n' });
  });

  it("roost's reply takes the place of the agent's last message after the last prompt, when it is the same reply", async () => {
    const { s, c } = sourceWith();
    // The same words, joined another way: the transcript and the hook each
    // join a reply's parts their own way.
    const same = [...TWO_TURNS.slice(0, 5), chat(60, 'assistant', 'Merged\n\nthe  fix.')];
    const d = await readCardDetail(s, c.key, 'm-1', deps(page(same), { ok: true, reply: reply() }));
    expect(d.messages).toHaveLength(6);
    const last = d.messages.at(-1)!;
    expect(last).toMatchObject({ id: '60', at: 1_796_183_060, role: 'assistant', html: '<p>Merged the fix.</p>\n', roost: { turn: 4, final: true } });
    // The earlier words of the same turn stay.
    expect(d.messages[4]!.html).toContain('Merging.');
  });

  it("roost records turn 5 before the transcript has it: turn 4's reply stays, and turn 5's goes after it", async () => {
    // The badge changed after turn 4's prompt (at ..040): turn 5 ended.
    const { s, c } = sourceWith({ since: 1_796_183_070 });
    const d = await readCardDetail(s, c.key, 'm-1', deps(page(TWO_TURNS), { ok: true, reply: reply({ turn: 5, text: 'Deployed it.' }) }));
    expect(d.messages.map((m) => m.id)).toEqual(['10', '20', '30', '40', '50', '60', 'r5']);
    expect(d.messages[5]).toMatchObject({ at: 1_796_183_060, html: '<p>Merged the fix (from the transcript).</p>\n' });
    expect(d.messages[5]!.roost).toBeUndefined();
    expect(d.messages[6]).toMatchObject({ at: null, html: '<p>Deployed it.</p>\n', roost: { turn: 5 } });
    expect(d.other).toBeNull();
  });

  it("roost's reply from an earlier turn takes that turn's place, never the end (#84)", async () => {
    // roost's reply is turn 3's words; the transcript has turn 4 after it,
    // over, and ended with other words: the evidence that roost's is older.
    // The badge changed after turn 4's prompt, so time alone would call it new.
    const ended = { text: 'Merged the fix (from the transcript).', at: 1_796_183_060, final: true };
    const { s, c } = sourceWith({ since: 1_796_183_070, reply: ended });
    const old = reply({ turn: 3, text: 'Fixed **it**.' });
    const d = await readCardDetail(s, c.key, 'm-1', deps(page(TWO_TURNS), { ok: true, reply: old }));
    expect(d.messages.map((m) => m.id)).toEqual(['10', '20', '30', '40', '50', '60']);
    expect(d.messages[2]).toMatchObject({ id: '30', at: 1_796_183_030, roost: { turn: 3 } });
    expect(d.messages[5]!.roost).toBeUndefined();
    expect(d.other).toBeNull();
  });

  it("roost's reply from before the last prompt, with words not on the page, is shown apart as an earlier turn's (#84)", async () => {
    // The badge last changed before turn 4's prompt (at ..040).
    const { s, c } = sourceWith({ since: 1_796_183_035 });
    const old = reply({ turn: 3, text: 'Words from a page before this one.' });
    const d = await readCardDetail(s, c.key, 'm-1', deps(page(TWO_TURNS), { ok: true, reply: old }));
    expect(d.messages.map((m) => m.id)).toEqual(['10', '20', '30', '40', '50', '60']);
    expect(d.messages.every((m) => !m.roost)).toBe(true);
    expect(d.other).toEqual({ kind: 'stale', text: 'Words from a page before this one.', turn: 3, state: 'done' });
  });

  it("a prompt with no reply yet: roost's reply goes after it only when it is not older than the prompt (#84)", async () => {
    const toPrompt = TWO_TURNS.slice(0, 4);
    const newer = reply({ turn: 4, text: 'Deployed it.' });
    // Recorded after the prompt: the transcript is behind.
    const after = sourceWith({ since: 1_796_183_045 });
    const d1 = await readCardDetail(after.s, after.c.key, 'm-1', deps(page(toPrompt), { ok: true, reply: newer }));
    expect(d1.messages.map((m) => m.id)).toEqual(['10', '20', '30', '40', 'r4']);
    // Recorded before it: turn 3's reply, in its place.
    const before = sourceWith({ since: 1_796_183_035 });
    const d2 = await readCardDetail(before.s, before.c.key, 'm-1', deps(page(toPrompt), { ok: true, reply: reply({ turn: 3, text: 'Fixed **it**.' }) }));
    expect(d2.messages.map((m) => m.id)).toEqual(['10', '20', '30', '40']);
    expect(d2.messages[2]!.roost).toEqual({ turn: 3, final: true, background: null });
  });

  it("with no time to go by, roost's reply goes at the end only when the transcript has no reply after its last prompt", async () => {
    const { s, c } = sourceWith({ since: null });
    const d = await readCardDetail(s, c.key, 'm-1', deps(page(TWO_TURNS), { ok: true, reply: reply({ turn: 5, text: 'Deployed it.' }) }));
    expect(d.messages.map((m) => m.id)).toEqual(['10', '20', '30', '40', '50', '60']);
    expect(d.other).toMatchObject({ kind: 'stale', turn: 5 });
  });

  it("a transcript copy that was cut is the same reply when roost's whole copy starts with it", async () => {
    const { s, c } = sourceWith();
    const whole = `${'word '.repeat(30)}the end.`;
    const cut: ChatMessage = { ...chat(60, 'assistant', 'word '.repeat(20)), truncated: true };
    const d = await readCardDetail(s, c.key, 'm-1', deps(page([...TWO_TURNS.slice(0, 5), cut]), { ok: true, reply: reply({ text: whole }) }));
    expect(d.messages.map((m) => m.id)).toEqual(['10', '20', '30', '40', '50', '60']);
    expect(d.messages[5]!.html).toContain('the end.');
    expect(d.messages[5]!.truncated).toBeUndefined();
  });

  it("is added at the end when the transcript has no reply after the last prompt", async () => {
    const { s, c } = sourceWith();
    const d = await readCardDetail(s, c.key, 'm-1', deps(page(TWO_TURNS.slice(0, 4)), { ok: true, reply: reply() }));
    expect(d.messages.map((m) => m.id)).toEqual(['10', '20', '30', '40', 'r4']);
  });

  it("a closed pane's kept reply (source record) is a reply too", async () => {
    const { s, c } = sourceWith({ since: 1_796_183_070 }, { open: false, replyPane: '%3' });
    const calls: Calls = { conversation: [], replies: [] };
    const d = await readCardDetail(s, c.key, 'm-1', deps(page(TWO_TURNS), { ok: true, reply: reply({ source: 'record', state: null }) }, calls));
    expect(calls.replies).toEqual(['%3']);
    expect(d.status).toBe('closed');
    expect(d.messages.at(-1)!.roost).toBeDefined();
  });

  it('a stale reply is shown apart, as an earlier turn\'s, never as the reply', async () => {
    const { s, c } = sourceWith();
    const d = await readCardDetail(s, c.key, 'm-1', deps(page(TWO_TURNS), { ok: true, reply: reply({ stale: true, state: 'working', turn: 3 }) }));
    expect(d.messages.at(-1)!.roost).toBeUndefined();
    expect(d.other).toEqual({ kind: 'stale', text: 'Merged the fix.', turn: 3, state: 'working' });
  });

  it('the screen is shown apart, as the screen, as text', async () => {
    const { s, c } = sourceWith();
    const d = await readCardDetail(s, c.key, 'm-1', deps(page(TWO_TURNS), { ok: true, reply: reply({ source: 'screen', text: '> **not markdown**', turn: null }) }));
    expect(d.messages.every((m) => !m.roost)).toBe(true);
    expect(d.other).toEqual({ kind: 'screen', text: '> **not markdown**', turn: null, state: 'done' });
  });

  it('a harness with no transcript the board reads: roost\'s reply is all there is, and the page says so', async () => {
    const { s, c } = sourceWith({ harness: 'opencode' }, { transcript: null });
    const calls: Calls = { conversation: [], replies: [] };
    const d = await readCardDetail(s, c.key, 'm-1', deps(null, { ok: true, reply: reply() }, calls));
    expect(calls.conversation).toEqual([]);
    expect(d.notes).toEqual(["opencode keeps no transcript the board reads; roost's recorded reply is all there is (roost#152)."]);
    expect(d.messages).toHaveLength(1);
    expect(d.messages[0]).toMatchObject({ id: 'r4', role: 'assistant' });
  });

  it('a session outside roost: no pane to read, and the page says so', async () => {
    const { s, c } = sourceWith({ key: 's:abc', origin: 'outside', pane: null }, { open: true, replyPane: null, transcript: null });
    const calls: Calls = { conversation: [], replies: [] };
    const d = await readCardDetail(s, c.key, 'm-1', deps(null, null, calls));
    expect(calls.replies).toEqual([]);
    expect(d.status).toBe('outside');
    expect(d.notes[0]).toContain('not in a roost pane');
  });

  it('a transcript that is gone, and a roost read that failed, each say so; neither throws', async () => {
    const { s, c } = sourceWith();
    const d = await readCardDetail(
      s,
      c.key,
      'm-1',
      deps({ messages: [], before: null, problem: 'missing' }, { ok: false, warnings: [{ code: 'read-failed', text: 'roost read for p-abc-def-g exited 1' }] }),
    );
    expect(d.notes).toEqual(['The transcript is not at the path roost has for this pane.']);
    expect(d.warnings).toEqual([{ code: 'read-failed', text: 'roost read for p-abc-def-g exited 1' }]);
    const thrown = await readCardDetail(s, c.key, 'm-1', deps(null, null));
    expect(thrown.notes).toEqual(['The transcript could not be read.']);
    expect(thrown.warnings).toEqual([{ code: 'read-failed', text: 'roost read failed.' }]);
  });

  it('a reply with a script and an img with onerror is text in the HTML', async () => {
    const { s, c } = sourceWith({ harness: 'opencode' }, { transcript: null });
    const text = 'Done. <script>window.__ran = 1</script> <img src=x onerror="window.__ran = 2">';
    const d = await readCardDetail(s, c.key, 'm-1', deps(null, { ok: true, reply: reply({ text }) }));
    const out = d.messages[0]!.html!;
    expect(out).not.toMatch(/<script|<img/i);
    expect(out).toContain('&lt;script&gt;');
  });

  it('a reply of 12 KB and more is whole; one past 100,000 characters is cut and says so', async () => {
    const { s, c } = sourceWith({ harness: 'opencode' }, { transcript: null });
    const long = `START ${'word '.repeat(2600)}END`;
    expect(long.length).toBeGreaterThan(12 * 1024);
    const d = await readCardDetail(s, c.key, 'm-1', deps(null, { ok: true, reply: reply({ text: long }) }));
    expect(d.messages[0]!.html).toBe(`<p>${long}</p>\n`);
    expect(d.messages[0]!.truncated).toBeUndefined();

    const huge = 'x'.repeat(MESSAGE_CHARS + 10);
    const cut = await readCardDetail(s, c.key, 'm-1', deps(null, { ok: true, reply: reply({ text: huge }) }));
    expect(cut.messages[0]).toMatchObject({ truncated: true, html: `<p>${'x'.repeat(MESSAGE_CHARS)}</p>\n` });
  });

  it('an earlier page reads before the cursor, and has no roost reply in it', async () => {
    const { s, c } = sourceWith();
    const calls: Calls = { conversation: [], replies: [] };
    const named = conversationOf(s.target(c.key)!);
    const p = await readEarlier(s, c.key, 7, named, deps(page(TWO_TURNS.slice(0, 2), null), { ok: true, reply: reply() }, calls));
    expect(calls.conversation).toEqual([{ path: '/t/a.jsonl', opts: { limit: 100, before: 7 } }]);
    expect(calls.replies).toEqual([]);
    expect(p).toMatchObject({ conversation: named, before: null, notes: [] });
    expect(p.messages.map((m) => m.id)).toEqual(['10', '20']);
  });
});

describe('a new transcript under the same card (/clear)', () => {
  it('the detail names its transcript by a hash, never its path; another transcript has another name', async () => {
    const { s, c } = sourceWith();
    const d = await readCardDetail(s, c.key, 'm-1', deps(page(TWO_TURNS), { ok: true, reply: reply() }));
    expect(d.conversation).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(JSON.stringify(d)).not.toContain('/t/a.jsonl');
    s.setTarget(c.key, { open: true, replyPane: 'p-abc-def-g', transcript: { path: '/t/b.jsonl', harness: 'claude' } });
    const cleared = await readCardDetail(s, c.key, 'm-1', deps(page([]), { ok: true, reply: reply() }));
    expect(cleared.conversation).not.toBe(d.conversation);
    s.setTarget(c.key, { open: true, replyPane: 'p-abc-def-g', transcript: null });
    expect((await readCardDetail(s, c.key, 'm-1', deps(null, { ok: true, reply: reply() }))).conversation).toBeNull();
  });

  it('an earlier page for the old transcript is not read: its cursor is an offset in the old one', async () => {
    const { s, c } = sourceWith();
    const old = conversationOf(s.target(c.key)!);
    s.setTarget(c.key, { open: true, replyPane: 'p-abc-def-g', transcript: { path: '/t/b.jsonl', harness: 'claude' } });
    const calls: Calls = { conversation: [], replies: [] };
    const p = await readEarlier(s, c.key, 7, old, deps(page(TWO_TURNS), { ok: true, reply: reply() }, calls));
    expect(calls.conversation).toEqual([]);
    expect(p).toEqual({ conversation: conversationOf(s.target(c.key)!), messages: [], before: null, notes: [] });
  });

  it('a new read in the same transcript keeps what was loaded and, after an earlier page, the older cursor', () => {
    const was = detail({ conversation: 'one', messages: [msg('5'), msg('10'), msg('20')], before: 3 });
    const next = detail({ conversation: 'one', messages: [msg('10'), msg('20'), msg('30')], before: 9 });
    expect(afterNewest(was, next, false).detail.before).toBe(9);
    const after = afterNewest(was, next, true);
    expect(after.hasEarlier).toBe(true);
    expect(after.detail.before).toBe(3);
    expect(after.detail.messages.map((m) => m.id)).toEqual(['5', '10', '20', '30']);
  });

  it('a new read in another transcript keeps nothing of the old one, and says so', () => {
    const was = detail({ conversation: 'one', messages: [msg('5'), msg('900'), msg('1200')], before: 3 });
    // Offsets in the new transcript start again: 900 here is another message.
    const next = detail({ conversation: 'two', messages: [msg('0'), msg('400')], before: null });
    const after = afterNewest(was, next, true);
    expect(after.hasEarlier).toBe(false);
    expect(after.detail.messages.map((m) => m.id)).toEqual(['0', '400']);
    expect(after.detail.before).toBeNull();
    expect(after.detail.notes).toEqual([NEW_CONVERSATION]);
    // From a page that had no conversation to show, there is nothing to say.
    expect(afterNewest(detail({ conversation: null }), next, false).detail.notes).toEqual([]);
  });

  it('an earlier page joins the view only when it is for the transcript shown', () => {
    const now = detail({ conversation: 'one', messages: [msg('10'), msg('20')], before: 10 });
    const earlier: EarlierPage = { conversation: 'one', messages: [msg('2'), msg('5')], before: null, notes: [] };
    expect(afterEarlier(now, 'one', earlier)?.messages.map((m) => m.id)).toEqual(['2', '5', '10', '20']);
    // The server's transcript changed before the page was read.
    expect(afterEarlier(now, 'one', { ...earlier, conversation: 'two' })).toBeNull();
    // The view moved to another transcript while the page was read.
    expect(afterEarlier({ ...now, conversation: 'two' }, 'one', earlier)).toBeNull();
  });
});

describe('withRoostReply', () => {
  it('appends to an empty conversation, whatever the time', () => {
    for (const since of [null, 0]) {
      const { messages, other } = withRoostReply([], reply({ turn: null }), renderMarkdown, since);
      expect(messages.map((m) => m.id)).toEqual(['r']);
      expect(other).toBeNull();
    }
  });

  it('marks a main reply whose background work still runs', () => {
    const [m] = withRoostReply([], reply({ final: false, background: 2 }), renderMarkdown, null).messages;
    expect(m!.roost).toEqual({ turn: 4, final: false, background: 2 });
  });

  const DONE_TWICE = [
    chat(10, 'user', 'a'),
    chat(20, 'assistant', 'Done.'),
    chat(30, 'user', 'b'),
    chat(40, 'assistant', 'Done.'),
    chat(50, 'user', 'c'),
    chat(60, 'assistant', 'Other.'),
  ];
  const marked = (ms: DetailMessage[]) => ms.filter((m) => m.roost).map((m) => m.id);

  it('a turn the page draws inside the one before it: an earlier message of the last turn, once that turn ended with other words', () => {
    // A prompt the conversation does not draw as one (no `origin`, as in
    // test/fixtures/transcripts/claude-turn-peck.jsonl): turn 1's reply and
    // turn 2's are both after the one prompt. roost kept turn 1's.
    const chats = [chat(10, 'user', 'a'), chat(20, 'assistant', 'Added the test.'), chat(30, 'assistant', 'A peck.')];
    const ended = { text: 'A peck.', at: 1_796_183_030, final: true };
    const { messages, other } = withRoostReply(chats, reply({ turn: 1, text: 'Added the test.' }), renderMarkdown, 1_796_183_035, ended);
    expect(marked(messages)).toEqual(['20']);
    expect(messages).toHaveLength(3);
    expect(other).toBeNull();
  });

  it('takes the newest earlier turn with the same words, once the newest turn ended with other words', () => {
    const ended = { text: 'Other.', at: 1_796_183_060, final: true };
    const { messages } = withRoostReply(DONE_TWICE, reply({ text: 'Done.' }), renderMarkdown, 1_796_183_070, ended);
    expect(marked(messages)).toEqual(['40']);
  });

  it('skips an earlier turn whose prompt came after roost recorded its reply', () => {
    // The badge last changed at ..025: after turn 1's prompt (..010), before
    // turn 2's (..030). So roost's "Done." is turn 1's, not turn 2's.
    const { messages } = withRoostReply(DONE_TWICE, reply({ text: 'Done.' }), renderMarkdown, 1_796_183_025);
    expect(marked(messages)).toEqual(['20']);
  });

  it('a new "Done." while the transcript has only this turn\'s earlier words goes on top, not on an old "Done." (review of #96)', () => {
    const chats = [chat(10, 'user', 'a'), chat(20, 'assistant', 'Done.'), chat(30, 'user', 'b'), chat(40, 'assistant', 'Checking now.')];
    const newer = reply({ turn: 2, text: 'Done.' });
    // The transcript's turn is not over: its summary says so.
    const running = { text: 'Checking now.', at: 1_796_183_040, final: false };
    for (const ended of [running, null]) {
      const { messages, other } = withRoostReply(chats, newer, renderMarkdown, 1_796_183_045, ended);
      expect(messages.map((m) => m.id)).toEqual(['10', '20', '30', '40', 'r2']);
      expect(marked(messages)).toEqual(['r2']);
      expect(other).toBeNull();
    }
    // A summary read after the page, which has the reply the page does not:
    // it speaks for no message on the page, so it is no evidence.
    const later = { text: 'Done.', at: 1_796_183_045, final: true };
    expect(marked(withRoostReply(chats, newer, renderMarkdown, 1_796_183_045, later).messages)).toEqual(['r2']);
  });
});

const msg = (id: string): DetailMessage => ({ id, role: 'assistant', text: null, html: '<p>x</p>', at: null });

describe('keeping the view current', () => {
  it('a new newest page keeps the earlier messages loaded before it', () => {
    const shown = [msg('5'), msg('8'), msg('10'), msg('20')];
    expect(withNewest(shown, [msg('10'), msg('20'), msg('30')]).map((m) => m.id)).toEqual(['5', '8', '10', '20', '30']);
    expect(withNewest(shown, [msg('20'), msg('30'), msg('r4')]).map((m) => m.id)).toEqual(['5', '8', '10', '20', '30', 'r4']);
    // With no transcript message in it, the newest page is all there is.
    expect(withNewest(shown, [msg('r5')]).map((m) => m.id)).toEqual(['r5']);
  });

  it('an earlier page goes first, with no message twice', () => {
    expect(withEarlier([msg('10'), msg('20')], [msg('2'), msg('5'), msg('10')]).map((m) => m.id)).toEqual(['2', '5', '10', '20']);
  });

  it('the conversation mark moves with a turn, a prompt or a reply, not with the reason or an age', () => {
    const c = card({ since: 100, turn: 2, chip: 'done', reason: 'done 31 min ago' });
    const mark = conversationMark(c);
    expect(conversationMark({ ...c, reason: 'done 32 min ago', context: { used: 5, window: 10 } })).toBe(mark);
    expect(conversationMark({ ...c, turn: 3 })).not.toBe(mark);
    expect(conversationMark({ ...c, since: 101 })).not.toBe(mark);
    expect(conversationMark({ ...c, reply: { text: 'new', at: 1, final: true } })).not.toBe(mark);
    expect(conversationMark({ ...c, chip: 'working' })).not.toBe(mark);
    expect(conversationMark(undefined)).toBe('gone');
  });

  it('a card links to its detail by its key, every kind of key', () => {
    expect(detailPath('p-abc-def-g')).toBe('/card/p-abc-def-g');
    expect(detailPath('tmp:%5')).toBe('/card/tmp%3A%255');
    expect(keyFromParam('tmp%3A%255')).toBe('tmp:%5');
    expect(keyFromParam('%E0%A4%A')).toBe('%E0%A4%A');
  });
});

const detail = (fields: Partial<CardDetail> = {}): CardDetail => ({
  key: 'p-abc-def-g',
  model: 'm-test',
  at: 1_796_183_200_000,
  card: card({ key: 'p-abc-def-g', name: 'api' }),
  status: 'open',
  conversation: 'conversation-a',
  messages: [],
  before: null,
  notes: [],
  other: null,
  warnings: [],
  ...fields,
});

/** `search`: the board's filter the card's link carried, as pages/card/[key].ts writes it. */
async function renderDetailPage(d: CardDetail, search = ''): Promise<string> {
  const data = { ...encodePageDetail(d), search };
  return collectResult(render(html`<page-card-key .serverData=${data}></page-card-key>`));
}

afterEach(() => setDetailLoader(null));

describe('the detail page, rendered on the server', () => {
  it('travels in the page with no `<`, so `<!--<script` cannot swallow the page', () => {
    const d = detail({ messages: [{ ...msg('1'), role: 'user', html: null, text: 'a <!--<script> b' }] });
    const data = encodePageDetail(d);
    expect(data.detail).not.toContain('<');
    expect(decodePageDetail(data)).toEqual(d);
    expect(decodePageDetail({ detail: '{' })).toBeNull();
    expect(decodePageDetail(null)).toBeNull();
  });

  it('draws the prompt as text and the reply from its HTML', async () => {
    const out = await renderDetailPage(
      detail({
        messages: [
          { id: '1', role: 'user', text: 'Ship <b>it</b>?', html: null, at: null },
          { id: '2', role: 'assistant', text: null, html: renderMarkdown('Shipped **it**. <script>x()</script>'), at: null, roost: { turn: 2, final: true, background: null } },
        ],
      }),
    );
    expect(out).toContain('Ship &lt;b&gt;it&lt;/b&gt;?');
    expect(out).toContain('Shipped <strong>it</strong>. &lt;script&gt;x()&lt;/script&gt;');
    expect(out).toContain('the reply roost recorded, turn 2');
    expect(out).not.toContain('<script>x()');
  });

  it('shows a stale reply and the screen apart, labelled', async () => {
    const stale = await renderDetailPage(detail({ other: { kind: 'stale', text: 'old <i>words</i>', turn: 3, state: 'working' } }));
    expect(stale).toContain('roost&#39;s last recorded reply is from an earlier turn (turn 3), not this one. The pane is working now.');
    expect(stale).toContain('old &lt;i&gt;words&lt;/i&gt;');
    const screen = await renderDetailPage(detail({ other: { kind: 'screen', text: '$ ls', turn: null, state: 'idle' } }));
    expect(screen).toContain('This is what its screen shows, not a reply.');
  });

  it('says a closed pane is closed, and an unknown key is unknown', async () => {
    expect(await renderDetailPage(detail({ status: 'closed' }))).toContain('This pane has closed.');
    const unknown = await renderDetailPage(detail({ card: null, status: 'unknown', notes: [UNKNOWN_CARD] }));
    expect(unknown).toContain(UNKNOWN_CARD);
  });

  it("goes back to the board with the filter the card's link carried (PR #90 review)", async () => {
    expect(await renderDetailPage(detail())).toContain('<a href="/">Back to the board</a>');
    const out = await renderDetailPage(detail(), '?session=web&group=session');
    expect(out).toContain('<a href="/?session=web&amp;group=session">Back to the board</a>');
  });

  it("draws the harness's badge beside the title, named for a screen reader (#89)", async () => {
    const out = await renderDetailPage(detail({ card: card({ key: 'p-abc-def-g', name: 'api', harness: 'codex' }) }));
    expect(out).toMatch(/<span class="badge" data-harness="codex" role="img" aria-label="Codex" title="Codex">(<!--[^>]*-->)*Cx/);
    // Beside the title, not in it: the title is the card's name alone.
    expect(out).toMatch(/<h1 class="sensitive">(<!--[^>]*-->)*api(<!--[^>]*-->)*<\/h1>/);
    const none = await renderDetailPage(detail({ card: null, status: 'unknown', notes: [UNKNOWN_CARD] }));
    expect(none).not.toContain('class="badge"');
  });

  it('offers the earlier messages when there are some', async () => {
    expect(await renderDetailPage(detail({ before: 12 }))).toContain('Show earlier messages');
    expect(await renderDetailPage(detail({ before: null }))).not.toContain('Show earlier messages');
  });

  it('draws the newest message first: notes above the list; roost\'s other read, then the earlier messages, below it (#88)', async () => {
    const out = await renderDetailPage(
      detail({
        messages: [
          { id: '1', role: 'user', text: 'OLDEST prompt', html: null, at: null },
          { id: '2', role: 'assistant', text: null, html: '<p>MIDDLE reply</p>', at: null },
          { id: '3', role: 'user', text: 'NEWEST prompt', html: null, at: null },
        ],
        before: 1,
        notes: ['A NOTE about the conversation.'],
        other: { kind: 'screen', text: 'SCREEN now', turn: null, state: 'idle' },
      }),
    );
    const at = (text: string) => {
      const i = out.indexOf(text);
      expect(i, text).toBeGreaterThanOrEqual(0);
      return i;
    };
    const order = ['A NOTE', 'NEWEST prompt', 'MIDDLE reply', 'OLDEST prompt', 'SCREEN now', 'Show earlier messages'].map(at);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('a loader that fails still gives a page that says why', async () => {
    setDetailLoader(async () => {
      throw new Error('boom');
    });
    const data = await loadPageDetail({} as H3Event, 'p-abc-def-g');
    expect(decodePageDetail(data)?.warnings).toEqual([{ code: 'read-failed', text: 'The conversation could not be read: boom' }]);
  });
});

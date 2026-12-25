/**
 * Reads one card's detail (issue #8): its conversation from the transcript,
 * and its newest reply from `roost read --json`, which wins over the
 * transcript's copy (card spec, section 5, "end of last reply").
 *
 * The card source says where each card's transcript and replies are
 * (`CardSource.target`); a key that comes from a page only ever selects one
 * of the board's own cards, so no path and no pane name comes from the page.
 *
 * How roost's newest read is used:
 *
 * - `source` `reply` or `record` with `stale: false` is the reply. It takes
 *   the place of the transcript's message with the same words (roost's copy
 *   is whole) when there is evidence they are the same turn's reply, and
 *   is added as the newest message only when it is newer than the
 *   transcript's last prompt (`withRoostReply` has the rules). One with no
 *   place among the messages is shown apart, as an earlier turn's reply
 *   (#84);
 * - `stale: true` is an earlier turn's reply on a pane that is busy now, and
 *   `source: "screen"` is the screen. Each is shown apart, labelled, as
 *   text, never as the reply.
 *
 * The agent's words are rendered from Markdown here, with raw HTML escaped
 * (markdown.ts). Prompts, commands and errors stay text.
 */
import { createHash } from 'node:crypto';
import type { Card, CardReply, Warning } from '../../board/card.js';
import {
  DETAIL_PAGE,
  type CardDetail,
  type DetailMessage,
  type EarlierPage,
  type OtherRead,
} from '../../board/detail.js';
import { harnessText, OUTSIDE_LINE } from '../../board/display.js';
import type { ReplyRead, ReplyResult } from '../fleet/index.js';
import type { ChatMessage, ConversationOptions, ConversationPage, TranscriptHarness } from '../transcript/index.js';
import { firstChars, MESSAGE_CHARS } from '../transcript/text.js';
import type { CardSource, CardTarget } from './source.js';

export interface DetailDeps {
  conversation: (path: string, harness: TranscriptHarness, opts: ConversationOptions) => Promise<ConversationPage>;
  /** `roost read --json` for a pane: the stable ID or a `%N`. */
  readReply: (pane: string) => Promise<ReplyResult>;
  /** Markdown to HTML, raw HTML escaped. */
  render: (text: string) => string;
  now: () => number;
}

/** Why a key opens nothing, in words. */
export const UNKNOWN_CARD =
  'This board has no card by this name. Its pane may have closed before the board started, or more than a day ago.';

const PROBLEM_TEXT = {
  missing: 'The transcript is not at the path roost has for this pane.',
  empty: 'The transcript is empty.',
  unreadable: 'The transcript could not be read.',
} as const;

/** Why there is no transcript to read, in words (card spec, section 5, "what each harness can fill"). */
function noTranscriptNote(card: Card): string {
  if (card.origin === 'outside') return `${OUTSIDE_LINE}. Phase 1 reads no conversation for a session outside roost.`;
  const h = card.harness;
  if (h === 'claude' || h === 'codex') return `roost has no transcript for this ${harnessText(h)} pane yet.`;
  if (h === 'opencode') return 'opencode keeps no transcript the board reads; roost\'s recorded reply is all there is (roost#152).';
  if (h === 'pi') return 'The board does not read pi\'s transcript in Phase 1; roost\'s recorded reply is all there is.';
  if (h === null) return 'The harness is unknown, so the board reads no transcript; roost\'s recorded reply is all there is.';
  return `${harnessText(h)} keeps no transcript the board reads; roost's recorded reply is all there is.`;
}

function fromChat(m: ChatMessage, render: DetailDeps['render']): DetailMessage {
  const out: DetailMessage = {
    id: m.id,
    role: m.role,
    text: m.role === 'assistant' ? null : m.text,
    html: m.role === 'assistant' ? render(m.text) : null,
    at: m.at,
  };
  if (m.output !== undefined) out.output = m.output;
  if (m.midTurn) out.midTurn = true;
  if (m.truncated) out.truncated = true;
  return out;
}

/** roost's reply as the view's message, cut where the transcript's would be. */
function fromRoost(r: ReplyRead, id: string, at: number | null, render: DetailDeps['render']): DetailMessage {
  const cut = r.text.length > MESSAGE_CHARS;
  const text = cut ? firstChars(r.text, MESSAGE_CHARS) : r.text;
  const out: DetailMessage = {
    id,
    role: 'assistant',
    text: null,
    html: render(text),
    at,
    roost: { turn: r.turn, final: r.final, background: r.background },
  };
  if (cut) out.truncated = true;
  return out;
}

/** A current reply (card spec, section 5): `reply` or `record`, and not stale. */
export function isCurrentReply(r: ReplyRead): boolean {
  return (r.source === 'reply' || r.source === 'record') && !r.stale;
}

/**
 * Is a transcript message the reply roost recorded? The same words, whatever
 * whitespace is between them (the transcript and the harness's hook join a
 * reply's parts each their own way), or the start of them when the
 * transcript's copy was cut. The transcript carries no roost turn number,
 * so the words are what can be matched.
 */
export function sameReply(m: ChatMessage, recorded: string): boolean {
  const words = m.text.replace(/\s+/g, '');
  const whole = recorded.replace(/\s+/g, '');
  return words === whole || (m.truncated === true && words.length > 0 && whole.startsWith(words));
}

/**
 * Is roost's reply newer than the transcript's last prompt? `since` is when
 * the pane's badge last changed (the card's `since`, epoch seconds). roost
 * records a turn's reply in the hook that ends the turn and changes the
 * badge, so the badge changed at or after the reply. A badge that last
 * changed before the prompt means the reply came before it too: an earlier
 * turn's. One that changed at or after it is taken as the reply to that
 * prompt or a later one: roost keeps a reply for every turn that ends with
 * words, a turn typed into the pane as much as one started with `roost send`
 * (test/integration/roost-typed-turn.test.ts). `null` when either time is
 * unknown.
 */
function afterLastPrompt(chats: readonly ChatMessage[], lastPrompt: number, since: number | null): boolean | null {
  if (lastPrompt < 0) return true;
  const at = chats[lastPrompt]!.at;
  if (at === null || since === null) return null;
  return since >= at;
}

/** Where roost's reply goes: among the messages, or apart. */
export interface WithRoostReply {
  messages: DetailMessage[];
  /** roost's reply, shown apart as an earlier turn's, when it has no place among the messages. */
  other: OtherRead | null;
}

/**
 * Did the transcript's last turn end, with `chats[lastAgent]` as its reply?
 * `ended` is the card's reply from the transcript summary (Claude Code,
 * Codex): `final` when the transcript says its turn is over and that text
 * ended it. Its words must be the end of the page's last message from the
 * agent, so a summary read after the page cannot speak for a message the
 * page does not have.
 */
function lastTurnEnded(chats: readonly ChatMessage[], lastPrompt: number, lastAgent: number, ended: CardReply | null): boolean {
  if (!ended?.final || lastAgent < lastPrompt || lastAgent < 0) return false;
  const words = ended.text.replace(/\s+/g, '');
  return words.length > 0 && chats[lastAgent]!.text.replace(/\s+/g, '').endsWith(words);
}

/**
 * The conversation with roost's reply in it, never shown as newer than it
 * is (#84). A transcript message gives its place to roost's copy only when
 * there is evidence the two are the same turn's reply: words alone are not
 * enough, since an agent can end two turns with the same "Done.". The first
 * rule that holds places it:
 *
 * 1. the same words as the agent's last message after the last prompt: the
 *    transcript's newest turn ends with roost's reply, so it takes that
 *    message's place;
 * 2. the transcript has no reply after its last prompt yet, and roost's
 *    reply is not older than that prompt: it goes at the end. roost can
 *    record a turn's reply before the harness has written it to its
 *    transcript;
 * 3. there is evidence roost's reply is older than the transcript's newest
 *    turn: it came before the last prompt (`since`), or that turn is over
 *    and ended with other words (`ended`). Then it takes the place of the
 *    newest earlier message from the agent with the same words, skipping
 *    one whose prompt came after roost's reply;
 * 4. newer than the last prompt: it goes at the end. Most often the
 *    transcript has this turn's earlier words ("Checking now.") but not yet
 *    the reply that ended it; or a turn the transcript has not written;
 * 5. otherwise it is shown apart, as an earlier turn's reply.
 */
export function withRoostReply(
  chats: readonly ChatMessage[],
  r: ReplyRead,
  render: DetailDeps['render'],
  since: number | null,
  ended: CardReply | null = null,
): WithRoostReply {
  const messages = chats.map((m) => fromChat(m, render));
  let lastPrompt = -1;
  let lastAgent = -1;
  chats.forEach((m, i) => {
    if (m.role === 'user') lastPrompt = i;
    if (m.role === 'assistant') lastAgent = i;
  });
  const inPlace = (i: number): WithRoostReply => {
    const was = messages[i]!;
    messages[i] = fromRoost(r, was.id, was.at, render);
    return { messages, other: null };
  };
  const atEnd = (): WithRoostReply => ({ messages: [...messages, fromRoost(r, `r${r.turn ?? ''}`, null, render)], other: null });

  if (lastAgent > lastPrompt && sameReply(chats[lastAgent]!, r.text)) return inPlace(lastAgent);
  const after = afterLastPrompt(chats, lastPrompt, since);
  if (lastAgent < lastPrompt && after !== false) return atEnd();
  if (after === false || lastTurnEnded(chats, lastPrompt, lastAgent, ended)) {
    // Each message's prompt: the last one before it on the page, -1 for none.
    let prompt = -1;
    const promptOf = chats.map((m, i) => (m.role === 'user' ? (prompt = i) : prompt));
    // Newest first. The agent's last message was rule 1's, and is not the
    // same. An earlier one in the last turn can be: the page draws a turn
    // the harness started itself (a task notification) inside the turn
    // before it.
    for (let i = lastAgent; i >= 0; i--) {
      if (chats[i]!.role !== 'assistant') continue;
      const p = promptOf[i]!;
      const promptAt = p >= 0 ? chats[p]!.at : null;
      if (since !== null && promptAt !== null && promptAt > since) continue;
      if (sameReply(chats[i]!, r.text)) return inPlace(i);
    }
  }
  if (after === true) return atEnd();
  return { messages, other: { kind: 'stale', text: firstChars(r.text, MESSAGE_CHARS), turn: r.turn, state: r.state } };
}

function otherOf(r: ReplyRead): OtherRead | null {
  if (r.source === 'screen') return { kind: 'screen', text: r.text, turn: null, state: r.state };
  if (r.stale) return { kind: 'stale', text: firstChars(r.text, MESSAGE_CHARS), turn: r.turn, state: r.state };
  return null;
}

/**
 * The name the page knows a transcript by: a hash, so its path, which the
 * card does not carry either (card spec, section 10), stays on the server.
 */
export function conversationOf(target: CardTarget): string | null {
  const t = target.transcript;
  if (!t) return null;
  return createHash('sha256').update(`${t.harness}\0${t.path}`).digest('base64url').slice(0, 22);
}

function statusOf(target: CardTarget): CardDetail['status'] {
  if (target.card.origin === 'outside') return 'outside';
  return target.open ? 'open' : 'closed';
}

/** One card's detail: the newest page of its conversation, with roost's reply. Never throws. */
export async function readCardDetail(source: CardSource, key: string, model: string, deps: DetailDeps): Promise<CardDetail> {
  const at = deps.now();
  await source.reviewDetail?.(key);
  const target = source.target(key);
  if (!target) {
    return {
      key,
      model,
      at,
      card: null,
      status: 'unknown',
      conversation: null,
      messages: [],
      before: null,
      notes: [UNKNOWN_CARD],
      other: null,
      warnings: [],
    };
  }
  const notes: string[] = [];
  const warnings: Warning[] = [];
  const [page, read] = await Promise.all([
    target.transcript
      ? deps.conversation(target.transcript.path, target.transcript.harness, { limit: DETAIL_PAGE }).catch(() => null)
      : Promise.resolve(null),
    target.replyPane ? deps.readReply(target.replyPane).catch(() => null) : Promise.resolve(null),
  ]);

  let chats: ChatMessage[] = [];
  let before: number | null = null;
  if (!target.transcript) notes.push(noTranscriptNote(target.card));
  else if (!page) notes.push(PROBLEM_TEXT.unreadable);
  else {
    if (page.problem) notes.push(PROBLEM_TEXT[page.problem]);
    chats = page.messages;
    before = page.before;
  }

  let messages: DetailMessage[] | null = null;
  let other: OtherRead | null = null;
  if (read && read.ok) {
    if (isCurrentReply(read.reply)) ({ messages, other } = withRoostReply(chats, read.reply, deps.render, target.card.since, target.card.reply));
    else other = otherOf(read.reply);
  } else if (read && !read.ok) {
    warnings.push(...read.warnings.map((w) => ({ code: w.code, text: w.text })));
  } else if (target.replyPane) {
    warnings.push({ code: 'read-failed', text: 'roost read failed.' });
  }
  messages ??= chats.map((m) => fromChat(m, deps.render));
  if (messages.length === 0 && !other && notes.length === 0) notes.push('No prompt and no reply yet.');

  return {
    key,
    model,
    at,
    card: target.card,
    status: statusOf(target),
    conversation: conversationOf(target),
    messages,
    before,
    notes,
    other,
    warnings,
  };
}

/**
 * The page of messages before `before` in the transcript the page named
 * (`conversation`). roost's reply is never in it: it is the newest. When the
 * card's transcript is another one now (`/clear`), nothing is read: the
 * cursor is an offset in the old one. Never throws.
 */
export async function readEarlier(
  source: CardSource,
  key: string,
  before: number,
  conversation: string | null,
  deps: DetailDeps,
): Promise<EarlierPage> {
  const target = source.target(key);
  if (!target) return { conversation: null, messages: [], before: null, notes: [UNKNOWN_CARD] };
  const now = conversationOf(target);
  if (now !== conversation) return { conversation: now, messages: [], before: null, notes: [] };
  if (!target.transcript) return { conversation: now, messages: [], before: null, notes: [noTranscriptNote(target.card)] };
  const page = await deps
    .conversation(target.transcript.path, target.transcript.harness, { limit: DETAIL_PAGE, before })
    .catch(() => null);
  if (!page) return { conversation: now, messages: [], before, notes: [PROBLEM_TEXT.unreadable] };
  return {
    conversation: now,
    messages: page.messages.map((m) => fromChat(m, deps.render)),
    before: page.before,
    notes: page.problem ? [PROBLEM_TEXT[page.problem]] : [],
  };
}

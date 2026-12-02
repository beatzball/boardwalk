/**
 * The card detail (issue #8): one card's whole conversation, as the server
 * sends it to the page, and the page's rules for keeping it current.
 *
 * The server builds a `CardDetail` (server/board/detail.ts); the page draws
 * it (components/bw-detail.ts). This file is imported by both, so it imports
 * nothing that runs on one side only.
 *
 * Where the words come from (card spec, section 5, "end of last reply"):
 *
 * - the conversation, oldest first, from the harness's transcript
 *   (server/transcript/conversation.ts): prompts, the agent's words, `!`
 *   commands and API errors. A page of up to 100 messages, with a cursor for
 *   the page before it. The page draws it newest first (#88);
 * - the newest reply from `roost read --json`, which wins over the
 *   transcript's copy: it is the harness's own last message, whole. Only a
 *   read with `source` `reply` or `record` and `stale: false` is a reply,
 *   and it is never placed as newer than it is (#84). A stale read and the
 *   screen are shown apart, as what they are.
 *
 * The agent's words arrive as HTML that the server rendered from Markdown
 * with raw HTML escaped (server/board/markdown.ts). Everything else arrives
 * as text and is bound as text.
 */
import type { Card, CardPrompt, CardReply, Warning } from './card.js';

export type MessageRole = 'user' | 'assistant' | 'shell' | 'error';

/** Where a message's words came from, when it is roost's recorded reply. */
export interface RoostReplyMark {
  /** The kept turn roost read it from, as `roost send` numbers turns. */
  turn: number | null;
  /** False while the turn's background work still runs (a main reply). */
  final: boolean;
  /** How many background tasks still run, when roost counted them. */
  background: number | null;
}

export interface DetailMessage {
  /**
   * Stable across reads: the byte offset of the message's first line in the
   * transcript, or `r` and the turn for a reply that only roost recorded.
   */
  id: string;
  role: MessageRole;
  /** The words as text: a prompt, a command, an error. `null` when `html` is set. */
  text: string | null;
  /** The agent's words as HTML, rendered on the server with raw HTML escaped. */
  html: string | null;
  /** A `!` command's output, as text. */
  output?: string;
  /** Epoch seconds. */
  at: number | null;
  /** A prompt the harness took while a turn was running. */
  midTurn?: boolean;
  /** The words were longer than the view carries, and were cut. */
  truncated?: boolean;
  /** Set when the words are roost's recorded reply rather than the transcript's. */
  roost?: RoostReplyMark;
}

/**
 * roost's newest read when it is not a current reply, shown apart and
 * labelled, never as the reply, below the conversation: `stale` is a reply
 * from an earlier turn, on a pane that is busy now, or one with no place
 * among the transcript's messages; `screen` is what the pane's screen shows.
 */
export interface OtherRead {
  kind: 'stale' | 'screen';
  /** As text: neither is rendered as Markdown. */
  text: string;
  turn: number | null;
  /** The pane's badge when roost read it. */
  state: string | null;
}

/**
 * - `open`: the pane is open;
 * - `closed`: the pane closed while this board server ran, or died; its
 *   transcript and its kept replies are still read;
 * - `outside`: a session outside roost;
 * - `unknown`: this board knows no card by this key.
 */
export type DetailStatus = 'open' | 'closed' | 'outside' | 'unknown';

export interface CardDetail {
  key: string;
  /** The board server's model id, as the feed's `hello` carries it. */
  model: string;
  /** When the server read it, epoch milliseconds. */
  at: number;
  /** The card as the board has it; `null` when the key is unknown. */
  card: Card | null;
  status: DetailStatus;
  /**
   * Which transcript `messages` and `before` come from, as a name the server
   * gives it (not its path); `null` when there is none. A pane keeps its card
   * when it starts a new session (`/clear`), but its transcript is new, and
   * an offset in one means nothing in the other.
   */
  conversation: string | null;
  /** Oldest first, as the transcript has them; the page draws them newest first. */
  messages: DetailMessage[];
  /** Pass to the earlier-page read for the messages before these; `null` at the start. */
  before: number | null;
  /** Why the conversation is empty or partial, in words. */
  notes: string[];
  other: OtherRead | null;
  /** A source that failed, in words. */
  warnings: Warning[];
}

/** A page of earlier messages. */
export interface EarlierPage {
  /** The transcript it was read from; another than the one asked for means the page is empty. */
  conversation: string | null;
  messages: DetailMessage[];
  before: number | null;
  notes: string[];
}

/** Said when the pane's conversation is a new one, and the old one leaves the view. */
export const NEW_CONVERSATION =
  'This pane started a new conversation (with /clear, or a new session). The one before it is no longer shown here.';

/** The path of a card's detail page. */
export function detailPath(key: string): string {
  return `/card/${encodeURIComponent(key)}`;
}

/** Messages in one page of the conversation: the plan's "last 100 messages first". */
export const DETAIL_PAGE = 100;

/**
 * What in a card means the conversation may have moved on: a turn started
 * or ended, a new prompt or reply, background work came or went. The page
 * reads the detail again when this changes. The reason line and the ages
 * are left out: they change every minute on an idle card, and say nothing
 * new about the conversation.
 */
export function conversationMark(card: Card | null | undefined): string {
  if (!card) return 'gone';
  const prompt: CardPrompt | null = card.prompt;
  const reply: CardReply | null = card.reply;
  return JSON.stringify([card.since, card.turn, card.chip, card.background, prompt, reply]);
}

/** The numeric offset of a transcript message, or null for one only roost recorded. */
function offsetOf(m: DetailMessage): number | null {
  if (!/^\d+$/.test(m.id)) return null;
  return Number(m.id);
}

/**
 * The view after a new read of the newest page: the newest page as it came,
 * after every message loaded earlier that lies before it. Transcripts only
 * grow, so an offset before the page's first message is a message the newest
 * page no longer holds.
 */
export function withNewest(shown: readonly DetailMessage[], newest: readonly DetailMessage[]): DetailMessage[] {
  const first = newest.map(offsetOf).find((o): o is number => o !== null);
  if (first === undefined) return [...newest];
  const older = shown.filter((m) => {
    const o = offsetOf(m);
    return o !== null && o < first;
  });
  return [...older, ...newest];
}

/** The view after an earlier page arrived: its messages first, none twice. */
export function withEarlier(shown: readonly DetailMessage[], earlier: readonly DetailMessage[]): DetailMessage[] {
  const have = new Set(shown.map((m) => m.id));
  return [...earlier.filter((m) => !have.has(m.id)), ...shown];
}

/**
 * The page's detail after a new read of the newest page. In the same
 * transcript, the messages loaded before stay, and so does the older cursor
 * once an earlier page was loaded (`hasEarlier`). In another transcript
 * nothing of the old one is kept: its offsets and its cursor mean nothing
 * there.
 */
export function afterNewest(
  was: CardDetail,
  next: CardDetail,
  hasEarlier: boolean,
): { detail: CardDetail; hasEarlier: boolean } {
  if (next.conversation !== was.conversation) {
    const said = was.conversation !== null && was.messages.length > 0 && next.conversation !== null;
    return { detail: said ? { ...next, notes: [NEW_CONVERSATION, ...next.notes] } : next, hasEarlier: false };
  }
  return {
    detail: { ...next, messages: withNewest(was.messages, next.messages), before: hasEarlier ? was.before : next.before },
    hasEarlier,
  };
}

/**
 * The page's detail after an earlier page arrived, or `null` when the page
 * is not for the transcript shown now (it changed while the page was read):
 * the caller drops it and reads the newest page again.
 */
export function afterEarlier(now: CardDetail, asked: string | null, page: EarlierPage): CardDetail | null {
  if (page.conversation !== asked || now.conversation !== asked) return null;
  return {
    ...now,
    messages: withEarlier(now.messages, page.messages),
    before: page.before,
    notes: [...now.notes, ...page.notes.filter((n) => !now.notes.includes(n))],
  };
}

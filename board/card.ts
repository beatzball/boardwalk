/**
 * The card object and the live feed's lines: the names the card spec owns
 * (docs/airig/specs/2026-12-01-phase1-card-contract.md, section 10).
 *
 * The server builds these and the page reads them, so this file is imported
 * by both and imports nothing that runs. Every field is always present; a
 * value the sources could not give is `null`, and the page shows the spec's
 * "shows when unknown" text for it (section 5; board/display.ts).
 */

/** Left to right, as the board draws them (spec section 7). */
export const COLUMNS = ['attention', 'pinned', 'idle', 'waiting', 'working', 'done'] as const;
export type Column = (typeof COLUMNS)[number];

/**
 * DONE's four groups, in the order the column lists them. `ended` is last: a
 * pane that closed while it worked (spec section 7, row 1) is history, not
 * work to review (owner, 2026-12-02, #64).
 */
export const GROUPS = ['landing', 'review', 'done', 'ended'] as const;
export type Group = (typeof GROUPS)[number];

export type Chip =
  | 'needs-you'
  | 'failed'
  | 'working'
  | 'background'
  | 'waiting'
  | 'done'
  | 'idle'
  | 'interrupted'
  | 'unknown'
  | 'outside';

export interface CardPane {
  roostId: string | null;
  /** tmux's `%N`. */
  id: string;
  session: string;
  window: number;
  index: number;
}

export interface CardPrompt {
  text: string;
  /** Epoch seconds. */
  at: number | null;
}

export interface CardReply {
  text: string;
  at: number | null;
  /** True when this text ended the turn. */
  final: boolean;
}

export interface CardContext {
  used: number;
  window: number | null;
}

export interface CardPullRequest {
  number: number;
  draft: boolean;
  checks: 'pass' | 'fail' | 'pending' | null;
}

export interface CardReview {
  added: number;
  removed: number;
  dirty: boolean;
  ahead: number | null;
  behind: number | null;
  pr: CardPullRequest | null;
  /** When git and gh were read, epoch seconds. */
  at: number;
}

export type Action = 'reply' | 'queue' | 'sendNow' | 'approve' | 'deny' | 'option' |
  'stop' | 'close' | 'fork' | 'rename' | 'pin' | 'unpin';

export interface DriveFields {
  session: string | null;
  pinned: boolean;
  dialog: { fingerprint: string | null; kind: string | null; openedAt: number | null;
    answerable: boolean; why: string | null } | null;
  actions: Partial<Record<Action, string | null>>;
  queue: { count: number; held: string | null };
  problem: { id: string; action: Action; state: 'failed' | 'unsure'; reason: string; at: number } | null;
}

export interface Card extends DriveFields {
  key: string;
  origin: 'roost' | 'outside';
  /** `null` for a session outside roost. */
  pane: CardPane | null;
  name: string;
  harness: string | null;
  /** The home folder written as `~`. */
  dir: string | null;
  project: string | null;
  branch: string | null;
  column: Column;
  /** Set in DONE only. */
  group: Group | null;
  chip: Chip;
  reason: string | null;
  /** Epoch seconds. */
  since: number | null;
  turn: number | null;
  prompt: CardPrompt | null;
  reply: CardReply | null;
  context: CardContext | null;
  subagents: number | null;
  /** A count, `"held"` with no count, or `null` when not held. */
  background: number | 'held' | null;
  review: CardReview | null;
  /** For this browser session. */
  unread: boolean;
  notes: string[];
  /** tmux session name, window, pane: the order within a column. */
  order: [string, number, number];
}

/**
 * A warning from the readers. The page shows `text`, so a code the page does
 * not know still reads right (spec section 10).
 */
export interface Warning {
  code: string;
  text: string;
}

/** The feed's version. A line with any other `v` counts as a drop. */
export const FEED_VERSION = 1;

/** The server sends a `beat` when this long passes with no other line. */
export const BEAT_MS = 15_000;

/** The page counts the stream as dropped when no line comes for this long. */
export const SILENCE_MS = 35_000;

interface LineBase {
  v: typeof FEED_VERSION;
  /** One higher than the last line in this stream, from 0. */
  seq: number;
  /** The server's time, epoch milliseconds. */
  at: number;
}

export interface HelloLine extends LineBase {
  t: 'hello';
  /** New each time the board server starts. */
  model: string;
  cards: Card[];
  warnings: Warning[];
}

export interface CardLine extends LineBase {
  t: 'card';
  card: Card;
}

export interface GoneLine extends LineBase {
  t: 'gone';
  key: string;
}

export interface WarnLine extends LineBase {
  t: 'warn';
  warnings: Warning[];
}

export interface BeatLine extends LineBase {
  t: 'beat';
}

export type FeedLine = HelloLine | CardLine | GoneLine | WarnLine | BeatLine;

/** The board as one page load gets it: what the server rendered from. */
export interface PageBoard {
  model: string;
  /** When the server took it, epoch milliseconds. */
  at: number;
  cards: Card[];
  warnings: Warning[];
}

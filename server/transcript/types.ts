/**
 * What a card and the conversation view take from a harness's transcript.
 *
 * The card spec (docs/airig/specs/2026-12-01-phase1-card-contract.md,
 * sections 5 and 10) owns the names a card carries; the shapes of `prompt`,
 * `reply` and `context` here are the feed's shapes, so the card builder can
 * pass them through. Every rule that fills a field is measured on the
 * harness version in use and recorded in docs/findings.md, "Transcripts".
 *
 * `null` always means unknown: the transcript was read and did not say, or
 * could not be read. It never means "no" or "idle". `problem` says why a
 * whole summary is unknown.
 */

/** The harnesses whose transcripts this module reads. opencode 2 keeps none. */
export type TranscriptHarness = 'claude' | 'codex';

/**
 * Why nothing could be read. `missing`: no file at the path. `empty`: a file
 * of zero bytes. `unreadable`: not a regular file, or a read failed.
 */
export type TranscriptProblem = 'missing' | 'empty' | 'unreadable';

/**
 * What the newest record that can decide it says about the turn.
 * `running`: the agent owes a reply or a tool owes a result.
 * `over`: the agent's reply ended the turn.
 * `interrupted`: the harness wrote its own record that a person stopped it.
 * `error`: the turn ended on an API error written in place of a reply.
 */
export type TurnState = 'running' | 'over' | 'interrupted' | 'error';

/** The feed's `prompt`. `at` is epoch seconds, as the card's `since` is. */
export interface Prompt {
  text: string;
  at: number | null;
}

/** The feed's `reply`. `final` is true when this text ended the turn. */
export interface Reply {
  text: string;
  at: number | null;
  final: boolean;
}

/** The feed's `context`. `window` is null when no size is known. */
export interface Context {
  used: number;
  window: number | null;
}

/** One question of a question tool the agent is waiting on. */
export interface Question {
  text: string;
  header: string | null;
  multiSelect: boolean;
  options: string[];
}

/** A tool call the last message is waiting on: no result is recorded yet. */
export interface PendingTool {
  id: string;
  name: string;
  /** The questions and their options, for a question tool; else null. */
  questions: Question[] | null;
}

/** An API error that the harness wrote in place of a reply. */
export interface ApiError {
  /** The error's kind, for example `server_error` or `authentication_failed`. */
  kind: string;
  /** A finer reason when the harness gives one, for example `connection_failed`. */
  detail: string | null;
  /** The first line of the harness's own message about it. */
  text: string | null;
  at: number | null;
}

export interface TranscriptSummary {
  harness: TranscriptHarness;
  problem: TranscriptProblem | null;
  /** The harness version that wrote the newest record. */
  version: string | null;
  sessionId: string | null;
  /** The chat's own title: Claude Code's `/rename`, Codex's thread name. */
  title: string | null;
  /** The directory the agent works in now, from the newest record that has one. */
  dir: string | null;
  /** The git branch the newest record names (Claude Code only). */
  branch: string | null;
  /** The model of the newest reply. */
  model: string | null;
  /** The last prompt a person, or `roost send`, gave. First 200 characters. */
  prompt: Prompt | null;
  /** The end of the last reply. Last 400 characters. */
  reply: Reply | null;
  /** The reply's last line, when the turn is over and it ends on a question. */
  question: string | null;
  turn: TurnState | null;
  /** When the record that decided `turn` was written, epoch seconds. */
  turnAt: number | null;
  /** The tool calls the turn waits on. Empty when it waits on none; null when `turn` is unknown. */
  pending: PendingTool[] | null;
  context: Context | null;
  /** Prompts still queued in the terminal, oldest first. null where the harness records no queue. */
  queued: string[] | null;
  /** Set when `turn` is `error`. */
  apiError: ApiError | null;
  /**
   * How the session was started, where the transcript says (Codex
   * `session_meta.source`: `cli`, `exec`, or `subagent`). The card's roost#315
   * note keys on `exec`.
   */
  source: string | null;
}

/** One message of the conversation view. */
export interface ChatMessage {
  /** The byte offset of the message's first line. Stable: transcripts only grow. */
  id: string;
  /**
   * `user`: a prompt. `assistant`: the agent's words. `shell`: a `!` command
   * the person ran, with its output. `error`: an API error written in place
   * of a reply.
   */
  role: 'user' | 'assistant' | 'shell' | 'error';
  text: string;
  /** A `shell` message's output. */
  output?: string;
  at: number | null;
  /** A prompt the harness took while a turn was running. */
  midTurn?: boolean;
  /** The text was longer than the view carries, and was cut. */
  truncated?: boolean;
}

export interface ConversationPage {
  /** Oldest first. */
  messages: ChatMessage[];
  /**
   * Pass this as `before` to load the messages before these; null when the
   * page reaches the start of the transcript.
   */
  before: number | null;
  problem: TranscriptProblem | null;
}

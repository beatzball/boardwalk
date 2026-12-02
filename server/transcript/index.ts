/**
 * Transcript summaries for the board's cards, and pages of the conversation
 * view. Pure functions over files: no roost, no tmux, no network.
 *
 * Only Claude Code and Codex keep a transcript the board reads. opencode 2
 * keeps none (roost#156, roost#152), so there is no reader for it here; its
 * card shows roost's recorded reply instead (card spec, section 5).
 */
import { summariseClaude } from './claude.js';
import { summariseCodex, type CodexOptions } from './codex.js';
import type { TranscriptHarness, TranscriptSummary } from './types.js';

export { summariseClaude } from './claude.js';
export { summariseCodex, codexThreadName } from './codex.js';
export { readConversation, type ConversationOptions } from './conversation.js';
export { claudeSubagents, type SubagentRecords } from './subagents.js';
export { contextWindow } from './models.js';
export { endsOnQuestion, PECK_CLOSING_LINE, questionLine } from './text.js';
export type * from './types.js';

/** True for a harness, as roost's `status --json` names it, whose transcript this module reads. */
export function readsTranscript(harness: string | null | undefined): harness is TranscriptHarness {
  return harness === 'claude' || harness === 'codex';
}

/** The summary of a Claude Code or Codex transcript. Never throws. */
export function summariseTranscript(
  path: string,
  harness: TranscriptHarness,
  opts: CodexOptions = {},
): Promise<TranscriptSummary> {
  return harness === 'codex' ? summariseCodex(path, opts) : summariseClaude(path);
}

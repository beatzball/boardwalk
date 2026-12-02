/**
 * The context window of each Claude model, for the card's context bar.
 *
 * Claude Code's transcript records how many tokens a reply used but not the
 * window they count against, so the card spec (section 5) has the window
 * come from a table by model. Codex records its window, so it needs none.
 *
 * Source: the model table in the Claude API reference that Claude Code
 * 2.1.334 ships (cached 2026-11-03). Checked against the transcripts here:
 * claude-opus-5-5, claude-opus-5, claude-fable-5-1, claude-sonnet-5-5 and
 * claude-fable-5-2 all have replies that used more than 200,000 tokens, so a
 * 200K window would be wrong for them. docs/findings.md, "Context".
 */

const MILLION = 1_000_000;

const WINDOWS: Readonly<Record<string, number>> = {
  'claude-fable-5-2': MILLION,
  'claude-fable-5-1': MILLION,
  'claude-fable-5': MILLION,
  'claude-mythos-5-2': MILLION,
  'claude-mythos-5-1': MILLION,
  'claude-opus-5-5': MILLION,
  'claude-opus-5': MILLION,
  'claude-opus-4-8': MILLION,
  'claude-opus-4-7': MILLION,
  'claude-opus-4-6': MILLION,
  'claude-sonnet-5-5': MILLION,
  'claude-sonnet-5': MILLION,
  'claude-sonnet-4-6': MILLION,
  'claude-haiku-5-5': MILLION,
  'claude-haiku-4-5': 200_000,
};

/**
 * The window for a model id, or null for a model the table does not know
 * (the card then shows the token count with no bar). Claude Code names the
 * one-million-token variant of a model with a `[1m]` suffix on the model it
 * asked for, so that suffix decides by itself. A date suffix
 * (`-20250929`) names a snapshot of the same model.
 */
export function contextWindow(model: string | null | undefined): number | null {
  if (!model) return null;
  if (model.endsWith('[1m]')) return MILLION;
  return WINDOWS[model] ?? WINDOWS[model.replace(/-\d{8}$/, '')] ?? null;
}

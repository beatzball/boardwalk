/**
 * Claude Code's subagents, from the records it keeps beside a transcript.
 *
 * A session `<dir>/<session>.jsonl` keeps each subagent it started as
 * `<dir>/<session>/subagents/agent-<id>.jsonl`, with a sidecar
 * `agent-<id>.meta.json` that gains `"finished": true` when the subagent
 * ends. Measured on the records Claude Code 2.1.272 to 2.1.310 wrote on this
 * machine (none newer exist here), and the layout checked in the 2.1.334
 * binary: docs/findings.md, "Subagents".
 *
 * The card's subagent count is roost's (`status.subagents`, card spec
 * section 5). This is for the card detail, and is not a running count: a
 * subagent whose session was killed never gains `finished`.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface SubagentRecords {
  /** Subagent transcripts beside the session. */
  total: number;
  /** Those whose sidecar says they finished. */
  finished: number;
}

/** null when the session has no subagent records, or they cannot be read. Never throws. */
export async function claudeSubagents(transcriptPath: string): Promise<SubagentRecords | null> {
  if (!transcriptPath.endsWith('.jsonl')) return null;
  const dir = join(transcriptPath.slice(0, -'.jsonl'.length), 'subagents');
  let names: string[];
  try {
    // Claude Code may nest a subagent's records one folder down.
    names = (await readdir(dir, { recursive: true })).map(String);
  } catch {
    return null;
  }
  const transcripts = names.filter((n) => /(^|[\\/])agent-[^\\/]+\.jsonl$/.test(n));
  if (transcripts.length === 0) return null;
  let finished = 0;
  await Promise.all(
    transcripts.map(async (n) => {
      try {
        const meta: unknown = JSON.parse(await readFile(join(dir, n.replace(/\.jsonl$/, '.meta.json')), 'utf8'));
        if (meta !== null && typeof meta === 'object' && (meta as Record<string, unknown>).finished === true) finished++;
      } catch {
        // No sidecar, or not JSON: not known to have finished.
      }
    }),
  );
  return { total: transcripts.length, finished };
}

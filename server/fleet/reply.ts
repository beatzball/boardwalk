/**
 * `roost read --json`: the reply roost recorded for a pane (spec section 5,
 * "end of last reply"). The card reads it only for a harness whose
 * transcript the board does not read, once per finished turn; the card
 * detail reads it always (section 9). The card uses only a read with
 * `source: "reply"` and `stale: false`; that choice is the card builder's,
 * so this returns every field.
 */
import { describeFailure, runChild, TIMEOUTS, type Timeouts } from './run.js';
import { int, isObject, str } from './status.js';
import type { RoostTarget } from './target.js';
import type { ReplyRead, ReplyResult } from './types.js';

/**
 * A target this module passes to roost: a `%N`, or a stable pane ID. Nothing
 * else, so no value from a page can reach roost as a flag or a window name.
 */
const TARGET = /^(%\d+|p-[a-z0-9]{3}-[a-z0-9]{3}-[a-z0-9])$/;

export interface ReplyOptions {
  /** The turn whose reply to read, as `roost send` numbers turns. */
  turn?: number | null;
}

/** Read a pane's recorded reply. Never throws. */
export async function readReply(target: RoostTarget, pane: string, opts: ReplyOptions = {}, timeouts: Timeouts = TIMEOUTS): Promise<ReplyResult> {
  if (!TARGET.test(pane)) {
    return { ok: false, warnings: [{ code: 'read-failed', text: `roost read was not run: ${JSON.stringify(pane.slice(0, 40))} is not a pane` }] };
  }
  const args = ['read', '--json'];
  if (opts.turn !== undefined && opts.turn !== null) {
    if (!Number.isSafeInteger(opts.turn) || opts.turn < 1) {
      return { ok: false, warnings: [{ code: 'read-failed', text: `roost read was not run: turn ${opts.turn} is not a turn number` }] };
    }
    args.push('--turn', String(opts.turn));
  }
  args.push(pane);
  const what = `roost read for ${pane}`;
  const r = await runChild(target.roost, args, { env: target.env, timeoutMs: timeouts.read });
  if (r.outcome !== 'ok') return { ok: false, warnings: [{ code: 'read-failed', text: describeFailure(what, r, timeouts.read) }] };
  const reply = parseReply(r.stdout);
  if (!reply) return { ok: false, warnings: [{ code: 'read-failed', text: `${what} gave a document this board cannot read` }] };
  return { ok: true, reply };
}

/** Parse a `read --json` document: schema 1 and a `text`, or `null`. */
export function parseReply(text: string): ReplyRead | null {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(doc) || doc.schema !== 1 || typeof doc.text !== 'string') return null;
  return {
    pane: str(doc.pane),
    source: str(doc.source),
    state: str(doc.state),
    // A field that is missing reads the way that is safe for a card: a
    // reply roost did not mark fresh is treated as stale, and one it did not
    // mark unfinished as final, which is what roost says for every reply
    // that is not a Claude Code main reply.
    stale: doc.stale !== false,
    errorReason: str(doc.error_reason),
    turn: int(doc.turn),
    text: doc.text,
    lossy: doc.lossy === true,
    sentBy: str(doc.sent_by),
    final: doc.final !== false,
    background: int(doc.background),
  };
}

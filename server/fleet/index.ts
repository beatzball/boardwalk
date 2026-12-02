/**
 * The fleet reader (issue #4): what is in the fleet right now, from roost.
 *
 * Nothing else in the app talks to roost or tmux. Every call goes through
 * here: `"$ROOST_HOME/bin/roost"` by that path, and tmux only as
 * `tmux "$ROOST_SOCKET_FLAG" "$ROOST_SOCKET"`, to read pane options. This
 * module only reads: it never sends a key, sets a badge or writes an option.
 *
 * `readFleet()` is the one call the board needs for a read. The card
 * builder (#7) joins its panes with the transcript summaries (#5) into the
 * card objects of spec section 10; this module builds no card and no column.
 * `readEventLog`, `followEvents` and `readReply` are the other sources the
 * model of spec section 9 reads.
 *
 * The functions below use one reader over the board's own environment.
 * `createFleetReader` makes another, for a test or another server.
 */
import { createFleetReader, type FleetReader } from './reader.js';
import type { FollowOptions, Follow } from './events.js';
import type { ReplyOptions } from './reply.js';
import type { EventLog, FleetSnapshot, ReplyResult } from './types.js';

export { createFleetReader, OUTSIDE_EVERY_MS, type FleetReader, type FleetReaderOptions } from './reader.js';
export { isCardPane, isKnownState, isShell, layoutOrder } from './status.js';
export { backgroundOf } from './options.js';
export { roostTarget, type RoostTarget } from './target.js';
export { OUTPUT_CAP, TIMEOUTS, type Timeouts } from './run.js';
export type { Follow, FollowOptions } from './events.js';
export type { ReplyOptions } from './reply.js';
export type * from './types.js';

let shared: FleetReader | null = null;

/** The reader over the board's own environment, made on first use. */
export function fleetReader(): FleetReader {
  shared ??= createFleetReader();
  return shared;
}

/** What is in the fleet now. Never throws: a failure is a warning on the result. */
export function readFleet(): Promise<FleetSnapshot> {
  return fleetReader().read();
}

/** `roost events`, read once; after `since` when it is given. */
export function readEventLog(since?: string | null): Promise<EventLog> {
  return fleetReader().readEventLog(since);
}

/** `roost events --follow`, until it ends or is stopped. */
export function followEvents(opts: FollowOptions): Follow {
  return fleetReader().followEvents(opts);
}

/** `roost read --json` for one pane (`%N` or stable ID). */
export function readReply(pane: string, opts?: ReplyOptions): Promise<ReplyResult> {
  return fleetReader().readReply(pane, opts);
}

/**
 * What the fleet reader gives the rest of the board: the panes that become
 * cards, the sessions outside roost, roost's event lines and recorded
 * replies, and the warnings. Which spec section each field serves, in
 * docs/airig/specs/2026-12-01-phase1-card-contract.md:
 *
 * - section 2 decides which panes are in `FleetSnapshot.panes`
 *   (`isCardPane`), and what `OutsideSession` lists;
 * - section 3 names every source and its limits: `FleetPane` is one pane of
 *   `roost status --json` plus its pane options (`PaneOptions`),
 *   `ReplyRead` is `roost read --json`, `RoostEvent` is one line of
 *   `roost events`;
 * - section 4 keys a card on `roostId`, else `tmp:<id>`, else
 *   `s:<sessionId>`: the fields are here, the key is the card builder's;
 * - section 5's card table reads `name`, `windowName`, `harness`,
 *   `command`, `worktree`, `cwd`, `branch`, `since`, `subagents`,
 *   `background`, `dialog` and the two options `blockedOn` and
 *   `errorReason`; `transcript` is for the transcript summary (#5), never
 *   for a card (section 10: a card carries no transcript path);
 * - section 7's truth table reads `state`, `shell`, `agentAlive`, `agentsAlive`,
 *   `dialog.answered` and `background`; the order within a column is `session`, `window`, `index`,
 *   then `OutsideSession.startedAt`;
 * - section 9's model reads `startedAt` (an event newer than the status read
 *   wins), `ok` (a failed read keeps the last good value), and the event
 *   reader's `EventsEnd` (what to do when `--follow` ends);
 * - section 10 gives the warning shape `{code, text}` and its codes.
 *
 * `null` means the source did not say: an older roost without the field, a
 * pane no hook has stamped, or a read that failed. It never means "no".
 */

/** The states the board knows (spec section 7). Any other value is unknown, not an error. */
export type KnownState = 'working' | 'blocked' | 'asking' | 'done' | 'idle' | 'error';

/**
 * A warning on a result (spec section 10). The page shows `text` for a code
 * it does not know, so a code can be added without a new feed version.
 *
 * - `roost-unset`: the board was not told which roost server to read
 *   (`ROOST_HOME`, `ROOST_SOCKET`, `ROOST_SOCKET_FLAG`), so it read nothing.
 *   Added here: the fix is how the board is started, not starting roost.
 * - `roost-down`: roost answered that no server is running.
 * - `events-off`: roost's event log is off.
 * - `claude-missing`: no `claude` on the PATH, so no outside sessions.
 * - `read-failed`: a source timed out, failed, or gave a document this board
 *   cannot read; `text` names it.
 */
export type WarningCode = 'roost-unset' | 'roost-down' | 'events-off' | 'claude-missing' | 'read-failed';

export interface FleetWarning {
  code: WarningCode;
  text: string;
}

/** `dialog.answered` in `status --json`: set only by `roost answer`. */
export interface DialogAnswer {
  /** Epoch seconds. */
  at: number | null;
  /** `approve`, `deny` or `option`. */
  action: string | null;
  option: number | null;
  /** `pane:%N`, `terminal` or `program`. */
  by: string | null;
}

/** `dialog` in `status --json`: the dialog a blocked pane shows. */
export interface Dialog {
  fingerprint: string | null;
  harness: string | null;
  /** `permission`, `question`, `elicitation` or `other`; a new value is kept as it is. */
  kind: string | null;
  options: number | null;
  answered: DialogAnswer | null;
}

/**
 * The pane options `status --json` does not carry (spec section 3), read in
 * one `list-panes` call. Empty options read as `null`.
 */
export interface PaneOptions {
  /** `@roost-blocked-on`: what the open dialog asks, or `trust dialog: <folder>`. */
  blockedOn: string | null;
  /** `@roost-error-reason`: why the pane is in error. */
  errorReason: string | null;
  /** `@roost-background` as it is stored, `"<stamp> N"` or `"<stamp> ?"`. `FleetPane.background` is what it means. */
  backgroundRecord: string | null;
  /** `#{pane_pid}`, the pane's own process: not an option, but read in the same call. Row 2's process check starts here. */
  pid: number | null;
}

/** One pane of `roost status --json` that is a card (spec section 2), with its options. */
export interface FleetPane {
  /** The stable pane ID (`p-k7q-2x9-z`): the card's key. `null` for a moment after a pane opens. */
  roostId: string | null;
  /** The tmux pane number, `%N`. Event lines name a pane by this. */
  id: string;
  /** The tmux session's name. Not the agent's session: that is `sessionId`. */
  session: string;
  /** The window's `@N`. */
  windowId: string | null;
  window: number;
  index: number;
  windowName: string | null;
  /** The name given with `roost spawn`, `split` or `view -n`. */
  name: string | null;
  /** What tmux says the pane runs: `claude`, `node`, `zsh`, or Claude Code's version (`2.1.334`). */
  command: string;
  /** True when `command` is a shell (spec section 2; truth table row 2). */
  shell: boolean;
  /** roost's badge as it reported it. A value outside `KnownState` is kept, for row 18's reason. */
  state: string | null;
  /** Epoch seconds when `state` was set. */
  since: number | null;
  /** The agent's own session id (identity field). */
  sessionId: string | null;
  /** Where the agent's session started (identity field). */
  cwd: string | null;
  /** `claude`, `codex`, `opencode`, `copilot`, `pi`, or what an adapter named itself (identity field). */
  harness: string | null;
  /** The transcript's path (identity field), for the transcript summary only. */
  transcript: string | null;
  subagents: number | null;
  /**
   * Background work holding a working pane (spec section 5): a count, `'held'`
   * when roost holds the pane with no count, `null` when it is not held.
   * Read from `@roost-background` by roost's own rule, so it agrees with
   * roost's badge; `status --json`'s `background` gives only the count.
   */
  background: number | 'held' | null;
  worktree: string | null;
  branch: string | null;
  dialog: Dialog | null;
  /** The `%N` before a restore. */
  was: string | null;
  /** Whether the report behind the badge was checked against the pane's process tree. */
  verified: boolean | null;
  /** Whether roost's recorded agent process is alive. Null without process evidence. */
  agentAlive: boolean | null;
  /**
   * The harnesses with a process alive in the pane's process tree, the pane's
   * own process or any below it, from a `ps` read when needed (truth table
   * row 2 and the roost#315 note): `claude` (Claude Code's version-named
   * binary included), `codex`, `opencode`, `copilot`, `pi`. `[]` when none is.
   * `null` when the check was skipped, `ps` failed, tmux gave no pane pid,
   * or the pane's process ended between the two reads.
   */
  agentsAlive: string[] | null;
  /** The pane options; `null` when they could not be read for this pane. */
  options: PaneOptions | null;
}

/**
 * A Claude Code session that no roost pane holds (spec section 2), from
 * `claude agents --json`. Shown greyed: the board cannot reach it.
 */
export interface OutsideSession {
  sessionId: string;
  /** `interactive` or `background`. */
  kind: string | null;
  cwd: string | null;
  name: string | null;
  /** `busy` or `idle` for an interactive session (spec section 7: busy is WORKING). */
  status: string | null;
  /** What a background session reports instead of `status`, for example `blocked`. */
  state: string | null;
  /** Epoch seconds. Claude Code 2.1.334 gives milliseconds; they are converted. */
  startedAt: number | null;
  pid: number | null;
}

/** What one read of the fleet found. */
export interface FleetSnapshot {
  /** Epoch milliseconds when the `status --json` read started. An event line after it is newer (spec section 9). */
  startedAt: number;
  /** Epoch milliseconds when this snapshot was complete. */
  at: number;
  /**
   * Whether `panes` is this read's answer. `true`: roost answered, and
   * `panes` is the fleet now (empty when no server runs). `false`: the read
   * failed, and `panes` is the last good list, from `panesAt`, unchanged; a
   * warning says why. The model keeps its cards rather than dropping them.
   */
  ok: boolean;
  /** roost said a server is running. `false` when it said none is, or could not be asked. */
  running: boolean;
  /** Epoch milliseconds of the read `panes` came from; `null` before any good read. */
  panesAt: number | null;
  /** The panes that are cards, in roost's layout order: session name, window, pane. */
  panes: FleetPane[];
  /** Every `%N` in the last good read, cards or not, to its stable ID: the event join (spec section 4). */
  ids: Record<string, string | null>;
  /** Claude Code sessions outside roost, oldest first. The last good list when a read fails. */
  outside: OutsideSession[];
  /** Epoch milliseconds of the read `outside` came from; `null` before any good read. */
  outsideAt: number | null;
  warnings: FleetWarning[];
}

/** One line of `roost events` (roost's driving-a-fleet.md, "Every state change as it happens"). */
export interface RoostEvent {
  /** Epoch seconds. */
  ts: number;
  /** The tmux server's boot key. A new one means every `%N` may name another pane (spec section 9). */
  server: string;
  pane: string;
  window: string | null;
  sessionId: string | null;
  /** `state`, `blocked_on` or `closed`; a new value is kept as it is. */
  event: string;
  from: string | null;
  to: string | null;
  turn: number | null;
  /** The dialog text, error reason, asking rule (question, peck or ask), or how the pane closed. */
  reason: string;
  /** Exit code or signal name from a closed line, when roost could read it. */
  exitStatus: number | null;
  exitSignal: string | null;
  cursor: string;
}

/**
 * Why an events read ended (spec section 9, "When `--follow` ends").
 *
 * - `server-stopped`: exit 0 from `--follow`: the server it followed stopped.
 * - `no-server`: exit 2: no roost server on the socket.
 * - `cursor-lost`: exit 3: the cursor left the log. Read the fleet again and
 *   start without `--since`.
 * - `bad-cursor`: exit 1, roost did not take the cursor. Same remedy.
 * - `log-off`: exit 1, the event log is off. Read `status --json` every 2 s.
 * - `failed`: anything else: it could not start, timed out, printed past the
 *   output cap, or exited some other way.
 * - `stopped`: the caller stopped it.
 */
export type EventsEnd = 'server-stopped' | 'no-server' | 'cursor-lost' | 'bad-cursor' | 'log-off' | 'failed' | 'stopped';

/** `roost events` read once, without `--follow`. */
export type EventLog =
  | {
      ok: true;
      /** The lines for a pane. A `fanout-*` line with no pane is left out, and not counted in `skipped`. */
      lines: RoostEvent[];
      /** The last valid line's cursor, whether or not it is in `lines`; `null` when there was none. */
      cursor: string | null;
      /** Lines this board cannot read. */
      skipped: number;
      warnings: FleetWarning[];
    }
  | { ok: false; end: EventsEnd; warnings: FleetWarning[] };

/** `roost read --json` (spec section 5, end of last reply). */
export interface ReplyRead {
  /** The `%N` roost resolved the target to. */
  pane: string | null;
  /** `reply` (a recorded reply) or `screen` (the screen, which is never a reply). */
  source: string | null;
  state: string | null;
  /** The reply is from an earlier turn. */
  stale: boolean;
  errorReason: string | null;
  turn: number | null;
  text: string;
  lossy: boolean;
  sentBy: string | null;
  /** `false` for a Claude Code main reply whose background work still runs. */
  final: boolean;
  background: number | null;
}

export type ReplyResult = { ok: true; reply: ReplyRead } | { ok: false; warnings: FleetWarning[] };

/**
 * One read of the fleet: `roost status --json`, the pane options, the
 * process table, and the sessions outside roost, joined into a
 * `FleetSnapshot`.
 *
 * A reader keeps three things between reads, and only these, because the
 * card spec asks for them (sections 3 and 9):
 *
 * - **the last good value of each source.** A call that fails or times out
 *   leaves the last good value in place, with a warning, so a slow
 *   `status --json` never empties the board. `FleetSnapshot.ok` says
 *   whether `panes` is this read's or the last good one;
 * - **the read in flight.** Two reads never run at once: a second caller
 *   gets the read already running;
 * - **when `claude agents` last ran.** It costs about 0.6 s and is read every
 *   30 s, not at every status read.
 *
 * Nothing here throws. Every failure is a warning on the snapshot.
 */
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { readEventLog as readEventLogOf, followEvents as followEventsOf, type Follow, type FollowOptions, type PaneLessFanout } from './events.js';
import { backgroundOf, optionsFormat, parseOptions } from './options.js';
import { findOnPath, outsideOf, parseAgents } from './outside.js';
import { harnessesUnder, parsePs, PS_ARGS, type ProcessTable } from './processes.js';
import { readReply as readReplyOf, type ReplyOptions } from './reply.js';
import { describeFailure, runChild, TIMEOUTS, type Timeouts } from './run.js';
import { isCardPane, layoutOrder, parseStatus, type StatusPane } from './status.js';
import { roostTarget, type RoostTarget } from './target.js';
import type { EventLog, FleetPane, FleetSnapshot, FleetWarning, OutsideSession, PaneOptions, ReplyResult } from './types.js';

/** How often `claude agents --json` is read (spec section 9). */
export const OUTSIDE_EVERY_MS = 30_000;

export interface FleetReaderOptions {
  /** Where roost and `claude` are found. Default: the board's own environment. */
  env?: NodeJS.ProcessEnv;
  /** The clock, in epoch milliseconds. */
  now?: () => number;
  /** How old the outside list may be before `claude agents` runs again. Default 30 s. */
  outsideEveryMs?: number;
  /** The timeouts of spec section 3, for a test that cannot wait 10 s. */
  timeouts?: Partial<Timeouts>;
  /**
   * Whether to read the process table for row 2 (processes.ts). Default
   * true. Off, `ps` never runs and every pane's `agentsAlive` is `null`, so
   * row 2 falls back to the shell alone: the planted control of the row 2
   * test (issue #93).
   */
  processCheck?: boolean;
}

export interface FleetReader {
  /** What is in the fleet now. Never throws. */
  read(): Promise<FleetSnapshot>;
  /** The event log, once (spec section 9, step 1). */
  readEventLog(since?: string | null, onFanout?: (event: PaneLessFanout) => void): Promise<EventLog>;
  /** The event log, followed (spec section 9, step 2). */
  followEvents(opts: FollowOptions): Follow;
  /** A pane's recorded reply (spec section 5). */
  readReply(pane: string, opts?: ReplyOptions): Promise<ReplyResult>;
}

interface StatusGood {
  at: number;
  running: boolean;
  supportsAsking: boolean | null;
  panes: FleetPane[];
  ids: Record<string, string | null>;
  sessionIds: string[];
}

export function createFleetReader(config: FleetReaderOptions = {}): FleetReader {
  const env = config.env ?? process.env;
  const now = config.now ?? Date.now;
  const outsideEvery = config.outsideEveryMs ?? OUTSIDE_EVERY_MS;
  const timeouts: Timeouts = { ...TIMEOUTS, ...config.timeouts };
  const processCheck = config.processCheck ?? true;

  let lastStatus: StatusGood | null = null;
  /** The last good options, by stable ID and `%N` together, so a `%N` reused after a restart takes nothing from another pane. */
  let lastOptions = new Map<string, PaneOptions>();
  let sessions: OutsideSession[] = [];
  let sessionsAt: number | null = null;
  let outsideWarnings: FleetWarning[] = [];
  let outsideRun: Promise<void> | null = null;
  let inFlight: Promise<FleetSnapshot> | null = null;

  async function readOnce(): Promise<FleetSnapshot> {
    const startedAt = now();
    const found = roostTarget(env);
    if (!found.ok) {
      // Nothing to read, so nothing is listed: not even outside sessions,
      // which would all look outside roost when roost cannot be asked.
      lastStatus = { at: startedAt, running: false, supportsAsking: null, panes: [], ids: {}, sessionIds: [] };
      return snapshot(startedAt, true, [found.warning], []);
    }
    const target = found.target;
    const fmt = optionsFormat();
    // `claude agents` runs beside the status read, not after it, so its
    // 0.6 s every 30 s does not lengthen the read the board waits on.
    const outsideDone = refreshOutside();
    // `ps` runs beside the status read too, once per read and never per
    // pane: about 0.1 s for 1,600 processes, inside the status read's 0.7 to
    // 1.2 s (docs/findings.md, "Row 2 on the live fleet").
    // The badge schema is unchanged. Read the same VERSION file as
    // `roost --version` so a native `done` can override the question test.
    const [status, options, ps, version] = await Promise.all([
      runChild(target.roost, ['status', '--json'], { env: target.env, timeoutMs: timeouts.status }),
      runChild('tmux', [target.flag, target.socket, 'list-panes', '-a', '-F', fmt.format], { env: target.env, timeoutMs: timeouts.options }),
      processCheck ? runChild('ps', PS_ARGS, { env: target.env, timeoutMs: timeouts.ps }) : null,
      readFile(join(dirname(target.roost), '..', 'VERSION'), 'utf8').catch(() => null),
    ]);
    const warnings: FleetWarning[] = [];
    let table: ProcessTable | null = null;
    if (ps && ps.outcome === 'ok') table = parsePs(ps.stdout);
    else if (ps) {
      warnings.push({
        code: 'read-failed',
        text: `${describeFailure('ps', ps, timeouts.ps)}, so a shell in a working pane is read as its agent having left`,
      });
    }

    let ok = false;
    if (status.outcome !== 'ok') {
      warnings.push({ code: 'read-failed', text: describeFailure('roost status --json', status, timeouts.status) });
    } else {
      const doc = parseStatus(status.stdout);
      if (!doc.ok) {
        warnings.push({ code: 'read-failed', text: doc.why });
      } else if (!doc.running) {
        ok = true;
        lastStatus = { at: startedAt, running: false, supportsAsking: null, panes: [], ids: {}, sessionIds: [] };
        lastOptions = new Map();
        warnings.push({ code: 'roost-down', text: 'roost is not running' });
      } else {
        ok = true;
        if (doc.skipped) {
          warnings.push({ code: 'read-failed', text: `roost status --json listed ${doc.skipped} pane(s) with no pane number; they were left out` });
        }
        const byId = joinOptions(options.outcome === 'ok' ? parseOptions(options.stdout, fmt) : null, doc.panes);
        if (options.outcome !== 'ok') {
          warnings.push({ code: 'read-failed', text: describeFailure('the pane options (tmux list-panes)', options, timeouts.options) });
        }
        lastStatus = {
          at: startedAt,
          running: true,
          supportsAsking: version === null ? lastStatus?.supportsAsking ?? null : versionSupportsAsking(version),
          panes: doc.panes.map((p) => toFleetPane(p, byId(p), table)).filter(isCardPane).sort(layoutOrder),
          ids: Object.fromEntries(doc.panes.map((p) => [p.id, p.roostId])),
          sessionIds: doc.panes.map((p) => p.sessionId).filter((s): s is string => s !== null),
        };
      }
    }

    // Outside sessions only while roost can be read: with roost down every
    // Claude Code session would look outside it, and the board shows no
    // cards then (spec section 9, step 3).
    let outside: OutsideSession[] = [];
    await outsideDone;
    if (lastStatus?.running) {
      warnings.push(...outsideWarnings);
      outside = outsideOf(sessions, lastStatus.sessionIds);
    }
    return snapshot(startedAt, ok, warnings, outside);
  }

  /**
   * Join each pane with its options. A failed options read gives each pane
   * its last good options, if it is the same pane; a pane missing from a
   * good read gets `null`.
   */
  function joinOptions(read: Map<string, PaneOptions> | null, panes: StatusPane[]): (p: StatusPane) => PaneOptions | null {
    const key = (p: StatusPane) => `${p.roostId ?? ''} ${p.id}`;
    if (read === null) {
      const kept = lastOptions;
      return (p) => kept.get(key(p)) ?? null;
    }
    const next = new Map<string, PaneOptions>();
    for (const p of panes) {
      const o = read.get(p.id);
      if (o) next.set(key(p), o);
    }
    lastOptions = next;
    return (p) => next.get(key(p)) ?? null;
  }

  function snapshot(startedAt: number, ok: boolean, warnings: FleetWarning[], outside: OutsideSession[]): FleetSnapshot {
    return {
      startedAt,
      at: now(),
      ok,
      running: lastStatus?.running ?? false,
      supportsAsking: lastStatus?.supportsAsking ?? null,
      panesAt: lastStatus?.at ?? null,
      panes: lastStatus?.panes ?? [],
      ids: lastStatus?.ids ?? {},
      outside,
      outsideAt: lastStatus?.running ? sessionsAt : null,
      warnings,
    };
  }

  /** Run `claude agents --json` when the last run is older than the interval. */
  function refreshOutside(): Promise<void> {
    if (sessionsAt !== null && now() - sessionsAt < outsideEvery) return Promise.resolve();
    outsideRun ??= runOutside().finally(() => {
      outsideRun = null;
    });
    return outsideRun;
  }

  async function runOutside(): Promise<void> {
    const at = now();
    const claude = findOnPath('claude', env.PATH);
    if (!claude) {
      sessions = [];
      sessionsAt = at;
      outsideWarnings = [{ code: 'claude-missing', text: 'claude is not on the PATH, so Claude Code sessions outside roost are not listed' }];
      return;
    }
    const r = await runChild(claude, ['agents', '--json'], { env, timeoutMs: timeouts.claudeAgents });
    if (r.outcome === 'exit' && /unknown (command|option)/i.test(r.stderr)) {
      // A Claude Code with no `agents --json` lists nothing outside roost,
      // and that is not a fault to warn about.
      sessions = [];
      sessionsAt = at;
      outsideWarnings = [];
      return;
    }
    if (r.outcome !== 'ok') {
      // The last good list stays; it is read again at the next interval.
      sessionsAt = at;
      outsideWarnings = [{ code: 'read-failed', text: describeFailure('claude agents --json', r, timeouts.claudeAgents) }];
      return;
    }
    const doc = parseAgents(r.stdout);
    sessionsAt = at;
    if (!doc.ok) {
      outsideWarnings = [{ code: 'read-failed', text: doc.why }];
      return;
    }
    sessions = doc.sessions;
    outsideWarnings = doc.skipped
      ? [{ code: 'read-failed', text: `claude agents --json listed ${doc.skipped} session(s) with no session id; they were left out` }]
      : [];
  }

  function withTarget<T>(use: (t: RoostTarget) => T, unset: (w: FleetWarning) => T): T {
    const found = roostTarget(env);
    return found.ok ? use(found.target) : unset(found.warning);
  }

  return {
    read() {
      inFlight ??= readOnce().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
    readEventLog(since, onFanout) {
      return withTarget(
        (t) => readEventLogOf(t, since, timeouts, onFanout),
        (w) => Promise.resolve({ ok: false as const, end: 'failed' as const, warnings: [w] }),
      );
    },
    followEvents(opts) {
      return withTarget(
        (t) => followEventsOf(t, opts),
        (w) => {
          queueMicrotask(() => opts.onEnd('failed', [w]));
          return { stop: () => undefined };
        },
      );
    },
    readReply(pane, opts) {
      return withTarget(
        (t) => readReplyOf(t, pane, opts, timeouts),
        (w) => Promise.resolve({ ok: false as const, warnings: [w] }),
      );
    },
  };
}

function versionSupportsAsking(version: string): boolean | null {
  const match = /^(\d+)\.(\d+)\.\d+(?:[-+][\w.+-]+)?$/.exec(version.trim());
  if (match === null) return null;
  return Number(match[1]) > 0 || Number(match[2]) >= 19;
}

function toFleetPane(p: StatusPane, options: PaneOptions | null, table: ProcessTable | null): FleetPane {
  const { statusBackground, ...rest } = p;
  // A pid kept from the last good options read is still this pane's: the
  // options join keys on the stable ID and `%N` together.
  const pid = options?.pid ?? null;
  return {
    ...rest,
    // roost's count wins when it gives one; the option adds the hold with
    // no count (`?`), which `status --json` gives as null.
    background: statusBackground ?? backgroundOf(p.state, p.since, options?.backgroundRecord ?? null),
    agentsAlive: table && pid !== null ? harnessesUnder(table, pid) : null,
    options,
  };
}

/**
 * `roost events`: the log read once, and followed.
 *
 * The model (spec section 9) reads the whole log once when it starts, then
 * follows it from the last cursor. This module runs both and turns each
 * line into a `RoostEvent`; what a line does to a card is the model's.
 *
 * Every line carries `"schema": 1`. A line that is not JSON, has another
 * schema, or lacks the fields a line always has is skipped and counted, never
 * thrown: one bad line must not stop the feed. A value the board does not
 * know (a new `event`, a new state) is kept as it is.
 */
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { describeFailure, firstLine, OUTPUT_CAP, runChild, TIMEOUTS, type Timeouts } from './run.js';
import { int, isObject, str } from './status.js';
import type { RoostTarget } from './target.js';
import type { EventLog, EventsEnd, FleetWarning, RoostEvent } from './types.js';

/** Parse one line. `null` for a line that is not an event this board can read. */
export function parseEvent(line: string): RoostEvent | null {
  let doc: unknown;
  try {
    doc = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isObject(doc) || doc.schema !== 1) return null;
  const ts = int(doc.ts);
  const server = str(doc.server);
  const pane = str(doc.pane);
  const event = str(doc.event);
  const cursor = str(doc.cursor);
  if (ts === null || !server || !pane || !event || !cursor) return null;
  return {
    ts,
    server,
    pane,
    window: str(doc.window),
    sessionId: str(doc.session_id),
    event,
    from: str(doc.from),
    to: str(doc.to),
    turn: int(doc.turn),
    reason: str(doc.reason) ?? '',
    cursor,
  };
}

/** The arguments for an events call. A cursor is passed as one argument, after its flag. */
function eventsArgs(since: string | null | undefined, follow: boolean): string[] {
  const args = ['events'];
  if (since) args.push('--since', since);
  if (follow) args.push('--follow');
  return args;
}

/**
 * What an exit status means (roost's driving-a-fleet.md, "`--follow` ends").
 * Exit 1 covers both a log that is off and a cursor roost did not take; only
 * roost's message tells them apart, so its words are matched here.
 */
export function endOf(code: number | null, stderr: string): EventsEnd {
  // Only `--follow` ends with 0 as an end: the one-shot read's 0 is its answer.
  if (code === 0) return 'server-stopped';
  if (code === 2) return 'no-server';
  if (code === 3) return 'cursor-lost';
  if (code === 1) {
    if (/event log is off/.test(stderr)) return 'log-off';
    if (/not a cursor/.test(stderr)) return 'bad-cursor';
  }
  return 'failed';
}

/** The warnings an end gives (spec sections 9 and 10). */
export function endWarnings(end: EventsEnd, detail: string): FleetWarning[] {
  switch (end) {
    case 'no-server':
    case 'server-stopped':
      return [{ code: 'roost-down', text: 'roost is not running' }];
    case 'log-off':
      return [{ code: 'events-off', text: "roost's event log is off; the board updates every 2 s" }];
    case 'failed':
      return [{ code: 'read-failed', text: detail }];
    default:
      return [];
  }
}

/** Read the whole log once, or what came after `since` (spec section 9, step 1). */
export async function readEventLog(target: RoostTarget, since?: string | null, timeouts: Timeouts = TIMEOUTS): Promise<EventLog> {
  const r = await runChild(target.roost, eventsArgs(since, false), { env: target.env, timeoutMs: timeouts.events });
  if (r.outcome !== 'ok') {
    const end = r.outcome === 'exit' ? endOf(r.code, r.stderr) : 'failed';
    return { ok: false, end, warnings: endWarnings(end, describeFailure('roost events', r, timeouts.events)) };
  }
  const lines: RoostEvent[] = [];
  let skipped = 0;
  for (const line of r.stdout.split('\n')) {
    if (!line.trim()) continue;
    const e = parseEvent(line);
    if (e) lines.push(e);
    else skipped += 1;
  }
  const warnings: FleetWarning[] = skipped
    ? [{ code: 'read-failed', text: `roost events gave ${skipped} line(s) this board cannot read; they were skipped` }]
    : [];
  return { ok: true, lines, cursor: lines.length ? lines[lines.length - 1]!.cursor : null, skipped, warnings };
}

export interface FollowOptions {
  /** Start after this cursor; omit when the log was empty. */
  since?: string | null;
  /** One line, as it arrives. */
  onLine: (e: RoostEvent) => void;
  /** A line that could not be read; the follow goes on. */
  onSkip?: (line: string) => void;
  /** Called once, when the follow ends for any reason. */
  onEnd: (end: EventsEnd, warnings: FleetWarning[]) => void;
}

export interface Follow {
  /** End the follow. `onEnd` gets `stopped`. Safe to call twice. */
  stop(): void;
}

/**
 * `roost events --follow`, for the life of the model (spec section 9, step 2).
 *
 * It has no timeout: it is meant to run for hours, and costs nothing between
 * lines. It has the output cap per line instead: a line longer than the cap
 * ends the follow as `failed`. It stays in the board's own process group, so
 * a Ctrl-C to the board ends it too.
 */
export function followEvents(target: RoostTarget, opts: FollowOptions): Follow {
  let ended = false;
  let stopping = false;
  const end = (why: EventsEnd, warnings: FleetWarning[]) => {
    if (ended) return;
    ended = true;
    opts.onEnd(why, warnings);
  };

  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(target.roost, eventsArgs(opts.since, true), { env: target.env, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    queueMicrotask(() => end('failed', [{ code: 'read-failed', text: `roost events --follow could not be started: ${String((err as Error).message ?? err)}` }]));
    return { stop: () => undefined };
  }

  const decoder = new StringDecoder('utf8');
  let partial = '';
  let stderr = '';
  let overCap = false;

  child.stdout!.on('data', (chunk: Buffer) => {
    if (overCap || stopping) return;
    partial += decoder.write(chunk);
    let nl: number;
    while ((nl = partial.indexOf('\n')) >= 0) {
      const line = partial.slice(0, nl);
      partial = partial.slice(nl + 1);
      if (!line.trim()) continue;
      const e = parseEvent(line);
      if (e) opts.onLine(e);
      else opts.onSkip?.(line);
    }
    if (partial.length > OUTPUT_CAP) {
      overCap = true;
      child.kill('SIGTERM');
    }
  });
  child.stderr!.on('data', (chunk: Buffer) => {
    if (stderr.length < 64 * 1024) stderr += chunk.toString('utf8');
  });
  child.on('error', (err) => {
    end('failed', [{ code: 'read-failed', text: `roost events --follow could not be started: ${err.message}` }]);
  });
  child.on('close', (code) => {
    if (stopping) return end('stopped', []);
    if (overCap) {
      return end('failed', [{ code: 'read-failed', text: `roost events --follow printed a line longer than ${OUTPUT_CAP / (1024 * 1024)} MiB and was stopped` }]);
    }
    const why = endOf(code, stderr);
    const detail = `roost events --follow exited ${code ?? 'on a signal'}${firstLine(stderr) ? `: ${firstLine(stderr)}` : ''}`;
    end(why, endWarnings(why, detail));
  });

  return {
    stop() {
      if (ended || stopping) return;
      stopping = true;
      child.kill('SIGTERM');
      // roost is a shell script; if it does not go on SIGTERM, make sure.
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }, 2_000).unref();
    },
  };
}

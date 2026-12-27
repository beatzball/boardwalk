/**
 * Run one child process for the fleet reader, with a timeout and an output cap.
 *
 * Every call the board makes to roost, tmux, claude or ps goes through here, so
 * the limits the card spec sets (section 3) live in one place: a call that
 * runs past its timeout, or prints past the cap, is killed and counts as
 * failed. Nothing here throws: the caller reads `outcome`.
 *
 * Reads use no shell. Writes use a fixed launch barrier. Arguments go to the program as they are, so a pane
 * name or a cursor can never become a command.
 */
import { spawn } from 'node:child_process';

/** The card spec's cap on one call's output (section 3). */
export const OUTPUT_CAP = 16 * 1024 * 1024;
/** stderr is for a warning's text only; more than this is never shown. */
const STDERR_CAP = 64 * 1024;

/** The card spec's timeouts (section 3), in milliseconds. */
export const TIMEOUTS: Timeouts = {
  status: 10_000,
  events: 10_000,
  read: 5_000,
  options: 5_000,
  claudeAgents: 10_000,
  ps: 5_000,
};

export interface Timeouts {
  /** `roost status --json`. */
  status: number;
  /** `roost events` without `--follow`. */
  events: number;
  /** `roost read --json`. */
  read: number;
  /** The pane options, one `tmux list-panes`. */
  options: number;
  /** `claude agents --json`. */
  claudeAgents: number;
  /** `ps`, for row 2's process check (processes.ts). */
  ps: number;
}

/**
 * - `ok`: exit 0.
 * - `exit`: another exit status, in `code`.
 * - `timeout`: killed at the timeout.
 * - `capped`: killed for printing past the cap.
 * - `not-found`: the program is not there, or cannot be run.
 * - `error`: it could not be started for another reason.
 */
export type Outcome = 'ok' | 'exit' | 'timeout' | 'capped' | 'not-found' | 'error';

export interface ChildResult {
  outcome: Outcome;
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface ChildOptions {
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  capBytes?: number;
  /** Only a write waits for its durable process record. */
  beforeRelease?: (pid: number) => void;
}

/**
 * Run `file` with `args`. The child gets its own process group, and a
 * timeout or the cap kills the whole group: `roost` is a shell script that
 * runs tmux, and killing only the script would leave a hung tmux client
 * behind.
 */
export function runChild(file: string, args: string[], opts: ChildOptions): Promise<ChildResult> {
  const cap = opts.capBytes ?? OUTPUT_CAP;
  return new Promise((resolve) => {
    let child;
    try {
      // EOF before the complete line means the board died. Nothing supplied
      // by a browser is parsed as shell code.
      const barrier = [
        'IFS= read -r go && [ "$go" = go ] || exit 125',
        '[ -f "$1" ] && [ -x "$1" ] || { echo unavailable; exit 127; }',
        'exec "$@"',
      ].join('\n');
      child = opts.beforeRelease
        ? spawn('/bin/sh', ['-c', barrier, 'board', file, ...args], {
            env: opts.env, stdio: ['pipe', 'pipe', 'pipe'], detached: true,
          })
        : spawn(file, args, { env: opts.env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    } catch (err) {
      resolve({ outcome: startFailure(err), code: null, stdout: '', stderr: opts.beforeRelease ? '' : String((err as Error).message ?? err) });
      return;
    }
    const out: Buffer[] = [];
    const errs: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    let killed: Outcome | null = null;
    let settled = false;

    let escalation: NodeJS.Timeout | undefined;
    let expiredGroup: number | undefined;
    const kill = (why: Outcome) => {
      if (killed) return;
      killed = why;
      if (opts.beforeRelease && child.pid) {
        const pid = child.pid;
        killGroup(pid, 'SIGTERM');
        expiredGroup = pid;
        escalation = setTimeout(() => {
          // The leader can exit on TERM while a helper ignores it and keeps
          // a pipe open. Its group is still ours, the positive PID may not be.
          try { process.kill(-pid,'SIGKILL'); } catch { /* Already gone. */ }
        }, 5000);
      } else killGroup(child.pid);
    };
    const timer = setTimeout(() => kill('timeout'), opts.timeoutMs);

    child.stdout!.on('data', (chunk: Buffer) => {
      if (killed) return;
      outBytes += chunk.length;
      if (outBytes > cap) {
        kill('capped');
        return;
      }
      out.push(chunk);
    });
    child.stderr!.on('data', (chunk: Buffer) => {
      if (errBytes >= STDERR_CAP) return;
      errs.push(chunk.subarray(0, STDERR_CAP - errBytes));
      errBytes += chunk.length;
    });

    const finish = (r: ChildResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (expiredGroup) {
        try { process.kill(-expiredGroup,0); }
        catch { clearTimeout(escalation); }
      }
      resolve(r);
    };
    if (opts.beforeRelease && child.pid) {
      child.stdin!.on('error', () => kill('error'));
      try {
        opts.beforeRelease(child.pid);
        child.stdin!.end('go\n');
      } catch {
        child.stdin!.destroy();
        kill('error');
      }
    }
    child.on('error', (err) => {
      clearTimeout(timer);
      finish({ outcome: startFailure(err), code: null, stdout: '', stderr: opts.beforeRelease ? '' : String(err.message) });
    });
    // `close`, not `exit`: it waits for stdout to end, so nothing printed
    // just before the exit is lost.
    child.on('close', (code) => {
      const stdout = Buffer.concat(out).toString('utf8');
      const stderr = Buffer.concat(errs).toString('utf8');
      if (killed) finish({ outcome: killed, code, stdout: '', stderr });
      // An arbitrary exit 127 from inside roost can follow delivery. Only
      // the barrier's refusal is evidence that exec was never attempted.
      else if (opts.beforeRelease && code === 127 && stdout === 'unavailable\n') {
        finish({ outcome: 'not-found', code, stdout: '', stderr: '' });
      } else finish({ outcome: code === 0 ? 'ok' : 'exit', code, stdout, stderr });
    });
  });
}

/** SIGKILL the child's whole process group; it may already be gone. */
export function killGroup(pid: number | undefined, sig: NodeJS.Signals = 'SIGKILL'): void {
  if (!pid) return;
  try {
    process.kill(-pid, sig);
  } catch {
    try {
      process.kill(pid, sig);
    } catch {
      // Already gone.
    }
  }
}

function startFailure(err: unknown): Outcome {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'EACCES' || code === 'ENOTDIR' ? 'not-found' : 'error';
}

/** A short line for a warning: what was run, and how it ended. */
export function describeFailure(what: string, r: ChildResult, timeoutMs: number): string {
  const detail = firstLine(r.stderr);
  switch (r.outcome) {
    case 'timeout':
      return `${what} did not answer within ${timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)} s` : `${timeoutMs} ms`}`;
    case 'capped':
      return `${what} printed more than ${OUTPUT_CAP / (1024 * 1024)} MiB and was stopped`;
    case 'not-found':
      return `${what} could not be run: not found`;
    case 'error':
      return `${what} could not be started${detail ? `: ${detail}` : ''}`;
    default:
      return `${what} exited ${r.code}${detail ? `: ${detail}` : ''}`;
  }
}

/** The first non-blank line of a program's message, at most 300 characters. */
export function firstLine(text: string): string {
  const line = text.split('\n').find((l) => l.trim()) ?? '';
  return line.trim().slice(0, 300);
}

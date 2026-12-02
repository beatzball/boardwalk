/**
 * Wait for a condition, never for a length of time.
 *
 * AGENTS.md section 9: every step a test takes waits on the exact change that
 * step causes, never on a pause that a slow runner outlasts. So there is no
 * `sleep` here. `waitFor` asks the question again until it is answered or the
 * limit runs out, and the limit is a ceiling for a broken run, not a guess at
 * how long a healthy one takes. Set it generously: the dev machine runs about
 * seventy agents at once (docs/findings.md measured load averages of 220 to
 * 450), and a CI runner is small.
 */

export interface WaitOptions {
  /** What is being waited for, in words. It is the whole error message. */
  what: string;
  /** The ceiling. Default 20 s. */
  limitMs?: number;
  /** How often to ask. Default 50 ms. */
  everyMs?: number;
}

/**
 * Call `probe` until it returns something other than `undefined`, `null` or
 * `false`, and return that. On timeout, throw with `what` and the last value
 * or error the probe gave, so a failure says what was seen, not only that
 * nothing came.
 */
export async function waitFor<T>(
  probe: () => T | undefined | null | false | Promise<T | undefined | null | false>,
  { what, limitMs = 20_000, everyMs = 50 }: WaitOptions,
): Promise<T> {
  const deadline = Date.now() + limitMs;
  let last: unknown = 'nothing yet';
  for (;;) {
    try {
      const got = await probe();
      if (got !== undefined && got !== null && got !== false) return got;
      last = got;
    } catch (err) {
      last = err instanceof Error ? err.message : err;
    }
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${limitMs} ms waiting for ${what}. Last seen: ${describe(last)}`);
    }
    await new Promise((r) => setTimeout(r, everyMs));
  }
}

function describe(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** True while a process with this pid exists (zombies included). */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means it exists and belongs to someone else: still alive.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

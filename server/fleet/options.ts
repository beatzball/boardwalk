/**
 * The pane options `status --json` does not carry (spec section 3):
 * `@roost-blocked-on`, `@roost-error-reason` and `@roost-background`, for
 * every pane in one `tmux "$ROOST_SOCKET_FLAG" "$ROOST_SOCKET" list-panes -a`
 * call, and in the same call `#{pane_pid}`, the pane's own process, where
 * row 2's process check starts (processes.ts). A read: this module never
 * sets an option or sends a key.
 *
 * `@roost-blocked-on` holds what a dialog asks, which can be a command an
 * agent wrote, so it can hold any character, a tab or a newline included.
 * A fixed delimiter could then be forged by an agent to shift the fields of
 * a line. So each call marks its records with tokens drawn at random for
 * that call alone, which no option can contain by design, and a record that
 * does not split into exactly its fields is dropped rather than guessed at.
 */
import { randomBytes } from 'node:crypto';
import type { PaneOptions } from './types.js';

export interface OptionsFormat {
  format: string;
  open: string;
  sep: string;
  close: string;
}

/** A `list-panes -F` format with fresh tokens. */
export function optionsFormat(): OptionsFormat {
  const t = randomBytes(8).toString('hex');
  const open = `<bw-${t}-a>`;
  const sep = `<bw-${t}-b>`;
  const close = `<bw-${t}-z>`;
  const fields = ['#{pane_id}', '#{@roost-blocked-on}', '#{@roost-error-reason}', '#{@roost-background}', '#{pane_pid}'];
  return { format: `${open}${fields.join(sep)}${close}`, open, sep, close };
}

/** The options of each pane by `%N`. A record that does not parse is left out. */
export function parseOptions(stdout: string, f: OptionsFormat): Map<string, PaneOptions> {
  const out = new Map<string, PaneOptions>();
  let at = 0;
  for (;;) {
    const start = stdout.indexOf(f.open, at);
    if (start < 0) break;
    const end = stdout.indexOf(f.close, start + f.open.length);
    if (end < 0) break;
    at = end + f.close.length;
    const parts = stdout.slice(start + f.open.length, end).split(f.sep);
    if (parts.length !== 5) continue;
    const [id, blockedOn, errorReason, background, pid] = parts as [string, string, string, string, string];
    if (!/^%\d+$/.test(id)) continue;
    out.set(id, {
      blockedOn: blockedOn === '' ? null : blockedOn,
      errorReason: errorReason === '' ? null : errorReason,
      backgroundRecord: background === '' ? null : background,
      // tmux can print it empty once the pane's process has gone.
      pid: /^[1-9][0-9]*$/.test(pid) && Number.isSafeInteger(Number(pid)) ? Number(pid) : null,
    });
  }
  return out;
}

/**
 * Whether background work holds the pane, and how much (spec section 5,
 * "background work"), by roost's own held test (its roost_hold, in
 * scripts/lib/roost-jsonout.sh, which every badge and `status --json` use):
 * the pane is `working`, and the record is `"<since> N"` with the pane's own
 * `since` as its stamp and N a whole number above zero with no leading zero,
 * or `"<since> ?"` when the hook could not count. Anything else is not a
 * hold: a damaged record, or one left from an earlier turn.
 */
export function backgroundOf(state: string | null, since: number | null, record: string | null): number | 'held' | null {
  if (state !== 'working' || since === null || record === null) return null;
  const prefix = `${since} `;
  if (!record.startsWith(prefix)) return null;
  const count = record.slice(prefix.length);
  if (count === '?') return 'held';
  if (!/^[1-9][0-9]*$/.test(count)) return null;
  const n = Number(count);
  return Number.isSafeInteger(n) ? n : null;
}

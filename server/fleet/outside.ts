/**
 * Claude Code sessions that no roost pane holds (spec section 2), from
 * `claude agents --json`.
 *
 * `--json` alone, not `--json --all`. Claude Code 2.1.334's help says `--all`
 * "also include[s] completed background sessions": sessions that have
 * ended, which are not in the fleet now. The card spec (sections 2, 3 and 9)
 * reads `claude agents --json`; issue #4 named `--all` before the spec was
 * agreed, and the spec wins.
 *
 * Field names as measured on Claude Code 2.1.333 and 2.1.334
 * (docs/findings.md): `sessionId`, `cwd`, `kind` (`interactive` or
 * `background`), `startedAt` in epoch milliseconds, and mostly `pid`, `name`
 * and `status` (`idle` or `busy`); a background session gives `state`
 * instead of `status`.
 */
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { int, isObject, str } from './status.js';
import type { OutsideSession } from './types.js';

export type AgentsDoc = { ok: true; sessions: OutsideSession[]; skipped: number } | { ok: false; why: string };

/** Parse `claude agents --json`. Never throws. */
export function parseAgents(text: string): AgentsDoc {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { ok: false, why: 'claude agents --json printed something that is not JSON' };
  }
  if (!Array.isArray(doc)) return { ok: false, why: 'claude agents --json printed something that is not a list' };
  const sessions: OutsideSession[] = [];
  let skipped = 0;
  for (const raw of doc) {
    const sessionId = isObject(raw) ? str(raw.sessionId) : null;
    if (!isObject(raw) || !sessionId) {
      skipped += 1;
      continue;
    }
    sessions.push({
      sessionId,
      kind: str(raw.kind),
      cwd: str(raw.cwd),
      name: str(raw.name),
      status: str(raw.status),
      state: str(raw.state),
      startedAt: epochSeconds(raw.startedAt),
      pid: int(raw.pid),
    });
  }
  return { ok: true, sessions, skipped };
}

/**
 * The sessions whose id is no roost pane's `session_id`, oldest first (spec
 * section 7: outside sessions come last, by `startedAt`). Every pane counts,
 * cards or not, so a session roost still names on a pane is never listed as
 * outside it.
 */
export function outsideOf(sessions: OutsideSession[], paneSessionIds: Iterable<string | null>): OutsideSession[] {
  const inRoost = new Set<string>();
  for (const id of paneSessionIds) if (id) inRoost.add(id);
  const seen = new Set<string>();
  return sessions
    .filter((s) => {
      if (inRoost.has(s.sessionId) || seen.has(s.sessionId)) return false;
      seen.add(s.sessionId);
      return true;
    })
    .sort((a, b) => (a.startedAt ?? Infinity) - (b.startedAt ?? Infinity));
}

/**
 * Claude Code gives `startedAt` in milliseconds. A value too large to be
 * seconds (past the year 5000) is taken as milliseconds, so a later version
 * that gives seconds still reads right.
 */
function epochSeconds(v: unknown): number | null {
  const n = int(v);
  if (n === null || n <= 0) return null;
  return n > 1e11 ? Math.floor(n / 1000) : n;
}

/**
 * The `claude` the board runs: the first executable file of that name on
 * the PATH, found here rather than by a shell. `null` when there is none.
 */
export function findOnPath(name: string, pathVar: string | undefined): string | null {
  for (const dir of (pathVar ?? '').split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue;
    const file = join(dir, name);
    try {
      if (!statSync(file).isFile()) continue;
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      // Not here.
    }
  }
  return null;
}

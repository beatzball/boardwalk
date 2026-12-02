/**
 * Which roost, and which tmux server, the board reads.
 *
 * roost hands an extension that declares `needs: ["fleet"]` three variables
 * (roost's writing-an-extension.md): `ROOST_HOME`, the checkout, so roost is
 * `$ROOST_HOME/bin/roost` and never a bare `roost`; `ROOST_SOCKET`, the
 * server's socket; and `ROOST_SOCKET_FLAG`, `-L` for a socket name or `-S`
 * for a path. The card spec (section 3) reads all three with no fallback.
 *
 * **The rule for a run from a checkout**, where roost passes nothing: the
 * same. The board reads only what these three name. When one is missing, or
 * the flag does not fit the socket, it runs nothing and says so in a
 * `roost-unset` warning. It never guesses `-L roost` or a `roost` on the
 * PATH: a guess at the socket can reach the user's own tmux, and `-L` given a
 * path quietly addresses another server with no error at all (roost's
 * writing-an-extension.md tells how roost had that outage once). To read
 * your fleet from a checkout, set the three the way roost would:
 *
 *     ROOST_HOME=/path/to/roost ROOST_SOCKET=roost ROOST_SOCKET_FLAG=-L npm run dev
 */
import { isAbsolute } from 'node:path';
import type { FleetWarning } from './types.js';

export interface RoostTarget {
  /** `$ROOST_HOME/bin/roost`. */
  roost: string;
  socket: string;
  flag: '-L' | '-S';
  /** The environment every child gets. */
  env: NodeJS.ProcessEnv;
}

export type TargetResult = { ok: true; target: RoostTarget } | { ok: false; warning: FleetWarning };

const HOW = 'roost sets ROOST_HOME, ROOST_SOCKET and ROOST_SOCKET_FLAG when it starts the board; from a checkout, set all three';

/** Find roost from the environment. Never guesses (see the file comment). */
export function roostTarget(env: NodeJS.ProcessEnv): TargetResult {
  const home = env.ROOST_HOME;
  const socket = env.ROOST_SOCKET;
  const flag = env.ROOST_SOCKET_FLAG;
  const missing = (['ROOST_HOME', 'ROOST_SOCKET', 'ROOST_SOCKET_FLAG'] as const).filter((k) => !env[k]);
  if (missing.length > 0) {
    return unset(`The board does not know which roost server to read: ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not set. ${HOW}.`);
  }
  if (!isAbsolute(home!)) return unset(`ROOST_HOME must be an absolute path. ${HOW}.`);
  if (flag !== '-L' && flag !== '-S') return unset(`ROOST_SOCKET_FLAG must be -L or -S. ${HOW}.`);
  // roost itself takes a socket with a `/` as a path (-S) and any other as a
  // name (-L) (bin/roost, where it sets _SOCKET_FLAG). A flag that disagrees
  // would send the board's tmux call to one server and its roost calls to
  // another, so it is refused rather than half-followed.
  const wants = socket!.includes('/') ? '-S' : '-L';
  if (flag !== wants) {
    return unset(`ROOST_SOCKET_FLAG is ${flag}, but ROOST_SOCKET is a socket ${wants === '-S' ? 'path' : 'name'}, which takes ${wants}. ${HOW}.`);
  }
  return { ok: true, target: { roost: `${home!.replace(/\/+$/, '')}/bin/roost`, socket: socket!, flag, env } };
}

function unset(text: string): TargetResult {
  return { ok: false, warning: { code: 'roost-unset', text } };
}

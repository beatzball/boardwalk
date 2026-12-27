import { execFileSync } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import { statSync } from 'node:fs';
import { roostTarget } from '../fleet/target.js';
import { hashSecret, type Store } from './store.js';

/** Decide once, before printing a link. Only ask the configured server. */
export function mayWrite(env: NodeJS.ProcessEnv, dev = false): boolean {
  if (dev && env.BOARDWALK_DEV_WRITES !== '1') return false;
  const result = roostTarget(env);
  if (!result.ok) return false;
  if (env.TMUX === undefined && env.TMUX_PANE === undefined) return true;
  const current = env.TMUX?.match(/^(.+),(\d+),\d+$/);
  if (!current || !/^%\d+$/.test(env.TMUX_PANE ?? '')) return false;
  const { flag, socket } = result.target;
  try {
    // Compare actual sockets: -L names, -S paths and symlinks can name the
    // same server. A stale TMUX or unreachable target proves nothing.
    const address = execFileSync('tmux', [flag, socket, 'display-message', '-p', '#{socket_path}'], {
      env, encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'],
    }).trimEnd();
    const here = statSync(current[1]!);
    const there = statSync(address);
    return here.isSocket() && there.isSocket() && (here.dev !== there.dev || here.ino !== there.ino);
  } catch {
    return false;
  }
}

/** The caller supplies the session the cookie gate admitted, never a body ID. */
export function canWrite(store: Store, writes: boolean, session: string | undefined, key: unknown): boolean {
  if (!writes || !session || typeof key !== 'string' || !/^[\w-]{43}$/.test(key)) return false;
  try {
    const expected = store.writeHash(session);
    return !!expected && timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(hashSecret(key), 'hex'));
  } catch {
    return false;
  }
}

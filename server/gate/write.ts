import { execFileSync, spawnSync } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import { statSync } from 'node:fs';
import { roostTarget } from '../fleet/target.js';
import { hashSecret, type Store } from './store.js';

// Removing TMUX and TMUX_PANE leaves the controlling terminal intact, even
// when the launcher redirects its output. Conversely, redirecting output can
// put the printed link there while the controlling terminal is elsewhere.
function outsidePanes(env: NodeJS.ProcessEnv, flag: '-L' | '-S', socket: string): boolean {
  const panes = spawnSync('tmux', [flag, socket, 'list-panes', '-a', '-F', '#{pane_tty}'], {
    env: { ...env, LC_ALL: 'C' }, encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (panes.error || panes.signal) return false;
  if (panes.status !== 0) {
    // tmux reports a missing path and a stale server socket differently.
    return /^(no server running on .+|error connecting to .+ \(No such file or directory\))$/.test(panes.stderr.trim());
  }
  const terminals = panes.stdout.trimEnd().split('\n');
  if (!terminals.every(path => path.startsWith('/dev/'))) return false;
  try {
    const tty = execFileSync('ps', ['-p', String(process.pid), '-o', 'tty='], {
      env, encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (!tty) return false;
    // ps uses ? or ?? for a process without a controlling terminal.
    if (!/^\?+$/.test(tty) && terminals.includes(tty.startsWith('/') ? tty : '/dev/' + tty)) return false;
    if (process.stdout.isTTY) {
      // tty reads fd 0. Give it our output descriptor, never the caller's stdin.
      const output = execFileSync('tty', [], {
        env, encoding: 'utf8', timeout: 2000, stdio: [1, 'pipe', 'ignore'],
      }).trim();
      if (!output.startsWith('/dev/') || terminals.includes(output)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** Decide once, before printing a link. Only ask the configured server. */
export function mayWrite(env: NodeJS.ProcessEnv, dev = false): boolean {
  if (dev && env.BOARDWALK_DEV_WRITES !== '1') return false;
  const result = roostTarget(env);
  if (!result.ok) return false;
  const { flag, socket } = result.target;
  if (env.TMUX === undefined && env.TMUX_PANE === undefined) return outsidePanes(env, flag, socket);
  const current = env.TMUX?.match(/^(.+),(\d+),\d+$/);
  if (!current || !/^%\d+$/.test(env.TMUX_PANE ?? '')) return false;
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

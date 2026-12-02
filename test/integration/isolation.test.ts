/**
 * A bare `roost` call inside the suite reaches no live server.
 *
 * A test that calls roost with the suite's own environment, not the
 * harness's (test/lib/roost-server.ts), has no ROOST_SOCKET and no TMUX
 * (scripts/with-canary clears both), so roost asks tmux for its default
 * server, `-L roost`. tmux looks for that name in $TMUX_TMPDIR/tmux-<uid>/,
 * and with TMUX_TMPDIR unset that is the real /tmp/tmux-<uid>/, where the
 * live fleet runs. scripts/with-canary sets TMUX_TMPDIR to a folder of the
 * run's own, so the call finds nothing.
 *
 * "Finds nothing" alone would also pass if roost failed to run at all, or
 * never looked in TMUX_TMPDIR. So a planted stand-in for the live server
 * runs at the exact socket `-L roost` resolves to under a throwaway
 * TMUX_TMPDIR, and the same bare call must find it there. The stand-in is
 * started by its socket path (`-S`): nothing in this file runs `-L`. Its
 * folder is inside the run's own TMUX_TMPDIR, so if this file is killed
 * before afterAll, scripts/with-canary finds the server there and ends it.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findRoostHome, run, type Status } from '../lib/roost-server.js';

const ROOST = path.join(findRoostHome(), 'bin/roost');
const plantedTmpdir = realpathSync(mkdtempSync(path.join(process.env.TMUX_TMPDIR || '/tmp', 'bw-live-')));
// Where tmux puts `-L roost` for this user when TMUX_TMPDIR is plantedTmpdir.
// tmux refuses a socket folder that others can read, hence the mode.
const plantedSocket = path.join(plantedTmpdir, `tmux-${process.getuid?.() ?? 0}`, 'roost');
const PLANTED_SESSION = 'planted-live';

beforeAll(() => {
  mkdirSync(path.dirname(plantedSocket), { mode: 0o700 });
  const started = spawnSync(
    'tmux',
    ['-S', plantedSocket, '-f', '/dev/null', 'new-session', '-d', '-s', PLANTED_SESSION, 'sleep 600'],
    { env: { ...process.env, TMUX: undefined, TMUX_PANE: undefined }, encoding: 'utf8' },
  );
  if (started.status !== 0) throw new Error(`could not start the planted server: ${started.stderr}`);
});

afterAll(() => {
  spawnSync('tmux', ['-S', plantedSocket, 'kill-server'], { stdio: 'ignore' });
  rmSync(plantedTmpdir, { recursive: true, force: true });
});

/** `roost status --json` with nothing but `env`: no socket, no harness. */
async function bareStatus(env: NodeJS.ProcessEnv): Promise<Status> {
  const r = await run(ROOST, ['status', '--json'], { env });
  expect(r.code, r.stderr).toBe(0);
  return JSON.parse(r.stdout) as Status;
}

describe('a bare roost call inside the suite', () => {
  it('runs with no socket named and TMUX_TMPDIR in a folder of the run', () => {
    expect(process.env.TMUX).toBeUndefined();
    expect(process.env.ROOST_SOCKET).toBeUndefined();
    const tmpdir = process.env.TMUX_TMPDIR ?? '';
    expect(existsSync(tmpdir), `TMUX_TMPDIR=${tmpdir} must exist, or tmux uses the real folder`).toBe(true);
    // Beside the canary, inside the wrapper's own run folder.
    const runDir = realpathSync(path.dirname(process.env.BOARDWALK_CANARY ?? '/nonexistent'));
    expect(realpathSync(tmpdir).startsWith(`${runDir}/`)).toBe(true);
  });

  it('planted control: finds a server at `-L roost` in its TMUX_TMPDIR', async () => {
    // Only TMUX_TMPDIR decides which server a bare call finds (ROOST_SOCKET
    // and TMUX are unset). Its homes move too, for another reason: a roost
    // that reaches a server gives each pane a stable ID and saves a shape,
    // under XDG_STATE_HOME, and with the suite's homes that lands in the
    // canary (it did, the first time this ran).
    const st = await bareStatus({
      ...process.env,
      TMUX_TMPDIR: plantedTmpdir,
      HOME: path.join(plantedTmpdir, 'home'),
      XDG_STATE_HOME: path.join(plantedTmpdir, 'state'),
      XDG_CONFIG_HOME: path.join(plantedTmpdir, 'config'),
      XDG_DATA_HOME: path.join(plantedTmpdir, 'data'),
      ROOST_RECORD_DIR: path.join(plantedTmpdir, 'records'),
      ROOST_SHAPE_DIR: '',
    });
    expect(st).toMatchObject({ running: true, socket: 'roost', socket_kind: 'name' });
    expect(st.sessions.map((s) => s.name)).toContain(PLANTED_SESSION);
  });

  it('with the suite’s own environment, finds no server, while that one runs', async () => {
    const st = await bareStatus(process.env);
    expect(st).toMatchObject({ running: false, socket: 'roost', socket_kind: 'name' });
    expect(st.sessions).toEqual([]);
    expect(st.panes).toEqual([]);
  });
});

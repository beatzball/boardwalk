/**
 * A bare `roost` call inside the suite reaches no live server.
 *
 * A test that calls roost with the suite's own environment, not the
 * harness's (test/lib/roost-server.ts), has no ROOST_SOCKET and no TMUX
 * (scripts/with-canary clears both), so roost asks tmux for its default
 * server, `-L roost`. tmux looks for that name in $TMUX_TMPDIR/tmux-<uid>/,
 * and with TMUX_TMPDIR unset, or naming a folder that does not exist, that is
 * the real /tmp/tmux-<uid>/, where the live fleet runs. scripts/with-canary
 * sets TMUX_TMPDIR to a folder of the run's own, so the call finds nothing.
 *
 * Nothing here calls roost until isolation is proven. beforeAll checks the
 * suite's environment before anything else, and a failure there stops every
 * test in the file. bareStatus checks again, in the same step, right before
 * each call.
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
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findRoostHome, requireCanary, run, type Status } from '../lib/roost-server.js';

const ROOST = path.join(findRoostHome(), 'bin/roost');
const PLANTED_SESSION = 'planted-live';

/** The wrapper's run folder, which holds the suite's TMUX_TMPDIR. */
let runDir = '';
/** The stand-in's TMUX_TMPDIR, and its socket at `-L roost` there. */
let plantedTmpdir = '';
let plantedSocket = '';

/**
 * Throw unless a bare roost call with `env` can reach only a server inside
 * `inside`: no socket named, and a TMUX_TMPDIR that is a real folder (not a
 * link) in it.
 */
function assertIsolated(env: NodeJS.ProcessEnv, inside: string): void {
  for (const k of ['TMUX', 'TMUX_PANE', 'ROOST_SOCKET', 'ROOST_SOCKET_FLAG']) {
    if (env[k] !== undefined) throw new Error(`not isolated: ${k} is set`);
  }
  const tmpdir = env.TMUX_TMPDIR ?? '';
  if (!path.isAbsolute(tmpdir)) throw new Error(`not isolated: TMUX_TMPDIR is "${tmpdir}", not a full path`);
  let isFolder = false;
  try {
    isFolder = lstatSync(tmpdir).isDirectory();
  } catch {
    // Missing: isFolder stays false.
  }
  if (!isFolder) {
    throw new Error(`not isolated: TMUX_TMPDIR=${tmpdir} is not a folder, so tmux would use the real one`);
  }
  const real = realpathSync(tmpdir);
  const root = realpathSync(inside);
  if (real !== root && !real.startsWith(`${root}/`)) {
    throw new Error(`not isolated: TMUX_TMPDIR=${real} is outside ${root}`);
  }
}

/** `roost status --json` with nothing but `env`, once `env` is proven isolated. */
async function bareStatus(env: NodeJS.ProcessEnv, inside: string): Promise<Status> {
  assertIsolated(env, inside);
  const r = await run(ROOST, ['status', '--json'], { env });
  expect(r.code, r.stderr).toBe(0);
  return JSON.parse(r.stdout) as Status;
}

beforeAll(() => {
  // First, before the stand-in or any call: if this throws, no test runs.
  requireCanary();
  runDir = realpathSync(path.dirname(process.env.BOARDWALK_CANARY ?? ''));
  assertIsolated(process.env, runDir);

  plantedTmpdir = realpathSync(mkdtempSync(path.join(process.env.TMUX_TMPDIR ?? '', 'bw-live-')));
  // tmux refuses a socket folder that others can read, hence the mode.
  plantedSocket = path.join(plantedTmpdir, `tmux-${process.getuid?.() ?? 0}`, 'roost');
  mkdirSync(path.dirname(plantedSocket), { mode: 0o700 });
  const started = spawnSync(
    'tmux',
    ['-S', plantedSocket, '-f', '/dev/null', 'new-session', '-d', '-s', PLANTED_SESSION, 'sleep 600'],
    { env: { ...process.env, TMUX: undefined, TMUX_PANE: undefined }, encoding: 'utf8' },
  );
  if (started.status !== 0) throw new Error(`could not start the planted server: ${started.stderr}`);
});

afterAll(() => {
  if (plantedSocket) spawnSync('tmux', ['-S', plantedSocket, 'kill-server'], { stdio: 'ignore' });
  if (plantedTmpdir) rmSync(plantedTmpdir, { recursive: true, force: true });
});

describe('a bare roost call inside the suite', () => {
  it('planted control: finds a server at `-L roost` in its TMUX_TMPDIR', async () => {
    // Only TMUX_TMPDIR decides which server a bare call finds (ROOST_SOCKET
    // and TMUX are unset). Its homes move too, for another reason: a roost
    // that reaches a server gives each pane a stable ID and saves a shape,
    // under XDG_STATE_HOME, and with the suite's homes that lands in the
    // canary (it did, the first time this ran).
    const env = {
      ...process.env,
      TMUX_TMPDIR: plantedTmpdir,
      HOME: path.join(plantedTmpdir, 'home'),
      XDG_STATE_HOME: path.join(plantedTmpdir, 'state'),
      XDG_CONFIG_HOME: path.join(plantedTmpdir, 'config'),
      XDG_DATA_HOME: path.join(plantedTmpdir, 'data'),
      ROOST_RECORD_DIR: path.join(plantedTmpdir, 'records'),
      ROOST_SHAPE_DIR: '',
    };
    const st = await bareStatus(env, plantedTmpdir);
    expect(st).toMatchObject({ running: true, socket: 'roost', socket_kind: 'name' });
    expect(st.sessions.map((s) => s.name)).toContain(PLANTED_SESSION);
  });

  it('with the suite’s own environment, finds no server, while that one runs', async () => {
    const st = await bareStatus(process.env, runDir);
    expect(st).toMatchObject({ running: false, socket: 'roost', socket_kind: 'name' });
    expect(st.sessions).toEqual([]);
    expect(st.panes).toEqual([]);
  });
});

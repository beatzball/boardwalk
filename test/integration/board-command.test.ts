/**
 * `roost board` as a user meets it: installed with `roost ext install`, built
 * with `roost board setup`, started, refused a second time, asked for its
 * status, stopped, and `roost ext verify` still reporting the install as it
 * was (issue #9's "Done when").
 *
 * Everything runs against a throwaway roost server and its sandboxed homes
 * (test/lib/roost-server.ts): the clone lands in its XDG_DATA_HOME, the state
 * directory in its XDG_STATE_HOME, and nothing reaches the real
 * ~/.config/roost or the extensions installed there. scripts/with-canary
 * checks that afterwards.
 *
 * What is installed is this working tree as it would be committed (the
 * tracked files and the new ones git does not ignore), published as a bare
 * repository and installed through ROOST_EXT_GIT_BASE, the route roost's own
 * docs give for testing an extension before it is published.
 *
 * One stand-in: `npm ci` inside `roost board setup` would fetch every package
 * from the network, so a fake `npm` links this checkout's node_modules
 * instead. Every other npm command, the build included, is the real one, so
 * setup really builds the installed commit from a copy of it.
 *
 * "The installed commit" is the one roost pinned in its lockfile. Before
 * setup runs, the clone's HEAD is moved to another commit, as one git command
 * in the clone could do, without changing a file `roost ext verify` checks.
 * That commit's build script leaves a marker file: setup must build the
 * pinned commit, so the marker must never appear.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { run, startRoostServer, type RoostServer } from '../lib/roost-server.js';
import { alive, waitFor } from '../lib/wait.js';

const CHECKOUT = path.resolve(import.meta.dirname, '../..');
/** The one-time link the board prints when it starts (server/gate/gate.ts). */
const LINK = /http:\/\/127\.0\.0\.1:(\d+)\/__boardwalk\/session\?token=[A-Za-z0-9_-]+/;

let server: RoostServer;
/** The environment `roost` runs with: the server's, plus the fake npm and the bare repository. */
let env: NodeJS.ProcessEnv;
/** Where roost puts the clone and the extension's state, inside the throwaway homes. */
let extDir = '';
let extState = '';
/** The commit the bare repository holds, which roost pins at install. */
let commit = '';
/** A commit the clone also holds, whose build script leaves `marker`. */
let notPinned = '';
let marker = '';
let port = 0;

/** A board started in the background, with what it printed so far. */
interface Started {
  child: ChildProcess;
  output: () => string;
}
const boards: Started[] = [];

/** `roost ...` with this file's environment, which names the bare repository. */
function roost(args: string[], opts: { timeoutMs?: number } = {}) {
  return run(path.join(server.roostHome, 'bin/roost'), args, { env, ...opts });
}

function git(args: string[], cwd: string, extra: NodeJS.ProcessEnv = {}): string {
  return execFileSync('git', args, { cwd, env: { ...env, ...extra }, encoding: 'utf8' }).trim();
}

/** A port nothing holds right now, chosen by the kernel. */
async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const { port: p } = s.address() as AddressInfo;
  await new Promise<void>((r) => s.close(() => r()));
  return p;
}

/** `roost board ...` in the background, as a person runs it in a terminal. */
function startBoard(extra: NodeJS.ProcessEnv = {}, args: string[] = []): Started {
  let out = '';
  const child = spawn(path.join(server.roostHome, 'bin/roost'), ['board', ...args], {
    env: { ...env, ...extra },
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (!child.pid) throw new Error('could not start roost board');
  server.track(child.pid, { group: true });
  child.stdout?.on('data', (d) => (out += d));
  child.stderr?.on('data', (d) => (out += d));
  const started = { child, output: () => out };
  boards.push(started);
  return started;
}

/** Wait until the board prints its link and serves the page on it; return the page. */
async function openPage(board: Started): Promise<{ port: number; body: string }> {
  const link = await waitFor(
    () => {
      if (board.child.exitCode !== null) throw new Error(`roost board exited ${board.child.exitCode}:\n${board.output()}`);
      return LINK.exec(board.output()) ?? undefined;
    },
    { what: 'roost board to print its one-time link', limitMs: 30_000 },
  );
  const linkPort = Number(link[1]);
  // The link is good once: trade it for the cookie the way a browser does,
  // once the server answers at all.
  const cookie = await waitFor(
    async () => {
      const r = await fetch(link[0], { redirect: 'manual' });
      expect(r.status, `the link answered ${r.status}`).toBe(303);
      return r.headers.get('set-cookie')?.split(';')[0];
    },
    { what: 'the board to accept its link', limitMs: 30_000 },
  );
  const page = await fetch(`http://127.0.0.1:${linkPort}/`, { headers: { cookie } });
  expect(page.status).toBe(200);
  expect(page.headers.get('content-type')).toContain('text/html');
  return { port: linkPort, body: await page.text() };
}

/** Stop a board the way Ctrl-C would, and wait for it to be gone. */
async function stopBoard(board: Started): Promise<void> {
  const pid = board.child.pid as number;
  process.kill(-pid, 'SIGINT');
  await waitFor(() => board.child.exitCode !== null || board.child.signalCode !== null, {
    what: 'the board to stop on SIGINT',
  });
  server.untrack(pid);
}

beforeAll(async () => {
  server = await startRoostServer();

  // The working tree as it would be committed, in a repository of its own:
  // that repository adds the checkout's files itself, through the
  // checkout's own .gitignore, so this works in a checkout with no .git
  // (scripts/test-in-ubuntu copies the files in without one). git runs with
  // the sandbox's homes, so the user's own git config and hooks play no part.
  const src = path.join(server.dir, 'src');
  env = { ...server.env, GIT_CONFIG_NOSYSTEM: '1' };
  git(['init', '-q', src], server.dir);
  const tree = [`--git-dir=${src}/.git`, `--work-tree=${CHECKOUT}`];
  git([...tree, 'add', '-A'], CHECKOUT);
  git(
    [...tree, '-c', 'user.name=boardwalk test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '-m', 'the tree under test'],
    CHECKOUT,
  );
  commit = git(['rev-parse', 'HEAD'], src);

  // The commit that is not pinned: the same tree, but a build script that
  // leaves a marker before it builds. Made with plumbing and an index of its
  // own, so neither the checkout nor src's index changes.
  marker = path.join(server.dir, 'built-the-unpinned-commit');
  const pkg = JSON.parse(readFileSync(path.join(CHECKOUT, 'package.json'), 'utf8'));
  pkg.scripts.build = `touch "$BOARDWALK_TEST_MARKER" && ${pkg.scripts.build}`;
  const pkgFile = path.join(server.dir, 'package.json.not-pinned');
  writeFileSync(pkgFile, `${JSON.stringify(pkg, null, 2)}\n`);
  const index = { GIT_INDEX_FILE: path.join(server.dir, 'not-pinned.index') };
  const blob = git([`--git-dir=${src}/.git`, 'hash-object', '-w', pkgFile], server.dir);
  git([`--git-dir=${src}/.git`, 'read-tree', commit], server.dir, index);
  git([`--git-dir=${src}/.git`, 'update-index', '--cacheinfo', `100644,${blob},package.json`], server.dir, index);
  const otherTree = git([`--git-dir=${src}/.git`, 'write-tree'], server.dir, index);
  notPinned = git(
    ['-c', 'user.name=boardwalk test', '-c', 'user.email=test@example.invalid', `--git-dir=${src}/.git`, 'commit-tree', otherTree, '-p', commit, '-m', 'not the pinned commit'],
    server.dir,
  );
  git([`--git-dir=${src}/.git`, 'update-ref', 'refs/heads/not-pinned', notPinned], server.dir);

  const remotes = path.join(server.dir, 'remotes');
  mkdirSync(path.join(remotes, 'beatzball'), { recursive: true });
  git(['clone', '-q', '--bare', src, path.join(remotes, 'beatzball/boardwalk')], server.dir);

  // The fake npm and the node beside it. setup puts the directory of the
  // Node it found first on PATH, so `node` here makes that directory this one.
  const fakeBin = path.join(server.dir, 'fakebin');
  mkdirSync(fakeBin);
  symlinkSync(process.execPath, path.join(fakeBin, 'node'));
  const realNpm = execFileSync('/bin/sh', ['-c', 'command -v npm'], { encoding: 'utf8' }).trim();
  writeFileSync(
    path.join(fakeBin, 'npm'),
    [
      '#!/bin/sh',
      '# `npm ci` would fetch every package; link the checkout\'s instead.',
      'echo "$*" >> "$BOARDWALK_TEST_NPM_LOG"',
      'if [ "$1" = ci ]; then exec ln -s "$BOARDWALK_TEST_NODE_MODULES" node_modules; fi',
      'exec "$BOARDWALK_TEST_REAL_NPM" "$@"',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  env = {
    ...env,
    BOARDWALK_NODE: path.join(fakeBin, 'node'),
    BOARDWALK_TEST_NPM_LOG: path.join(server.dir, 'npm.log'),
    BOARDWALK_TEST_NODE_MODULES: path.join(CHECKOUT, 'node_modules'),
    BOARDWALK_TEST_REAL_NPM: realNpm,
    BOARDWALK_TEST_MARKER: marker,
    npm_config_update_notifier: 'false',
    ROOST_EXT_GIT_BASE: `file://${remotes}/`,
  };
  extDir = path.join(server.dir, 'data/roost/ext/boardwalk');
  extState = path.join(server.dir, 'state/roost/ext/boardwalk');
  port = await freePort();
});

afterAll(async () => {
  for (const b of boards) {
    if (b.child.exitCode === null && b.child.signalCode === null && b.child.pid && alive(b.child.pid)) {
      try {
        process.kill(-b.child.pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }
  }
  await server?.stop();
});

describe('roost board, installed with roost ext install', () => {
  it('installs from a clone, and asks for the fleet', async () => {
    const r = await roost(['ext', 'install', 'beatzball/boardwalk', '--yes'], { timeoutMs: 60_000 });
    expect(r.code, r.stderr).toBe(0);
    // From the bare repository here, never from GitHub.
    expect(r.stdout).toContain(`repo     file://${path.join(server.dir, 'remotes')}/beatzball/boardwalk`);
    expect(r.stdout).toContain(`installed boardwalk at ${commit.slice(0, 7)}`);
    expect(r.stdout).toContain('asks to drive your agents');
    expect(r.stdout).toContain('claims   roost board');
    expect(existsSync(path.join(extDir, 'bin/roost-board'))).toBe(true);
  });

  it('says to run setup before there is a build', async () => {
    const r = await roost(['board']);
    expect(r.code).toBe(1);
    expect(r.stderr.trimEnd()).toBe('boardwalk: the board is not built yet. Run: roost board setup');
  });

  it('builds the pinned commit, not the clone\'s HEAD, into its state directory', async () => {
    // Move the clone's HEAD to the other commit. No file in the clone
    // changes, so verify still says ok: it is not the check that catches this.
    git(['fetch', '-q', path.join(server.dir, 'src/.git'), 'refs/heads/not-pinned'], extDir);
    git(['update-ref', '--no-deref', 'HEAD', notPinned], extDir);
    expect(git(['rev-parse', 'HEAD'], extDir)).toBe(notPinned);
    expect((await roost(['ext', 'verify'])).code).toBe(0);

    const r = await roost(['board', 'setup'], { timeoutMs: 240_000 });
    expect(r.code, `${r.stdout}\n${r.stderr}`).toBe(0);
    expect(readFileSync(env.BOARDWALK_TEST_NPM_LOG as string, 'utf8')).toBe('ci --no-audit --no-fund\nrun build\n');
    // The pinned commit was built: its stamp, and no marker from the other
    // commit's build script.
    expect(readFileSync(path.join(extState, 'server/COMMIT'), 'utf8').trim()).toBe(commit);
    expect(existsSync(marker), 'setup ran the build script of the commit HEAD names').toBe(false);
    expect(r.stdout).toContain(`boardwalk: built ${commit.slice(0, 7)}.`);
    expect(existsSync(path.join(extState, 'server/server/index.mjs'))).toBe(true);
    // Only the built server is kept: the copy it was built in is gone.
    expect(execFileSync('ls', ['-A', extState], { encoding: 'utf8' }).trim()).toBe('server');

    const v = await roost(['ext', 'verify']);
    expect(v.code, `${v.stdout}\n${v.stderr}`).toBe(0);
    expect(v.stdout).toMatch(/\bok\b/);
  }, 300_000);

  it('checks the actual controlling pane when both tmux variables are stripped', async () => {
    const other = await startRoostServer();
    try {
      const start = async (host: RoostServer) => {
        const log = path.join(host.dir, 'start.log');
        const result = await host.tmux([
          'new-window', '-d', 'env', '-u', 'TMUX', '-u', 'TMUX_PANE',
          'ROOST_SOCKET_FLAG=-S', `ROOST_SOCKET=${server.socket}`, `ROOST_HOME=${server.roostHome}`,
          `ROOST_EXT_STATE=${host.dir}/start`, 'NITRO_HOST=127.0.0.1', `NITRO_PORT=${await freePort()}`,
          '/bin/sh', '-c', 'exec "$1" "$2" > "$3" 2>&1', 'board', process.execPath,
          path.join(extState, 'server/server/index.mjs'), log,
        ]);
        expect(result.code, result.stderr).toBe(0);
        return waitFor(() => readFileSync(log, 'utf8').match(/one-time (read|write) link/)?.[1],
          { what: 'a board started through env -u to print its mode' });
      };
      expect(await start(other)).toBe('write');
      expect(await start(server)).toBe('read');
    } finally {
      await other.stop();
    }
  });

  it('serves the page, refuses a second run, and says where the first one is', async ({ onTestFinished }) => {
    const board = startBoard({ BOARDWALK_PORT: String(port) });
    onTestFinished(async () => {
      if (board.child.exitCode === null && board.child.signalCode === null) await stopBoard(board);
    });
    const page = await openPage(board);
    expect(page.port).toBe(port);
    // The board's own page, not the gate's "no session" answer.
    expect(page.body).toContain('<page-home');
    expect(page.body).not.toContain('no board session');
    expect(board.output()).toContain(`boardwalk: starting at http://127.0.0.1:${port}/ (pid ${board.child.pid})`);

    // exec all the way down: the pid roost started is the server's, and the
    // pid file names it. State is in roost's directory for the extension.
    const [pidLine, serverLine] = readFileSync(path.join(extState, 'board.pid'), 'utf8').trim().split('\n');
    expect(Number(pidLine)).toBe(board.child.pid);
    expect(serverLine).toBe(path.join(extState, 'server/server/index.mjs'));
    expect(readFileSync(path.join(extState, 'board.port'), 'utf8').trim()).toBe(String(port));
    expect(existsSync(path.join(extState, 'board.db'))).toBe(true);

    const again = await roost(['board']);
    expect(again.code).toBe(1);
    expect(again.stderr.trimEnd()).toBe(
      `boardwalk: the board is already running at http://127.0.0.1:${port}/ (pid ${board.child.pid}).`,
    );

    const st = await roost(['board', 'status']);
    expect(st.code, st.stderr).toBe(0);
    expect(st.stdout).toBe(
      `boardwalk is running at http://127.0.0.1:${port}/ (pid ${board.child.pid})\n` +
        `version: unreleased, commit ${commit.slice(0, 7)}\n`,
    );

    // setup would replace the build under the running server.
    const setup = await roost(['board', 'setup']);
    expect(setup.code).toBe(1);
    expect(setup.stderr).toContain(`the board is running (pid ${board.child.pid})`);

    await stopBoard(board);
    const after = await roost(['board', 'status']);
    expect(after.code).toBe(3);
    expect(after.stdout).toContain('boardwalk is not running');
  });

  it('starts again on the saved port, over the old pid file', async () => {
    const returning = startBoard();
    await waitFor(() => {
      if (returning.child.exitCode !== null) throw new Error(returning.output());
      return returning.output().includes('writes enabled');
    }, { what: 'the saved browser' });
    expect(returning.output()).not.toMatch(LINK);
    await stopBoard(returning);
    const board = startBoard({}, ['--new-link']);
    const page = await openPage(board);
    expect(page.port).toBe(port);
    await stopBoard(board);
  });

  it('refuses a build that is not of the pinned commit', async () => {
    const stamp = path.join(extState, 'server/COMMIT');
    writeFileSync(stamp, '0000000000000000000000000000000000000000\n');
    try {
      const r = await roost(['board']);
      expect(r.code).toBe(1);
      expect(r.stderr.trimEnd()).toBe(
        `boardwalk: the build is not of the pinned commit (${commit.slice(0, 7)}). Run: roost board setup`,
      );
    } finally {
      writeFileSync(stamp, `${commit}\n`);
    }
  });

  it('leaves the install unchanged after it ran', async () => {
    const v = await roost(['ext', 'verify']);
    expect(v.code, `${v.stdout}\n${v.stderr}`).toBe(0);
    expect(v.stdout).toMatch(/\bok\b/);

    // The control: a build in the install, even in a folder the repository
    // ignores, is what verify must catch. If it did not, the check above
    // would prove nothing.
    const planted = path.join(extDir, 'dist');
    mkdirSync(planted);
    writeFileSync(path.join(planted, 'index.mjs'), '');
    try {
      const caught = await roost(['ext', 'verify']);
      expect(caught.code, caught.stdout).not.toBe(0);
      expect(caught.stdout).toContain('dist/index.mjs');
    } finally {
      rmSync(planted, { recursive: true, force: true });
    }
    expect((await roost(['ext', 'verify'])).code).toBe(0);
  });
});

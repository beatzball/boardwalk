/**
 * bin/roost-board's refusals and its status, without roost or a server.
 *
 * Each case runs a copy of the script in a throwaway checkout (a folder with
 * bin/roost-board in it and, where the case needs one, a stand-in for the
 * built server), with ROOST_EXT_STATE in the same folder. None of these cases
 * gets as far as starting Node on the server, so nothing listens and nothing
 * is written outside the folder. test/integration/board-command.test.ts
 * starts the real board through `roost board`.
 *
 * Every refusal is one line on stderr that says what to do (issue #9).
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = resolve(import.meta.dirname, '../bin/roost-board');

let dir = '';
let state = '';
const servers: Server[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'boardwalk-command-'));
  mkdirSync(join(dir, 'bin'));
  copyFileSync(SCRIPT, join(dir, 'bin/roost-board'));
  chmodSync(join(dir, 'bin/roost-board'), 0o755);
  state = join(dir, 'state');
});

afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise<void>((r) => s.close(() => r()));
  rmSync(dir, { recursive: true, force: true });
});

/** A file where the checkout's build would be. Enough for the checks before Node starts. */
function fakeBuild(): void {
  mkdirSync(join(dir, 'dist/server/server'), { recursive: true });
  writeFileSync(join(dir, 'dist/server/server/index.mjs'), '');
}

/** Run the copied script. The environment is built, so the caller's own roost and ports do not leak in. */
function board(args: string[], env: Record<string, string> = {}) {
  const r = spawnSync(join(dir, 'bin/roost-board'), args, {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      // roost always sets HOME. Both point into the folder, so an installed
      // board's look at roost's lockfile never reads the real one.
      HOME: dir,
      XDG_STATE_HOME: join(dir, 'xdg-state'),
      ROOST_EXT_STATE: state,
      BOARDWALK_NODE: process.execPath,
      ...env,
    },
    timeout: 20_000,
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** One line on stderr, and nothing on stdout. */
function expectOneLine(r: ReturnType<typeof board>, code: number, text: string): void {
  expect(r.code, r.stderr).toBe(code);
  expect(r.stdout).toBe('');
  expect(r.stderr.trimEnd().split('\n')).toHaveLength(1);
  expect(r.stderr).toContain(text);
}

/** A loopback listener on a port the kernel picks. */
async function listener(): Promise<number> {
  const s = createServer();
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return (s.address() as AddressInfo).port;
}

describe('bin/roost-board', () => {
  it('says what to run when the checkout has no build', () => {
    expectOneLine(board([]), 1, 'Run: npm ci && npm run build');
  });

  it('says what to run when an installed board has no build', () => {
    expectOneLine(board([], { ROOST_EXT_DIR: dir }), 1, 'Run: roost board setup');
  });

  it('refuses a Node older than 24, and a Node that is not there', () => {
    const old = join(dir, 'old-node');
    // Answers `node -p '<major version>'` the way Node 20 would.
    writeFileSync(old, '#!/bin/sh\necho 20\n', { mode: 0o755 });
    expectOneLine(board([], { BOARDWALK_NODE: old }), 1, 'Node 24 or later is needed');
    expectOneLine(board([], { BOARDWALK_NODE: join(dir, 'no-such-node') }), 1, 'Set BOARDWALK_NODE');
  });

  it('refuses a port that is not one', () => {
    fakeBuild();
    for (const port of ['abc', '0', '080', '65536', '-1']) {
      expectOneLine(board([], { BOARDWALK_PORT: port }), 1, `not '${port}'`);
    }
    // A saved port is checked the same way, and the message names the file.
    mkdirSync(state, { recursive: true });
    writeFileSync(join(state, 'board.port'), 'junk\n');
    expectOneLine(board([]), 1, join(state, 'board.port'));
  });

  it('refuses a port something else holds', async () => {
    fakeBuild();
    const port = await listener();
    expectOneLine(board([], { BOARDWALK_PORT: String(port) }), 1, `something else is listening on 127.0.0.1:${port}`);
  });

  it('says it is not running when nothing started, or the pid file names no board', () => {
    let r = board(['status']);
    expect(r.code).toBe(3);
    expect(r.stdout).toContain('boardwalk is not running');
    expect(r.stdout).toMatch(/^version: unreleased/m);

    mkdirSync(state, { recursive: true });
    // A pid that is alive, but is this test, not the board the file names:
    // what a reused pid looks like after a reboot.
    writeFileSync(join(state, 'board.pid'), `${process.pid}\n${join(dir, 'dist/server/server/index.mjs')}\n`);
    writeFileSync(join(state, 'board.port'), '4999\n');
    r = board(['status']);
    expect(r.code, r.stdout).toBe(3);
    expect(r.stdout).toContain('boardwalk is not running');

    // A pid file left by a board that has gone. 2^22 is above every pid
    // macOS and Linux hand out by default.
    writeFileSync(join(state, 'board.pid'), `4194304\n${join(dir, 'dist/server/server/index.mjs')}\n`);
    r = board(['status']);
    expect(r.code, r.stdout).toBe(3);
  });

  it('accepts --new-link only on start', () => {
    for (const args of [['status', '--new-link'], ['setup', '--new-link'], ['--new-link', 'status']]) {
      expect(board(args).code).toBe(2);
    }
  });

  it('answers an unknown word with its usage', () => {
    const r = board(['stop']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('usage: roost board [--new-link|status|setup]');
    expect(board(['status', 'extra']).code).toBe(2);
  });
});

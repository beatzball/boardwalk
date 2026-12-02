/**
 * Killing a test run mid-way leaves no tmux server and no process behind.
 *
 * Each case starts a whole vitest run of test/planted/hold.planted.ts as a
 * child, in a process group of its own, as a terminal runs a command. That
 * run starts a throwaway server and a working fake agent, writes down every
 * pid and path, and waits. The case then kills the whole group with one
 * signal, as Ctrl-C (SIGINT), a CI cancel (SIGTERM) or an out-of-memory kill
 * (SIGKILL) would, and waits until nothing of the run is left: no server on
 * the socket, none of the recorded processes, no process whose command line
 * names the run's directory, and no directory.
 *
 * SIGKILL is the case that matters most: no handler of the test's runs, so
 * only the reaper (test/lib/reaper.sh) can clean up.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { alive, waitFor } from '../lib/wait.js';

const VITEST = path.resolve('node_modules/.bin/vitest');
const scratch = mkdtempSync(path.join(tmpdir(), 'bw-teardown-'));

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

interface Held {
  dir: string;
  socket: string;
  serverPid: number;
  panePids: number[];
  agentPid: number;
  worker: number;
}

/** Every process whose command line names `dir`, as `pid command` lines. */
function processesNaming(dir: string): string[] {
  // -A and -o args: the POSIX spelling, the same on macOS and procps.
  const ps = spawnSync('ps', ['-A', '-o', 'pid=', '-o', 'args='], { encoding: 'utf8' });
  if (ps.status !== 0) throw new Error(`ps failed: ${ps.stderr}`);
  return ps.stdout
    .split('\n')
    .filter((l) => l.includes(dir))
    .map((l) => l.trim());
}

function serverAnswers(socket: string): boolean {
  return spawnSync('tmux', ['-S', socket, 'has-session'], { stdio: 'ignore' }).status === 0;
}

describe('killing a run mid-way', () => {
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGKILL'] as const) {
    it(`with ${sig} leaves no tmux server and no process behind`, async () => {
      const ready = path.join(scratch, `ready-${sig}.json`);
      const child = spawn(VITEST, ['run', '--config', 'vitest.planted.config.ts', 'test/planted/hold.planted.ts'], {
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, BOARDWALK_PLANTED: '1', BOARDWALK_PLANTED_READY: ready },
      });
      let output = '';
      child.stdout?.on('data', (d) => (output += d));
      child.stderr?.on('data', (d) => (output += d));
      const runner = child.pid ?? 0;

      let held: Held;
      try {
        held = await waitFor(
          () => {
            if (child.exitCode !== null) throw new Error(`the planted run exited ${child.exitCode}:\n${output}`);
            return existsSync(ready) && (JSON.parse(readFileSync(ready, 'utf8')) as Held);
          },
          { what: 'the planted run to start its server and agent', limitMs: 90_000 },
        );
      } catch (err) {
        try {
          process.kill(-runner, 'SIGKILL');
        } catch {
          // Already gone.
        }
        throw err;
      }

      // Before: everything the run started is there, so "gone" below is news.
      const pids = [held.serverPid, ...held.panePids, held.agentPid, held.worker, runner];
      expect(serverAnswers(held.socket)).toBe(true);
      expect(pids.filter((p) => !alive(p))).toEqual([]);
      expect(processesNaming(held.dir).length).toBeGreaterThan(0);

      process.kill(-runner, sig);

      await waitFor(
        () => {
          const left = [
            ...(serverAnswers(held.socket) ? ['the tmux server answers on its socket'] : []),
            ...pids.filter(alive).map((p) => `pid ${p} is alive`),
            ...processesNaming(held.dir),
            ...(existsSync(held.dir) ? [`${held.dir} exists`] : []),
          ];
          // Thrown, so the timeout message lists what was still there.
          if (left.length > 0) throw new Error(left.join('; '));
          return true;
        },
        { what: `nothing of the run to be left after ${sig}`, limitMs: 30_000 },
      );
    });
  }
});

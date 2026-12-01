/**
 * Playwright fixtures: a throwaway roost server and the built board pointed
 * at it, one of each per worker.
 *
 * The board gets the server's environment (test/lib/roost-server.ts): every
 * home in the sandbox, and ROOST_HOME, ROOST_SOCKET and ROOST_SOCKET_FLAG
 * naming the throwaway server, which is what roost gives an extension that
 * declares `needs: ["fleet"]`. So a board test drives fake agents on that
 * server and asserts what the page draws, and the board can reach no other.
 */
import { spawn } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import { test as base } from '@playwright/test';
import { startRoostServer, type RoostServer } from '../lib/roost-server.js';
import { waitFor } from '../lib/wait.js';

export { expect } from '@playwright/test';

interface Board {
  url: string;
}

/** A port nothing holds right now, chosen by the kernel. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

export const test = base.extend<object, { roost: RoostServer; board: Board }>({
  roost: [
    async ({}, use) => {
      const server = await startRoostServer();
      try {
        await use(server);
      } finally {
        await server.stop();
      }
    },
    { scope: 'worker' },
  ],

  board: [
    async ({ roost }, use) => {
      const port = await freePort();
      // The built server, as `npm run preview` starts it: nitro's entry with
      // NITRO_HOST set. `npm run test:browser` builds first.
      const child = spawn(process.execPath, ['dist/server/server/index.mjs'], {
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...roost.env, NITRO_HOST: '127.0.0.1', PORT: String(port) },
      });
      let output = '';
      child.stdout?.on('data', (d) => (output += d));
      child.stderr?.on('data', (d) => (output += d));
      if (!child.pid) throw new Error('could not start the board');
      // Its own process group, recorded, so the reaper ends it with the
      // server if this worker dies first.
      roost.track(child.pid, { group: true });
      const url = `http://127.0.0.1:${port}`;
      try {
        // Ready means it answers. Whether it draws anything is the tests' job.
        await waitFor(
          async () => {
            if (child.exitCode !== null) throw new Error(`the board exited ${child.exitCode}:\n${output}`);
            return (await fetch(url)).ok;
          },
          { what: `the board to answer on ${url}`, limitMs: 30_000 },
        );
        await use({ url });
      } finally {
        const pid = child.pid;
        if (child.exitCode === null) {
          const exited = new Promise((resolve) => child.once('exit', resolve));
          try {
            process.kill(-pid, 'SIGTERM');
          } catch {
            // Already gone.
          }
          await exited;
        }
        roost.untrack(pid);
      }
    },
    { scope: 'worker' },
  ],
});

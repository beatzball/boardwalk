/**
 * Playwright fixtures: a throwaway roost server and the built board pointed
 * at it, one of each per worker.
 *
 * The board gets the server's environment (test/lib/roost-server.ts): every
 * home in the sandbox, and ROOST_HOME, ROOST_SOCKET and ROOST_SOCKET_FLAG
 * naming the throwaway server, which is what roost gives an extension that
 * declares `needs: ["fleet"]`. So a board test drives fake agents on that
 * server and asserts what the page draws, and the board can reach no other.
 *
 * The board's request gate (server/gate/gate.ts) answers 401 to a browser
 * with no session, and makes one only through the one-time link it prints
 * when it starts. The board fixture redeems that link once, as
 * test/serve.test.ts does, and the context fixture gives every test's
 * browser the session cookie. A test that must see the board with no
 * session can clear the context's cookies.
 */
import { spawn } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import { test as base } from '@playwright/test';
import { startRoostServer, type RoostServer } from '../lib/roost-server.js';
import { waitFor } from '../lib/wait.js';

export { expect } from '@playwright/test';

export interface Board {
  url: string;
  /** The session cookie the one-time link gave, for the browser. */
  session: { name: string; value: string };
}

export interface StartedBoard extends Board {
  /** Stop the board and wait for it to exit. */
  stop(): Promise<void>;
}

/** The line the board prints when it starts (gate.ts, linkUrl). */
const LINK = /http:\/\/127\.0\.0\.1:\d+\/__boardwalk\/session\?token=[A-Za-z0-9_-]+/;

/** A port nothing holds right now, chosen by the kernel. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/**
 * Start the built board with `env`, redeem its one-time link, and return its
 * address and session. `roost` records the board's process group, so the
 * reaper ends it with that server if the test dies first. `env` defaults to
 * the server's own: the board reads that server's fleet.
 */
export async function startBoard(
  roost: RoostServer, env: NodeJS.ProcessEnv = roost.env, cwd = process.cwd(),
): Promise<StartedBoard> {
  const port = await freePort();
  // The built server, as `npm run preview` starts it: nitro's entry with
  // NITRO_HOST set. `npm run test:browser` builds first.
  const child = spawn(process.execPath, ['dist/server/server/index.mjs', '--new-link'], {
    cwd,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...env, NITRO_HOST: '127.0.0.1', PORT: String(port) },
  });
  let output = '';
  child.stdout?.on('data', (d) => (output += d));
  child.stderr?.on('data', (d) => (output += d));
  if (!child.pid) throw new Error('could not start the board');
  const pid = child.pid;
  // Its own process group, recorded, so the reaper ends it with the
  // server if this worker dies first.
  roost.track(pid, { group: true });
  const url = `http://127.0.0.1:${port}`;
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((resolve) => child.once('exit', resolve));
      try {
        process.kill(-pid, 'SIGTERM');
      } catch {
        // Already gone.
      }
      await exited;
    }
    roost.untrack(pid);
  };
  try {
    // Ready means it printed its link and answers. With no session, the
    // gate's answer is 401; whether the board draws anything is the
    // tests' job.
    const link = await waitFor(
      async () => {
        if (child.exitCode !== null) throw new Error(`the board exited ${child.exitCode}:\n${output}`);
        const found = LINK.exec(output)?.[0];
        if (!found) return false;
        return (await fetch(url)).status === 401 && found;
      },
      { what: `the board to print its link and answer on ${url}`, limitMs: 30_000 },
    );
    // The link works once, and its answer sets the session cookie.
    const trade = await fetch(link, { redirect: 'manual' });
    const cookie = /^([^=;\s]+)=([^;]+)/.exec(trade.headers.get('set-cookie') ?? '');
    if (trade.status !== 303 || !cookie) {
      throw new Error(`the one-time link gave ${trade.status}, and no session cookie`);
    }
    return { url, session: { name: cookie[1]!, value: cookie[2]! }, stop };
  } catch (err) {
    await stop();
    throw err;
  }
}

export const test = base.extend<object, { roost: RoostServer; board: Board }>({
  // Every test's browser starts with the board's session.
  context: async ({ context, board }, use) => {
    await context.addCookies([
      { ...board.session, url: board.url, httpOnly: true, sameSite: 'Strict' },
    ]);
    await use(context);
  },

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
      const board = await startBoard(roost);
      try {
        await use({ url: board.url, session: board.session });
      } finally {
        await board.stop();
      }
    },
    { scope: 'worker' },
  ],
});

/**
 * The board's servers listen on loopback and nowhere else.
 *
 * Reaching the board means driving every agent on the machine, so a server
 * that answers on the LAN address is a hole, not a convenience. Remote access
 * goes through Tailscale or Cloudflare Access later, never a socket open to
 * the network. The bind comes from the npm scripts in package.json (NITRO_HOST
 * for `preview`, HOST for `dev`), so these tests start the servers through
 * those same scripts. Neither default is safe to lean on: the built server
 * listens on every interface with no host set, and the dev server does too
 * inside a container.
 *
 * Each case asks the LAN address for the page and expects the connection to
 * be refused at the socket. A refusal proves nothing on its own: a firewall,
 * or an address this machine cannot reach, refuses too. So the planted
 * control opens a listener on every interface and must be reachable at that
 * same LAN address. If the control fails, the refusal checks are void.
 *
 * Both servers put the request gate in front of the page (issue #6), so each
 * case opens a session the way a person does: through the one-time link the
 * server prints when it starts. Each server keeps its store in its own
 * throwaway ROOST_EXT_STATE, never in the checkout's data/.
 *
 * Needs `npm run build` first for the built server; `npm test` does that.
 */
import { Store } from '../server/gate/store.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer, type AddressInfo } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// The board's first column, drawn by the server: in the page only when the
// board itself was rendered, never in a refusal.
const PAGE_TEXT = '<section aria-label="Attention">';

/** The one-time link a server prints when it starts (server/gate/gate.ts). */
const LINK = /http:\/\/127\.0\.0\.1:\d+\/__boardwalk\/session\?token=[A-Za-z0-9_-]+/;

const stateDirs: string[] = [];

/** A store directory for one server, removed after each test. */
function throwawayState(): string {
  const dir = mkdtempSync(join(tmpdir(), 'boardwalk-serve-'));
  stateDirs.push(dir);
  return join(dir, 'state');
}

/**
 * The first IPv4 address on a non-loopback interface. BOARDWALK_TEST_LAN_ADDR
 * overrides it where the first one is not the right one to ask.
 */
function lanAddress(): string {
  const override = process.env.BOARDWALK_TEST_LAN_ADDR;
  if (override) return override;
  for (const addrs of Object.values(networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family === 'IPv4' && !a.internal) return a.address;
    }
  }
  // Failing beats skipping: a green run that checked nothing is the one
  // result this file must never produce.
  throw new Error(
    'No non-loopback IPv4 address on this machine, so the LAN refusal cannot be tested. ' +
      'Set BOARDWALK_TEST_LAN_ADDR to one.',
  );
}

/** A port nothing holds right now, chosen by the kernel. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/** Resolves with 'connected' or the socket error's code, e.g. 'ECONNREFUSED'. */
function tryConnect(host: string, port: number): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    socket.setTimeout(5_000);
    socket.once('connect', () => {
      socket.destroy();
      resolve('connected');
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve('timeout');
    });
    socket.once('error', (err: NodeJS.ErrnoException) => resolve(err.code ?? String(err)));
  });
}

const children: ChildProcess[] = [];

/**
 * Start `npm run <script>` on <port> in its own process group, so the whole
 * tree (npm, litro, nitro, the dev worker) can be stopped at once.
 */
function startScript(script: 'dev' | 'preview', port: number, state = throwawayState(), force = false): { child: ChildProcess; output: () => string } {
  let output = '';
  // `dev` is litro's CLI, which takes --port. `preview` is nitro's own entry,
  // which takes no flags and reads PORT.
  const args = script === 'dev' ? ['run', script, '--', '--port', String(port)] : ['run', script];
  const child = spawn('npm', args, {
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    // PORT and HOST from the caller's shell must not decide the outcome: the
    // script sets the host itself, and the port is set here, one way per script.
    env: {
      ...process.env,
      PORT: script === 'preview' ? String(port) : undefined,
      HOST: undefined,
      NITRO_HOST: undefined,
      NITRO_PORT: undefined,
      ROOST_EXT_STATE: state,
      BOARDWALK_NEW_LINK: force ? '1' : undefined,
      BOARDWALK_DEV_WRITES: undefined,
    },
  });
  child.stdout?.on('data', (d) => (output += d));
  child.stderr?.on('data', (d) => (output += d));
  children.push(child);
  return { child, output: () => output };
}

/**
 * Wait until loopback serves the page, or fail with what the server printed.
 * First the printed link is traded for the session cookie, as a browser
 * would; then the page is asked for with that cookie.
 */
async function waitForPage(
  port: number,
  started: { child: ChildProcess; output: () => string },
  limitMs: number,
): Promise<string> {
  const deadline = Date.now() + limitMs;
  let last = '';
  let cookie: string | undefined;
  while (Date.now() < deadline) {
    if (started.child.exitCode !== null) {
      throw new Error(`The server exited with ${started.child.exitCode} before serving:\n${started.output()}`);
    }
    try {
      if (!cookie) {
        const link = started.output().match(LINK)?.[0];
        if (!link) throw new Error('no link printed yet');
        if (!link.startsWith(`http://127.0.0.1:${port}/`)) throw new Error(`the link names another port: ${link}`);
        const trade = await fetch(link, { redirect: 'manual' });
        if (trade.status !== 303) throw new Error(`the link answered ${trade.status}, not 303`);
        cookie = trade.headers.get('set-cookie')?.split(';')[0];
        if (!cookie) throw new Error('the link set no cookie');
      }
      const res = await fetch(`http://127.0.0.1:${port}/`, { headers: { cookie } });
      const body = await res.text();
      if (res.status === 200 && body.includes(PAGE_TEXT)) return body;
      last = `HTTP ${res.status}: ${body.slice(0, 120)}`;
    } catch (err) {
      last = String((err as Error).cause ?? err);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`No page on 127.0.0.1:${port} within ${limitMs} ms (last: ${last}):\n${started.output()}`);
}

afterEach(() => {
  for (const dir of stateDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  for (const child of children.splice(0)) {
    if (child.pid !== undefined && child.exitCode === null) {
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        // Already gone.
      }
    }
  }
});

describe('the LAN address is reachable from here (planted control)', () => {
  it('connects to a listener on every interface', async () => {
    const lan = lanAddress();
    const server = createServer((s) => s.end());
    await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve));
    const { port } = server.address() as AddressInfo;
    try {
      expect(await tryConnect(lan, port)).toBe('connected');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('the built entry started by hand', () => {
  it('refuses to start without a loopback host', async () => {
    const port = await freePort();
    // What nitro's build log suggests: `node dist/server/server/index.mjs`.
    // With no host set, nitro would listen on every interface;
    // server/plugins/loopback-only.ts must stop it first.
    const state = throwawayState();
    const child = spawn(process.execPath, ['dist/server/server/index.mjs'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        PORT: String(port),
        HOST: undefined,
        NITRO_HOST: undefined,
        NITRO_PORT: undefined,
        ROOST_EXT_STATE: state,
      },
    });
    children.push(child);
    let output = '';
    child.stdout?.on('data', (d) => (output += d));
    child.stderr?.on('data', (d) => (output += d));
    const code = await new Promise<number | null>((resolve) => child.once('exit', resolve));

    expect(code).not.toBe(0);
    expect(output).toContain('boardwalk listens on 127.0.0.1 only');
    expect(await tryConnect('127.0.0.1', port)).toBe('ECONNREFUSED');
    // The loopback check runs before the gate's plugin, so a server that will
    // not start opened no store and printed no link (server/plugins/request-gate.ts).
    expect(output).not.toMatch(LINK);
    expect(existsSync(state)).toBe(false);
  });
});

describe('npm run preview with a leftover dist/static/', () => {
  // `litro preview` serves dist/static/ with its own file server whenever that
  // directory exists, and that server ignores NITRO_HOST and listens on every
  // interface. A static build (`litro generate`) leaves one behind. So
  // `npm run preview` starts nitro's entry itself; this proves a planted
  // dist/static/ changes nothing.
  const staticDir = 'dist/static';
  const planted = !existsSync(staticDir);

  afterEach(() => {
    if (planted) rmSync(staticDir, { recursive: true, force: true });
  });

  it('still serves the server-rendered app, on 127.0.0.1 only', async () => {
    if (planted) {
      mkdirSync(staticDir, { recursive: true });
      writeFileSync(`${staticDir}/index.html`, '<h1>planted static page</h1>');
    }
    const lan = lanAddress();
    const port = await freePort();
    const started = startScript('preview', port);

    const body = await waitForPage(port, started, 30_000);
    expect(body).toContain(PAGE_TEXT);
    expect(body).not.toContain('planted static page');

    expect(await tryConnect(lan, port)).toBe('ECONNREFUSED');
  });
});

// The order matters: preview first. `litro dev` empties dist/server/ when it
// starts (nitro prepares its output directory, and dev and build share it), so
// the built server is gone once the dev case has run.
describe.each([
  // The built server: what `roost board` will run.
  { script: 'preview' as const, limitMs: 30_000 },
  // The dev server: one port, Vite inside it. Its first page is slower.
  { script: 'dev' as const, limitMs: 75_000 },
])('npm run $script', ({ script, limitMs }) => {
  it('serves the page on 127.0.0.1 and refuses the LAN address', async () => {
    const lan = lanAddress();
    const port = await freePort();
    const started = startScript(script, port);

    const body = await waitForPage(port, started, limitMs);
    expect(body).toContain(PAGE_TEXT);

    expect(await tryConnect(lan, port)).toBe('ECONNREFUSED');
  });
});

it('forces a fresh dev link even with a live browser', async () => {
  const state = throwawayState();
  const store = Store.open(join(state, 'dev'));
  store.createSession();
  store.close();
  const started = startScript('dev', await freePort(), state, true);
  await expect.poll(() => LINK.test(started.output()), { timeout: 30_000 }).toBe(true);
});

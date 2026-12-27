/**
 * The request gate's rules, its store, and the gate itself in front of a
 * stand-in app (issue #6). scripts/gate-matrix runs the same requests with
 * curl against the built board; this file covers what the matrix cannot reach
 * cheaply: expiry, file modes, header precedence, and each rule on its own.
 */
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, defineEventHandler, toNodeListener } from 'h3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cookieValues, isAllowedHost, isLoopbackPeer, originRefusal } from '../server/gate/policy.js';
import { LINK_TTL_MS, SESSION_IDLE_MS, Store, stateDir } from '../server/gate/store.js';
import { createGate, LINK_PATH, NO_SESSION_PAGE, SECURITY_HEADERS, SESSION_COOKIE } from '../server/gate/gate.js';

const BOARD_TEXT = 'board data the gate must protect';

let dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'boardwalk-gate-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const mode = (path: string) => statSync(path).mode & 0o777;

describe('the rules', () => {
  it.each([
    ['127.0.0.1', true],
    ['127.255.0.9', true],
    ['::1', true],
    ['::ffff:127.0.0.1', true],
    ['10.0.0.5', false],
    ['192.168.1.20', false],
    ['::ffff:10.0.0.5', false],
    ['fe80::1', false],
    ['not an address', false],
    [undefined, false],
  ])('peer %s is loopback: %s', (peer, expected) => {
    expect(isLoopbackPeer(peer)).toBe(expected);
  });

  it.each([
    ['127.0.0.1:4000', true],
    ['localhost:4000', true],
    ['LOCALHOST:4000', true],
    ['[::1]:4000', true],
    ['127.0.0.1', false],
    ['127.0.0.1:4001', false],
    ['evil.example:4000', false],
    ['localhost.evil.example:4000', false],
    ['127.0.0.2:4000', false],
    [undefined, false],
  ])('Host %s is allowed on port 4000: %s', (host, expected) => {
    expect(isAllowedHost(host, 4000)).toBe(expected);
  });

  it('wants the board’s own Origin on a write', () => {
    expect(originRefusal('http://127.0.0.1:4000', 'same-origin', '127.0.0.1:4000')).toBeNull();
    expect(originRefusal('http://127.0.0.1:4000', undefined, '127.0.0.1:4000')).toBeNull();
    expect(originRefusal(undefined, undefined, '127.0.0.1:4000')).toBe('origin-missing');
    expect(originRefusal('http://evil.example', undefined, '127.0.0.1:4000')).toBe('origin-mismatch');
    expect(originRefusal('https://127.0.0.1:4000', undefined, '127.0.0.1:4000')).toBe('origin-mismatch');
    // Another port on the same address is the same site, not the same origin.
    expect(originRefusal('http://127.0.0.1:4000', 'same-site', '127.0.0.1:4000')).toBe('fetch-site-not-same-origin');
    expect(originRefusal('http://127.0.0.1:4000', 'cross-site', '127.0.0.1:4000')).toBe('fetch-site-not-same-origin');
  });

  it('reads every value a Cookie header gives for one name', () => {
    expect(cookieValues(undefined, 'a')).toEqual([]);
    expect(cookieValues('a=1; b=2; a=3', 'a')).toEqual(['1', '3']);
    expect(cookieValues('ab=1; xa=2', 'a')).toEqual([]);
  });
});

describe('the store', () => {
  it('lives under ROOST_EXT_STATE, or data/ in a checkout', () => {
    expect(stateDir({ ROOST_EXT_STATE: '/x/y' }, '/repo')).toBe('/x/y');
    expect(stateDir({}, '/repo')).toBe('/repo/data');
  });

  it('creates its directory 0700 and its file 0600', () => {
    const dir = join(tempDir(), 'state');
    Store.open(dir).close();
    expect(mode(dir)).toBe(0o700);
    expect(mode(join(dir, 'board.db'))).toBe(0o600);
  });

  it('tightens a directory and a file that are too open, as roost’s mkdir -p leaves them', () => {
    const dir = join(tempDir(), 'state');
    mkdirSync(dir, { mode: 0o755 });
    chmodSync(dir, 0o755);
    writeFileSync(join(dir, 'board.db'), '');
    chmodSync(join(dir, 'board.db'), 0o644);
    Store.open(dir).close();
    expect(mode(dir)).toBe(0o700);
    expect(mode(join(dir, 'board.db'))).toBe(0o600);
  });

  it('refuses a store that is a symlink', () => {
    const dir = join(tempDir(), 'state');
    mkdirSync(dir, { mode: 0o700 });
    writeFileSync(join(dir, 'elsewhere.db'), '');
    symlinkSync(join(dir, 'elsewhere.db'), join(dir, 'board.db'));
    expect(() => Store.open(dir)).toThrow(/not a regular file/);
  });

  it('uses a link once, and not after it expires', () => {
    const store = Store.open(join(tempDir(), 'state'));
    const t0 = 1_000_000;
    const a = store.mintLink(t0);
    expect(store.redeemLink(a.token, t0 + 1)).toEqual({ ok: true, access: 'read' });
    expect(store.redeemLink(a.token, t0 + 2)).toEqual({ ok: false, reason: 'link-used' });

    const b = store.mintLink(t0);
    expect(store.redeemLink(b.token, t0 + LINK_TTL_MS + 1)).toEqual({ ok: false, reason: 'link-expired' });
    expect(store.redeemLink('not-a-token', t0)).toEqual({ ok: false, reason: 'link-unknown' });
    store.close();
  });

  it('finds a session by its cookie until it sits idle too long', () => {
    const store = Store.open(join(tempDir(), 'state'));
    const t0 = 1_000_000;
    const s = store.createSession(t0);
    expect(store.findSession([], t0)).toEqual({ ok: false, reason: 'no-session' });
    expect(store.findSession(['nope'], t0)).toEqual({ ok: false, reason: 'unknown-session' });
    // A cookie of the same name from another port comes first; the real one still counts.
    expect(store.findSession(['tossed', s.cookie], t0 + 1)).toEqual({ ok: true, id: s.id });
    expect(store.findSession([s.cookie], t0 + SESSION_IDLE_MS + 2)).toEqual({ ok: false, reason: 'expired-session' });
    store.close();
  });

  it('keeps no cookie, link token or write key in plain text on disk', () => {
    const dir = join(tempDir(), 'state');
    const store = Store.open(dir);
    const link = store.mintLink();
    store.redeemLink(link.token);
    const session = store.createSession(Date.now(), 'write');
    store.audit({ verdict: 'session', reason: 'link-redeemed', sessionId: session.id });
    store.close();
    const bytes = readFileSync(join(dir, 'board.db')).toString('latin1');
    expect(bytes).not.toContain(link.token);
    expect(bytes).not.toContain(session.cookie);
    expect(bytes).not.toContain(session.key!);
    expect(bytes).toContain(session.id);
  });
});

/** A request with exactly the headers given; fetch would add or refuse some. */
function send(
  port: number,
  opts: { method?: string; path?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method: opts.method ?? 'GET',
        path: opts.path ?? '/',
        headers: { host: `127.0.0.1:${port}`, ...opts.headers },
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (d) => (body += d));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

describe('the gate in front of an app', () => {
  let server: Server;
  let port: number;
  let store: Store;
  let cookie: string;

  let clock: number;
  async function start(checksOff = false) {
    clock = Date.now();
    store = Store.open(join(tempDir(), 'state'));
    const app = createApp();
    app.use(createGate(store, { checksOff, writes: true, now: () => clock }));
    // A handler that sets its own caching, the way a route rule or a static
    // file handler would, and passes headers to writeHead, which beat setHeader.
    app.use(
      '/static',
      defineEventHandler((event) => {
        event.node.res.setHeader('cache-control', 'public, max-age=31536000, immutable');
        event.node.res.writeHead(200, { 'Cache-Control': 'max-age=60', 'content-type': 'text/plain' });
        event.node.res.end('static');
      }),
    );
    app.use(defineEventHandler(() => BOARD_TEXT));
    server = createServer(toNodeListener(app));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;

    const link = store.mintLink();
    const res = await send(port, { path: `${LINK_PATH}?token=${link.token}` });
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe('/#read');
    const setCookie = String(res.headers['set-cookie']);
    expect(setCookie).toMatch(new RegExp(`^${SESSION_COOKIE}=[A-Za-z0-9_-]{43};`));
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Strict');
    expect(setCookie).toContain('Path=/');
    cookie = setCookie.split(';')[0];
  }

  beforeEach(() => start());
  afterEach(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    store.close();
  });

  it('downgrades a pending write link on a read-only restart', async () => {
    const link = store.mintLink(clock, 'write');
    await new Promise<void>(done => server.close(() => done()));
    const app = createApp();
    app.use(createGate(store, { writes: false }));
    server = createServer(toNodeListener(app));
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    port = (server.address() as AddressInfo).port;
    const res = await send(port, { path: `${LINK_PATH}?token=${link.token}` });
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe('/#read');
    expect(store.writers()).toEqual([]);
  });

  it('renews the cookie on day 29 and accepts it on day 31, but expires an idle browser', async () => {
    const day = 86_400_000;
    const idle = store.createSession(clock);
    const visit = () => send(port, { headers: { cookie } });
    expect((await visit()).headers['set-cookie']).toBeUndefined();
    clock += 29 * day;
    const renewal = await visit();
    expect(renewal.status).toBe(200);
    expect(String(renewal.headers['set-cookie'])).toContain(cookie + ';');
    expect(String(renewal.headers['set-cookie'])).toContain('Max-Age=2592000');
    expect((await visit()).headers['set-cookie']).toBeUndefined();
    clock += 2 * day;
    expect((await visit()).status).toBe(200);
    expect((await send(port, { headers: { cookie: `${SESSION_COOKIE}=${idle.cookie}` } })).status).toBe(401);
  });

  it('lets a request with the session through', async () => {
    const res = await send(port, { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(res.body).toBe(BOARD_TEXT);
  });

  it('answers a request without one with the no-session page, and no board data', async () => {
    const res = await send(port);
    expect(res.status).toBe(401);
    expect(res.body).toBe(NO_SESSION_PAGE);
    expect(res.body).not.toContain(BOARD_TEXT);
    expect((await send(port, { headers: { cookie: `${SESSION_COOKIE}=forged` } })).status).toBe(401);
  });

  it('refuses another Host, even with the session', async () => {
    expect((await send(port, { headers: { cookie, host: 'evil.example' } })).status).toBe(403);
    expect((await send(port, { headers: { cookie, host: `evil.example:${port}` } })).status).toBe(403);
    expect((await send(port, { headers: { cookie, 'x-forwarded-host': 'evil.example' } })).status).toBe(403);
    expect((await send(port, { headers: { cookie, host: `localhost:${port}` } })).status).toBe(200);
  });

  it('refuses a write from another origin, or with none, before it asks for a session', async () => {
    const post = (headers: Record<string, string>) => send(port, { method: 'POST', headers });
    expect((await post({ origin: 'http://evil.example' })).status).toBe(403);
    expect((await post({ origin: 'http://evil.example', cookie })).status).toBe(403);
    expect((await post({ cookie })).status).toBe(403);
    expect((await post({ origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-site', cookie })).status).toBe(403);
    expect((await post({ origin: `http://127.0.0.1:${port}` })).status).toBe(401);
    expect((await post({ origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin', cookie })).status).toBe(200);
  });

  it('keeps a write link through previews and sends its key only in the fragment', async () => {
    const path = `${LINK_PATH}?token=${store.mintLink(Date.now(), 'write').token}`;
    const previews: Record<string, string>[] = [
      { purpose: 'prefetch' },
      { 'sec-purpose': 'prefetch;prerender' },
      { 'sec-fetch-dest': 'image' },
      { 'user-agent': 'LinkPreview' },
    ];
    for (const headers of previews) {
      expect((await send(port, { path, headers })).status).toBe(403);
    }
    const res = await send(port, { path });
    expect(res.headers.location).toMatch(/^\/#write=[A-Za-z0-9_-]{43}$/);
    const key = String(res.headers.location).split('=')[1];
    expect(res.body + res.headers['set-cookie'] + JSON.stringify(store.auditRows())).not.toContain(key);
    expect((await send(port, { path })).status).toBe(403);
  });

  it('does not use a link up on HEAD, and uses it once on GET', async () => {
    const link = store.mintLink();
    expect((await send(port, { method: 'HEAD', path: `${LINK_PATH}?token=${link.token}` })).status).toBe(405);
    expect((await send(port, { path: `${LINK_PATH}?token=${link.token}` })).status).toBe(303);
    expect((await send(port, { path: `${LINK_PATH}?token=${link.token}` })).status).toBe(403);
    expect((await send(port, { path: LINK_PATH })).status).toBe(403);
  });

  it('puts the security headers on every response, over a handler’s own', async () => {
    for (const res of [
      await send(port, { headers: { cookie } }),
      await send(port),
      await send(port, { headers: { host: 'evil.example' } }),
      await send(port, { path: '/static', headers: { cookie } }),
    ]) {
      for (const [name, value] of Object.entries(SECURITY_HEADERS)) expect(res.headers[name]).toBe(value);
    }
    expect(SECURITY_HEADERS['content-security-policy']).toContain("script-src 'self';");
    expect(SECURITY_HEADERS['content-security-policy']).not.toMatch(/script-src[^;]*unsafe-inline/);
  });

  it('logs refusals and sessions with no cookie value and no query string', async () => {
    await send(port, { path: '/x?token=secret-in-query', headers: { cookie: `${SESSION_COOKIE}=forged-value` } });
    const rows = store.auditRows();
    const text = JSON.stringify(rows);
    expect(rows.some((r) => r.verdict === 'session' && typeof r.session_id === 'string')).toBe(true);
    const refusal = rows.find((r) => r.verdict === 'refuse');
    expect(refusal).toMatchObject({ reason: 'unknown-session', peer: '127.0.0.1', host: `127.0.0.1:${port}`, method: 'GET', path: '/x' });
    expect(text).not.toContain('forged-value');
    expect(text).not.toContain('secret-in-query');
    expect(text).not.toContain(cookie.split('=')[1]);
  });

  it('with its checks off (the matrix control), lets everything through', async () => {
    await new Promise<void>((r) => server.close(() => r()));
    store.close();
    await start(true);
    expect((await send(port)).status).toBe(200);
    expect((await send(port, { headers: { host: 'evil.example' } })).status).toBe(200);
  });
});

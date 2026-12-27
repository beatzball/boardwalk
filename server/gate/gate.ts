/**
 * The request gate: every request to the board is decided here, before
 * anything else sees it, static files included (issue #6).
 *
 * Why loopback alone is not enough: any process on this machine can reach a
 * loopback port, and `curl` can write any `Origin`. An agent in a pane, told
 * to by something it read, could drive a board that trusts loopback. So each
 * request passes, in this order:
 *
 *   1. The peer address, read from the socket, must be loopback. In Phase 1
 *      the board listens on 127.0.0.1 only (server/plugins/loopback-only.ts),
 *      so a request from another machine is refused at the socket and never
 *      gets here. The plan's 426 for plain HTTP from another machine (plan
 *      section 5) belongs to Phase 4, when remote access arrives over TLS;
 *      until then this check is a second wall, and it answers 403.
 *   2. `Host` must be localhost, 127.0.0.1 or [::1] with the board's port, and
 *      so must `X-Forwarded-Host` when a request carries one (litro's action
 *      gate believes it).
 *   3. A request that is not GET or HEAD must come from the board's own
 *      origin. This covers every route, not only litro's actions; litro's own
 *      gate still runs for actions, behind this one.
 *   4. A browser session: a cookie the store knows. Reads need it too.
 *
 * Every response, refusals included, carries the headers in SECURITY_HEADERS.
 * Every refusal, every link printed and every session made writes an audit
 * row (store.ts).
 *
 * DECISION (issue #6, 2026-12-01): a new session is born only through a
 * one-time link printed in the terminal that started the board (option A).
 * A request with no session gets a page saying so, and no board data.
 * Why: the other option, a cookie for the first loopback caller, hands the
 * board to whichever process asks first, and an agent can ask first. An agent
 * in a pane cannot read another pane's terminal except through `roost screen`,
 * which is a question of roost's authority, not the board's. The link is
 * single use, expires after LINK_TTL_MS, and is stored hashed.
 *
 * What this does not stop: a process running as the same user can read and
 * write the store file itself, and so make its own session. The board cannot
 * be safer than that user's account; it only adds no easier way in.
 */
import type { IncomingHttpHeaders, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import { defineEventHandler, type EventHandler, type H3Event } from 'h3';
import { cookieValues, isAllowedHost, isLoopbackPeer, originRefusal, SAFE_METHODS } from './policy.js';
import { LINK_TTL_MS, SESSION_IDLE_MS, type AuditRow, type Store } from './store.js';

/** The session cookie's name. */
export const SESSION_COOKIE = 'boardwalk_session';
// Cookies cross ports on the same host, but these stores have separate sessions.
export const DEV_SESSION_COOKIE = 'boardwalk_dev_session';

/** The path that trades a one-time link token for a session cookie. */
export const LINK_PATH = '/__boardwalk/session';

/**
 * The CSP allows no inline script: `script-src 'self'` and nothing else. The
 * page shell's two scripts are files because the page handler sets
 * `inlineScripts: false` (server/routes/[...].ts) and the client build writes
 * them (vite.config.ts). Under `litro dev` litro keeps them inline, so the
 * browser blocks them there; both are progressive helpers (a polyfill older
 * browsers need and a skip-link fixer), and the page works without them.
 * Inline styles are allowed: Lit writes a `<style>` into every server-rendered
 * shadow root.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * On every response. `no-store` includes the hashed client chunks, which
 * hold no board data: the issue asks for every response, and one rule is
 * easier to check than a list of exceptions. Phase 4 can measure whether the
 * phone needs those chunks cached.
 */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'cache-control': 'no-store',
  'content-security-policy': CSP,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

const PAGE_HEAD =
  '<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8" />' +
  '<meta name="viewport" content="width=device-width, initial-scale=1" />';

/** The answer to a request with no session. It holds no board data. */
export const NO_SESSION_PAGE =
  `${PAGE_HEAD}<title>boardwalk: no session</title></head>\n<body><main>` +
  '<h1>This browser has no board session</h1>' +
  '<p>Open the one-time link printed in the terminal that started the board. ' +
  'The link works once, for a short time. Restart the board with --new-link to print a new one.</p>' +
  '</main></body></html>\n';

/** The answer to a link that is unknown, used or expired. */
export const LINK_REFUSED_PAGE =
  `${PAGE_HEAD}<title>boardwalk: link refused</title></head>\n<body><main>` +
  '<h1>This link does not open the board</h1>' +
  '<p>It was used already, it expired, or it is not one the board printed. ' +
  'Restart the board with --new-link to print a new link.</p>' +
  '</main></body></html>\n';

/**
 * Makes the security headers survive anything later in the request: a route
 * rule, the static file handler, a Node middleware such as Vite's, or the
 * dev server's proxy. Each of those may set its own `Cache-Control`. Node
 * writes every response's head through `writeHead`, called directly or from
 * `write`/`end`, so the headers are set again there, last, and taken out of
 * any headers passed to `writeHead` itself, which would otherwise win.
 */
export function holdSecurityHeaders(res: ServerResponse): void {
  const writeHead = res.writeHead;
  const ours = new Set(Object.keys(SECURITY_HEADERS));
  res.writeHead = function (this: ServerResponse, ...args: unknown[]) {
    const last = args[args.length - 1];
    if (Array.isArray(last)) {
      // The flat form: [name, value, name, value, ...].
      const kept: unknown[] = [];
      for (let i = 0; i + 1 < last.length; i += 2) {
        if (!ours.has(String(last[i]).toLowerCase())) kept.push(last[i], last[i + 1]);
      }
      args[args.length - 1] = kept;
    } else if (last && typeof last === 'object') {
      const kept: OutgoingHttpHeaders = {};
      for (const [name, value] of Object.entries(last as OutgoingHttpHeaders)) {
        if (!ours.has(name.toLowerCase())) kept[name] = value;
      }
      args[args.length - 1] = kept;
    }
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) this.setHeader(name, value);
    return (writeHead as (...a: unknown[]) => ServerResponse).apply(this, args);
  } as ServerResponse['writeHead'];
}

function firstHeader(headers: IncomingHttpHeaders, name: string): string | undefined {
  const value = headers[name];
  return Array.isArray(value) ? value[0] : value;
}

function splitPath(path: string): { pathname: string; query: URLSearchParams } {
  const q = path.indexOf('?');
  return q < 0
    ? { pathname: path, query: new URLSearchParams() }
    : { pathname: path.slice(0, q), query: new URLSearchParams(path.slice(q + 1)) };
}

export interface GateOptions {
  /**
   * The gate matrix's control only (scripts/gate-matrix-test): skip checks 1
   * to 4 so the matrix can prove it fails without them. The built board has
   * no way to set it; see server/plugins/request-gate.ts.
   */
  checksOff?: boolean;
  /** Set at startup. A read-only restart cannot grant a pending write link. */
  writes?: boolean;
  dev?: boolean;
  now?: () => number;
}

/** The session the gate let a request through on, for later handlers. */
export function sessionOf(event: H3Event): string | undefined {
  return event.context.boardwalkSession as string | undefined;
}

export function createGate(store: Store, options: GateOptions = {}): EventHandler {
  const now = options.now ?? Date.now;
  const cookieName = options.dev ? DEV_SESSION_COOKIE : SESSION_COOKIE;
  const sessionCookie = (value: string) =>
    `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(SESSION_IDLE_MS / 1000)}`;

  return defineEventHandler((event) => {
    const req = event.node.req;
    const res = event.node.res;
    holdSecurityHeaders(res);

    const method = (req.method ?? 'GET').toUpperCase();
    const peer = req.socket.remoteAddress;
    const host = firstHeader(req.headers, 'host');
    const { pathname, query } = splitPath(event.path || req.url || '/');
    const facts: Omit<AuditRow, 'verdict' | 'reason'> = { peer, host, method, path: pathname };

    const answer = (status: number, body: string) => {
      res.statusCode = status;
      res.setHeader('content-type', body.startsWith('<!DOCTYPE') ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8');
      return body;
    };
    const refuse = (status: number, reason: string, body: string = `boardwalk: refused (${reason})\n`) => {
      store.audit({ verdict: 'refuse', reason, ...facts }, now());
      return answer(status, body);
    };

    try {
      if (!options.checksOff) {
        if (!isLoopbackPeer(peer)) return refuse(403, 'peer-not-loopback');
        const port = req.socket.localPort ?? -1;
        if (!isAllowedHost(host, port)) return refuse(403, 'host-not-allowed');
        const forwarded = firstHeader(req.headers, 'x-forwarded-host');
        if (forwarded !== undefined && !isAllowedHost(forwarded.split(',')[0]?.trim(), port)) {
          return refuse(403, 'forwarded-host-not-allowed');
        }
        if (!SAFE_METHODS.has(method)) {
          const reason = originRefusal(
            firstHeader(req.headers, 'origin'),
            firstHeader(req.headers, 'sec-fetch-site'),
            host as string,
          );
          if (reason) return refuse(403, reason);
        }
      }

      if (pathname === LINK_PATH) {
        // GET only: a HEAD from a link preview must not use the link up.
        if (method !== 'GET') return refuse(405, 'link-method');
        const preview = [req.headers.purpose, req.headers['sec-purpose'], req.headers['x-purpose'], req.headers['x-moz']];
        const dest = req.headers['sec-fetch-dest'];
        if (preview.some(value => /prefetch|preview|prerender/i.test(String(value))) ||
            (dest && dest !== 'document') || /bot|preview|unfurl/i.test(req.headers['user-agent'] ?? '')) {
          return refuse(403, 'link-preview');
        }
        const token = query.get('token');
        const redeemed = token ? store.redeemLink(token, now()) : ({ ok: false, reason: 'link-unknown' } as const);
        if (!redeemed.ok) return refuse(403, redeemed.reason, LINK_REFUSED_PAGE);
        const session = store.createSession(now(), options.writes ? redeemed.access : 'read');
        store.audit({ verdict: 'session', reason: 'link-redeemed', ...facts, sessionId: session.id }, now());
        res.setHeader('set-cookie', sessionCookie(session.cookie));
        // 303 so the browser's next request is a plain GET of the board, and
        // the token leaves the address bar.
        res.setHeader('location', session.key ? `/#write=${session.key}` : '/#read');
        return answer(303, 'boardwalk: session made\n');
      }

      if (!options.checksOff) {
        const session = store.findSession(cookieValues(firstHeader(req.headers, 'cookie'), cookieName), now());
        if (!session.ok) return refuse(401, session.reason, NO_SESSION_PAGE);
        if (session.renew) res.setHeader('set-cookie', sessionCookie(session.renew));
        event.context.boardwalkSession = session.id;
      }
      // Passed: the next layer (route rules, static files, the router) runs.
      return undefined;
    } catch (err) {
      // Fail closed. A store that cannot be read or written decides nothing.
      console.error('boardwalk: the gate could not decide a request:', err);
      return answer(503, 'boardwalk: the gate could not decide this request\n');
    }
  });
}

/** The one-time link for a board on `port`, as the terminal prints it. */
export function linkUrl(port: number, token: string): string {
  return `http://127.0.0.1:${port}${LINK_PATH}?token=${token}`;
}

/** Mints a link and prints it where the person who started the board will see it. */
export function printLink(store: Store, port: number, writes: boolean, force: boolean, write: (line: string) => void = console.log): void {
  write(writes ? 'boardwalk: writes enabled outside roost.' :
    'boardwalk: read only. For writes, start the built board outside roost with its server configured.');
  if (!force && store.hasSession(writes)) return;
  const { token } = store.mintLink(Date.now(), writes ? 'write' : 'read');
  const minutes = Math.round(LINK_TTL_MS / 60_000);
  write(`boardwalk: open the board with this one-time ${writes ? 'write' : 'read'} link. It works once, for ${minutes} minutes:\n  ${linkUrl(port, token)}`);
}

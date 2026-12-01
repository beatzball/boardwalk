/**
 * The request gate's rules, as plain functions of what a request carries.
 *
 * Nothing here reads a socket or a database, so each rule is tested on its own
 * (test/gate.test.ts) and server/gate/gate.ts only puts them in order. See the
 * header of that file for why the board has a gate at all (issue #6).
 */
import { BlockList, isIP } from 'node:net';

/**
 * Loopback, as issue #6 lists it: 127.0.0.0/8, ::1, and IPv4 loopback mapped
 * into IPv6. Node's BlockList already matches a mapped address against an
 * IPv4 subnet; the mapped subnet is written out anyway so the list reads the
 * same as the issue.
 */
const loopback = new BlockList();
loopback.addSubnet('127.0.0.0', 8, 'ipv4');
loopback.addAddress('::1', 'ipv6');
loopback.addSubnet('::ffff:127.0.0.0', 104, 'ipv6');

/**
 * True when the address the socket reports is loopback. The caller passes
 * `req.socket.remoteAddress`, never a header: any client can write
 * `X-Forwarded-For`, and only the kernel writes the peer address. A socket
 * with no address (already closed, or a Unix socket) is not loopback.
 */
export function isLoopbackPeer(address: string | undefined): boolean {
  if (!address) return false;
  const family = isIP(address);
  if (family === 0) return false;
  return loopback.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

/** The only names the board answers to. */
const LOOPBACK_NAMES = ['localhost', '127.0.0.1', '[::1]'];

/**
 * True when a `Host` value is one of the loopback names with the board's own
 * port. Every other name is refused, even one that resolves to this machine:
 * that is what stops DNS rebinding, where a site points its own name at
 * 127.0.0.1 so the browser treats the board as that site's origin. A `Host`
 * with no port means port 80, which is not the board's, so it is refused too.
 */
export function isAllowedHost(host: string | undefined, port: number): boolean {
  if (!host) return false;
  const value = host.toLowerCase();
  return LOOPBACK_NAMES.some((name) => value === `${name}:${port}`);
}

/** Methods that change nothing. Every other method is checked as a write. */
export const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD']);

/**
 * For a request that is not GET or HEAD: null when its `Origin` is the board
 * itself, or the reason to refuse it. Applied to every such request, not only
 * to litro's actions (plan section 5): litro's own gate covers
 * `/__litro/action/*` and stays in place, and this one covers every other
 * route too, so a POST route added later is never reachable without it.
 *
 * Browsers send `Origin` on every POST, so a missing one is refused, not
 * waved through. `Sec-Fetch-Site`, where the browser sends it, must say
 * `same-origin`: another port on 127.0.0.1 is `same-site`, and that is an
 * origin the board does not trust.
 */
export function originRefusal(
  origin: string | undefined,
  secFetchSite: string | undefined,
  host: string,
): string | null {
  if (!origin) return 'origin-missing';
  if (origin.toLowerCase() !== `http://${host.toLowerCase()}`) return 'origin-mismatch';
  if (secFetchSite !== undefined && secFetchSite !== 'same-origin') return 'fetch-site-not-same-origin';
  return null;
}

/**
 * Every value a `Cookie` header gives for one name, in the order sent. All of
 * them, not the first: cookies are not separated by port, so another server on
 * 127.0.0.1 can set a cookie of the same name, and the browser sends both.
 */
export function cookieValues(header: string | undefined, name: string): string[] {
  if (!header) return [];
  const values: string[] = [];
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) values.push(part.slice(eq + 1).trim());
  }
  return values;
}

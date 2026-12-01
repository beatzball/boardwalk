/**
 * The built server refuses to start unless it will listen on 127.0.0.1.
 *
 * Nitro's node-server entry listens on `NITRO_HOST || HOST`, and with neither
 * set it listens on every interface (measured on nitropack 2.14.0: `*:PORT`).
 * Nitro's own build log suggests starting it that way, `node
 * dist/server/server/index.mjs`, which would put the board on the LAN.
 * Reaching the board means driving every agent on the machine, so it fails
 * closed instead: `npm run preview` sets NITRO_HOST, and so must anything
 * else that starts the build.
 *
 * Nitro runs its plugins before that entry reads the host and calls listen, so
 * a throw here stops the process before any socket opens. It reads the host
 * the way the entry does, NITRO_HOST first.
 *
 * The dev server is not checked here: its listener is the CLI's, not this
 * entry's, and `npm run dev` sets HOST for it. test/serve.test.ts covers both.
 */
export default function loopbackOnly() {
  if (process.dev) return;
  const host = process.env.NITRO_HOST || process.env.HOST;
  if (host !== '127.0.0.1') {
    throw new Error(
      `boardwalk listens on 127.0.0.1 only, and the host is ${host ? `"${host}"` : 'not set (every interface)'}. ` +
        'Start it with `npm run preview`, or set NITRO_HOST=127.0.0.1.',
    );
  }
}

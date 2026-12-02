/**
 * Puts the request gate (server/gate/gate.ts) in front of everything the
 * built server answers, and prints the one-time link that opens a session.
 *
 * Why not a file in server/middleware/: Nitro serves static files from a
 * handler it puts ahead of every middleware (measured on nitropack 2.14.0:
 * `serveStatic` unshifts it onto the handler list), so a middleware would see
 * a page request but never a request for `/_litro/app.js`. h3 runs its layers
 * in the order of `h3App.stack`, and Nitro runs its plugins after that stack
 * is built, so putting the gate at index 0 here puts it ahead of the route
 * rules, the static files and the router.
 *
 * The file name sorts after loopback-only.ts on purpose: Nitro runs plugins in
 * name order, and a server that is about to refuse its host must not open the
 * store or print a link first.
 *
 * Under `litro dev` this does nothing. The dev worker only ever sees the dev
 * server's proxy, over a Unix socket, so it has no peer address to check; the
 * dev gate runs in the dev server itself, ahead of its own static files
 * (nitro.config.ts, `devHandlers`).
 */
import type { NitroApp } from 'nitropack/types';
import { createGate, printLink } from '../gate/gate.js';
import { stateDir, Store } from '../gate/store.js';

/**
 * Replaced at build time by nitro.config.ts: `false` in every build, `true`
 * only in the gate matrix's control build (BOARDWALK_BUILD_GATE_OFF=1), which
 * goes to its own directory. The built board has no switch that turns its
 * gate off; the code path is not in it.
 */
declare const __BOARDWALK_GATE_OFF__: boolean | undefined;

export default function requestGate(nitroApp: NitroApp) {
  if (process.dev) return;

  const checksOff = typeof __BOARDWALK_GATE_OFF__ !== 'undefined' && __BOARDWALK_GATE_OFF__ === true;
  if (checksOff) {
    console.error('boardwalk: THIS BUILD HAS THE GATE CHECKS OFF. It is the gate matrix\'s control and nothing else.');
  }

  const store = Store.open(stateDir());
  nitroApp.h3App.stack.unshift({ route: '', handler: createGate(store, { checksOff }) });

  // The port the node-server entry is about to listen on, read the way it
  // reads it (NITRO_PORT, then PORT, then 3000).
  const port = Number(process.env.NITRO_PORT || process.env.PORT) || 3000;
  printLink(store, port);
}

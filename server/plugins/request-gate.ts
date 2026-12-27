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
 * Under `litro dev` only the session lookup runs here. The dev worker only ever sees the dev
 * server's proxy, over a Unix socket, so it has no peer address to check; the
 * dev gate runs in the dev server itself, ahead of its own static files
 * (nitro.config.ts, `devHandlers`).
 */
import { resolve } from 'node:path';
import { mayWrite } from '../gate/write.js';
import type { NitroApp } from 'nitropack/types';
import { defineEventHandler } from 'h3';
import { cookieValues } from '../gate/policy.js';
import { createGate, printLink, DEV_SESSION_COOKIE } from '../gate/gate.js';
import { stateDir, Store } from '../gate/store.js';

/**
 * Replaced at build time by nitro.config.ts: `false` in every build, `true`
 * only in the gate matrix's control build (BOARDWALK_BUILD_GATE_OFF=1), which
 * goes to its own directory. The built board has no switch that turns its
 * gate off; the code path is not in it.
 */
declare const __BOARDWALK_GATE_OFF__: boolean | undefined;

/** The fleet shares the gate's connection and browser identities. */
export let boardStore: Store | undefined;

// Shared with the driver so a restart inside roost also stops queued writes.
export let boardWrites = false;

export default function requestGate(nitroApp: NitroApp) {
  if (process.dev) {
    boardWrites = process.env.BOARDWALK_DEV_ALLOWED === '1';
    // The front server ran the gate. Its worker has a separate request
    // context, so look the forwarded cookie up again for the viewer.
    const store = Store.open(resolve(stateDir(), 'dev'));
    boardStore = store;
    nitroApp.h3App.stack.unshift({
      route: '',
      handler: defineEventHandler(event => {
        const session = store.findSession(cookieValues(event.node.req.headers.cookie, DEV_SESSION_COOKIE));
        if (session.ok) event.context.boardwalkSession = session.id;
      }),
    });
    nitroApp.hooks.hook('close', () => store.close());
    return;
  }

  const checksOff = typeof __BOARDWALK_GATE_OFF__ !== 'undefined' && __BOARDWALK_GATE_OFF__ === true;
  if (checksOff) {
    console.error('boardwalk: THIS BUILD HAS THE GATE CHECKS OFF. It is the gate matrix\'s control and nothing else.');
  }

  const store = Store.open(stateDir());
  boardStore = store;
  boardWrites = mayWrite(process.env);
  nitroApp.h3App.stack.unshift({ route: '', handler: createGate(store, { checksOff, writes: boardWrites }) });

  // The port the node-server entry is about to listen on, read the way it
  // reads it (NITRO_PORT, then PORT, then 3000).
  const port = Number(process.env.NITRO_PORT || process.env.PORT) || 3000;
  printLink(store, port, boardWrites, process.argv.slice(2).includes('--new-link'));
}

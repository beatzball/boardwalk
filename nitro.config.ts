import { defineNitroConfig } from 'nitropack/config';
import type { Nitro } from 'nitropack';
import { resolve } from 'node:path';
import { ssrPreset, ssgPreset } from '@beatzball/litro/config';
import pagesPlugin from '@beatzball/litro/plugins';
import ssgPlugin from '@beatzball/litro/plugins/ssg';
import actionsPlugin from '@beatzball/litro/plugins/actions';
import { createGate, printLink } from './server/gate/gate.js';
import { stateDir, Store } from './server/gate/store.js';

// LITRO_MODE controls the deployment target at build time:
//   LITRO_MODE=server  litro build     (default — Node.js server)
//   LITRO_MODE=static  litro generate  (SSG — static HTML for CDN)
const mode = process.env.LITRO_MODE ?? 'server';

// The gate matrix's control (scripts/gate-matrix-test) builds the server once
// more with the gate's checks compiled out, to prove the matrix fails without
// them. That build goes to its own directory, never to dist/server/, so it
// cannot be started by mistake as the board. server/plugins/request-gate.ts
// reads the flag.
const gateOff = process.env.BOARDWALK_BUILD_GATE_OFF === '1';

/**
 * The dev server's gate. `litro dev` runs `nitro dev`, whose own server sits
 * in front of a worker: it serves the static directories itself and proxies
 * everything else to the worker over a Unix socket. So the gate has to run
 * here, in that front server, where the socket peer is the browser's and the
 * static files are still behind it; server/plugins/request-gate.ts does the
 * same for the built server. Only under `litro dev`, so that `litro build`
 * opens no store and prints no link.
 */
function devGate() {
  const store = Store.open(stateDir());
  printLink(store, Number(process.env.PORT) || 3000);
  return createGate(store);
}

export default defineNitroConfig({
  ...(mode === 'static' ? ssgPreset() : ssrPreset()),
  ...(gateOff ? { output: { dir: 'dist/gate-off' } } : {}),

  replace: { __BOARDWALK_GATE_OFF__: JSON.stringify(gateOff) },

  // Nitro auto-discovers server/routes/, server/api/, server/middleware/,
  // and server/plugins/ (runtime plugins, auto-loaded at startup).
  srcDir: 'server',

  // publicAssets.dir is resolved relative to srcDir ('server/').
  // Use '../dist/client' (not 'dist/client') to reach <rootDir>/dist/client.
  publicAssets: [
    { dir: '../dist/client', baseURL: '/_litro/' },
    { dir: '../public',      baseURL: '/',        maxAge: 0 },
  ],

  // Must be bundled for edge runtimes (Cloudflare Workers and the like).
  externals: { inline: ['@lit-labs/ssr', '@lit-labs/ssr-client'] },

  // Lit uses legacy experimental decorators.
  esbuild: {
    options: {
      tsconfigRaw: {
        compilerOptions: {
          experimentalDecorators: true,
          useDefineForClassFields: false,
        },
      },
    },
  },

  // Exclude vite-dev.ts from auto-discovery so import('vite') never enters
  // the production module graph. Re-register with env:'dev' so it only runs
  // during development.
  ignore: ['**/middleware/vite-dev.ts'],
  // First in the dev server, ahead of its static files and its worker.
  devHandlers: process.env.LITRO_DEV === 'true' ? [{ route: '/', handler: devGate() }] : [],
  handlers: [
    {
      middleware: true,
      handler: resolve('./server/middleware/vite-dev.ts'),
      env: 'dev',
    },
    {
      route: '/__litro/action/:id',
      method: 'post',
      handler: resolve('./server/stubs/action-handler.ts'),
    },
  ],

  hooks: {
    'build:before': async (nitro: Nitro) => {
      await pagesPlugin(nitro);
      await ssgPlugin(nitro);
      await actionsPlugin(nitro);
    },
  },

  compatibilityDate: '2025-01-01',

  // No caching rules. Every response is `Cache-Control: no-store`, the hashed
  // client chunks included (issue #6); the gate sets it last, over anything a
  // route rule would set (server/gate/gate.ts, SECURITY_HEADERS). The page
  // still loads app.js as app.js?v=<content hash>, so nothing here depends on
  // a cache.
});

import { defineConfig } from 'vitest/config';

// Its own file, not vite.config.ts: that one carries the client build (litro's
// entry and actions plugins, `browser` resolve conditions), and the tests run
// in Node. Vitest reads this file in preference to vite.config.ts.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // The integration and browser suites need a roost and the canary
    // (scripts/with-canary); they have their own commands. The harness's own
    // planted runs are started by the integration suite.
    exclude: ['test/integration/**', 'test/browser/**', 'test/planted/**', 'node_modules/**'],
    environment: 'node',
    // test/serve.test.ts starts real servers, and a dev server's first page
    // waits for Vite to warm up. The waits inside that file have their own,
    // shorter limits that say what they were waiting for.
    testTimeout: 90_000,
    hookTimeout: 90_000,
  },
});

import { defineConfig } from 'vitest/config';

// Planted runs. test/integration/canary.test.ts and teardown.test.ts start
// vitest with this config on one file under test/planted/, as a child
// process, and check what the run as a whole does: that a planted leak fails
// it, or that killing it leaves nothing behind. These files are never part of
// a normal run; `*.planted.ts` matches no other config.
export default defineConfig({
  test: {
    include: ['test/planted/**/*.planted.ts'],
    environment: 'node',
    testTimeout: 600_000,
    hookTimeout: 60_000,
  },
});

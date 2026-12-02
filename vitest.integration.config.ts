import { defineConfig } from 'vitest/config';

// The integration suite: real throwaway roost servers and fake agents
// (test/lib/roost-server.ts). Run it with `npm run test:integration`, which
// goes through scripts/with-canary; the harness refuses to start without it.
export default defineConfig({
  test: {
    include: ['test/integration/**/*.test.ts'],
    environment: 'node',
    // One file at a time. Each file starts its own tmux server and its own
    // processes, and teardown.test.ts counts processes by their run
    // directory; files in parallel would only make a slow runner slower.
    fileParallelism: false,
    // Ceilings for a broken run, not estimates of a healthy one: every wait
    // inside has its own limit that says what it waited for.
    testTimeout: 120_000,
    hookTimeout: 60_000,
  },
});

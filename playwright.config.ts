import { defineConfig, devices } from '@playwright/test';

// The browser is the toolchain, not the code under test, so it gets homes of
// its own in the run's scratch folder (scripts/with-canary), not the canary.
// Chromium on Linux writes a font cache to $XDG_CACHE_HOME and keeps a
// certificate store under $HOME; under the canary, each would fail the run
// though no test of ours wrote anything.
const scratch = process.env.BOARDWALK_SCRATCH;
const browserEnv = scratch
  ? {
      ...process.env,
      HOME: `${scratch}/browser/home`,
      XDG_CACHE_HOME: `${scratch}/browser/cache`,
      XDG_CONFIG_HOME: `${scratch}/browser/config`,
      XDG_DATA_HOME: `${scratch}/browser/data`,
    }
  : undefined;

// The browser suite: `npm run test:browser`, which builds, then runs this
// under scripts/with-canary. Each worker starts its own throwaway roost
// server and a built board pointed at it (test/browser/fixtures.ts), so there
// is no `webServer` here.
export default defineConfig({
  testDir: 'test/browser',
  testMatch: '**/*.spec.ts',
  // One worker: one roost server and one board at a time. The suite is small,
  // and a CI runner is small too.
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: { trace: 'retain-on-failure', launchOptions: { env: browserEnv } },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});

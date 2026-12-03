import { join } from 'node:path';
import { defineConfig } from '@playwright/test';
import browserConfig from '../playwright.config.js';

export default defineConfig(browserConfig, {
  testDir: '../test',
  testMatch: process.env.BOARDWALK_CAPTURE_VIEW === 'board' ? 'board-capture.ts' : 'map-capture.ts',
  outputDir: join(process.env.BOARDWALK_SCRATCH!, 'capture-test-results'),
  timeout: 300_000,
  reporter: 'list',
  use: { trace: 'off' },
});

/**
 * Planted for canary.test.ts: a test that writes to its home, as a test that
 * forgot the harness would write to the real one. The test itself passes;
 * scripts/with-canary must fail the run.
 */
import { writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { it } from 'vitest';
import { plantedOnly } from './guard.js';

it('writes a file to HOME', () => {
  plantedOnly();
  writeFileSync(path.join(homedir(), 'planted-leak.txt'), 'this file must make the run fail\n');
});

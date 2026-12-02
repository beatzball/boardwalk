/**
 * Planted for canary.test.ts: a test that reaches the real pane records by
 * their path, without asking HOME, and leaves the run's token there. The
 * test passes; scripts/with-canary must fail the run.
 *
 * canary.test.ts runs this with HOME set to a temp directory, which the
 * wrapper then takes for the real home, so nothing here touches the real one.
 * It refuses to run if that is not so.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { it } from 'vitest';
import { plantedOnly } from './guard.js';

it('writes the run token into the pane records under the real home', () => {
  plantedOnly();
  const realHome = process.env.BOARDWALK_REAL_HOME ?? '';
  if (!/^(\/private)?\/(tmp|var\/folders)\//.test(realHome)) {
    throw new Error(`refusing: the "real home" here must be a temp directory, not ${realHome}`);
  }
  const dir = path.join(realHome, '.local/state/roost/panes');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'planted.txt'), `session ${process.env.BOARDWALK_RUN_TOKEN}\n`);
});

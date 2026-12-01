/**
 * The canary itself is tested: a run whose test writes to the real home must
 * fail, even though the test passes.
 *
 * Each case runs scripts/with-canary around a whole vitest run of one planted
 * file, as `npm run test:integration` does. HOME is set to a fresh temp
 * directory for that run, and the XDG and harness variables are cleared, so
 * the wrapper takes the temp directory for the real home: a planted leak
 * lands there, never in the real one.
 *
 * - clean.planted.ts is the control. It starts a server and an agent the way
 *   real tests do, and the run must pass. Without it, the two failures below
 *   could be the canary failing every run.
 * - writes-home.planted.ts writes to HOME. The canary must catch it.
 * - writes-token.planted.ts writes the run's token into the pane records
 *   under the real home by path, not through HOME. The token search must
 *   catch it.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { run } from '../lib/roost-server.js';

const VITEST = path.resolve('node_modules/.bin/vitest');
const WRAPPER = path.resolve('scripts/with-canary');
// Under /tmp, as the wrapper's own temp directories are. writes-token checks
// that its "real home" is a temp directory before it writes there.
const fakeRealHome = mkdtempSync('/tmp/bw-fakehome-');

afterAll(() => {
  rmSync(fakeRealHome, { recursive: true, force: true });
});

function plantedRun(file: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: fakeRealHome, BOARDWALK_PLANTED: '1' };
  // What the outer wrapper set for this run is cleared, so the inner one
  // derives every real place from HOME, as on a developer's machine.
  for (const k of [
    'XDG_CONFIG_HOME',
    'XDG_STATE_HOME',
    'XDG_DATA_HOME',
    'XDG_CACHE_HOME',
    'CLAUDE_CONFIG_DIR',
    'CLAUDE_SETTINGS',
    'CODEX_HOME',
    'COPILOT_HOME',
    'PI_CODING_AGENT_DIR',
    'OPENCODE_CONFIG_DIR',
    'ROOST_RECORD_DIR',
    'ROOST_SHAPE_DIR',
    'BOARDWALK_CANARY',
    'BOARDWALK_RUN_TOKEN',
    'BOARDWALK_REAL_HOME',
  ]) {
    delete env[k];
  }
  return run(WRAPPER, [VITEST, 'run', '--config', 'vitest.planted.config.ts', `test/planted/${file}`], {
    env,
    timeoutMs: 110_000,
  });
}

describe('scripts/with-canary', () => {
  it('passes a run that writes nothing outside its sandbox (the control)', async () => {
    const r = await plantedRun('clean.planted.ts');
    expect(r.stdout + r.stderr).not.toContain('with-canary:');
    expect(r.code).toBe(0);
  });

  it('fails a run whose test writes to HOME, though the test passes', async () => {
    const r = await plantedRun('writes-home.planted.ts');
    expect(r.stdout).toMatch(/1 passed/);
    expect(r.stderr).toMatch(/with-canary: the run wrote where only the real home would be/);
    expect(r.stderr).toMatch(/\/canary\/home\/planted-leak\.txt/);
    expect(r.code).toBe(1);
  });

  it('fails a run whose test leaves its token in the real pane records', async () => {
    const r = await plantedRun('writes-token.planted.ts');
    expect(r.stdout).toMatch(/1 passed/);
    expect(r.stderr).toContain(`${fakeRealHome}/.local/state/roost/panes/planted.txt`);
    expect(r.code).toBe(1);
  });
});

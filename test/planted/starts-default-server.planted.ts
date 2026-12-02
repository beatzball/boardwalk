/**
 * Planted for canary.test.ts: a test that starts a tmux server where a bare
 * `roost` or `tmux -L roost` would, outside the harness, and leaves it
 * running. The test passes; scripts/with-canary must end that server and
 * fail the run. It writes the socket path to BOARDWALK_PLANTED_READY so
 * canary.test.ts can check the server is gone afterwards.
 *
 * Started by its socket path (`-S`) under the run's own TMUX_TMPDIR, which is
 * the socket `-L roost` resolves to there; nothing here runs `-L`.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { it } from 'vitest';
import { plantedOnly } from './guard.js';

it('starts a server on the default socket and leaves it', () => {
  plantedOnly();
  const tmpdir = process.env.TMUX_TMPDIR ?? '';
  if (!/^(\/private)?\/tmp\/bwc-/.test(tmpdir)) throw new Error(`refusing: TMUX_TMPDIR is not a run folder: ${tmpdir}`);
  const socket = path.join(tmpdir, `tmux-${process.getuid?.() ?? 0}`, 'roost');
  mkdirSync(path.dirname(socket), { recursive: true, mode: 0o700 });
  const r = spawnSync('tmux', ['-S', socket, '-f', '/dev/null', 'new-session', '-d', 'sleep 600'], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`tmux failed: ${r.stderr}`);
  writeFileSync(process.env.BOARDWALK_PLANTED_READY ?? '', socket);
});

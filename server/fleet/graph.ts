import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { readReply } from './reply.js';
import { runChild, TIMEOUTS } from './run.js';
import { roostTarget } from './target.js';

export interface TurnAddress {
  server: string;
  pane: string;
  turn: number;
  startedAt: number | null;
}

function recordRoot(env: NodeJS.ProcessEnv): string | null {
  const root = env.ROOST_RECORD_DIR ?? (
    isAbsolute(env.XDG_STATE_HOME ?? '') ? join(env.XDG_STATE_HOME!, 'roost/panes') :
      isAbsolute(env.HOME ?? '') ? join(env.HOME!, '.local/state/roost/panes') : ''
  );
  return isAbsolute(root) && root.replace(/\/+$/, '') ? root : null;
}

/**
 * roost 0.16.0 saves .sent_by before a reply exists, but `read --turn`
 * requires the reply file. Read only the recorded sender field during that
 * gap. The boot and pane come from the event, never from a browser or label.
 */
export async function readTurnSender(
  address: TurnAddress, signal: AbortSignal, env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  const { server, pane, turn, startedAt } = address;
  if (!/^\d+-\d+$/.test(server) || !/^%\d+$/.test(pane) || !Number.isSafeInteger(turn) || turn < 1) return null;
  const found = roostTarget(env);
  if (!found.ok || signal.aborted) return null;

  // A numeric-target CLI read after a reboot could fetch another pane's data.
  // Pin the boot before/after the command. Pending records are scoped by
  // boot in their path, and never trust a reply from the other boot.
  const { target } = found;
  const boot = async () => {
    const r = await runChild('tmux', [target.flag, target.socket, 'display-message', '-p', '#{start_time}-#{pid}'], {
      env, timeoutMs: TIMEOUTS.options,
    });
    return r.outcome === 'ok' && r.stdout.trim() === server;
  };
  if (!await boot() || signal.aborted) return null;
  const result = await readReply(target, pane, { turn });
  if (result.ok) {
    const reply = result.reply;
    return reply.turn === turn && reply.pane === pane && await boot() ? reply.sentBy : null;
  }

  const root = recordRoot(env);
  if (!root || startedAt === null || signal.aborted) return null;
  const end = Date.now() + 2_000;
  do {
    if (signal.aborted) return null;
    const label = await pendingSender(root, address);
    if (label !== null) return label;
    // The working event can reach the reader before send has stored the
    // label. Wait briefly for that file, without repeating the roost command.
    try { await wait(80, undefined, { signal }); } catch { return null; }
  } while (Date.now() < end);
  return null;
}

async function pendingSender(root: string, { server, pane, turn, startedAt }: TurnAddress): Promise<string | null> {
  try {
    const base = await realpath(root);
    const field = join(server, pane.slice(1), 'replies', `${String(turn).padStart(6, '0')}.sent_by`);
    const path = await realpath(join(base, field));
    if (relative(base, path) !== field) return null;
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.mtimeMs < startedAt! || stat.size > 64) return null;
      const bytes = Buffer.alloc(65);
      const { bytesRead } = await file.read(bytes);
      const label = bytes.toString('utf8', 0, bytesRead);
      return bytesRead <= 64 && /^[^\s\x00-\x1f\x7f]+$/u.test(label) ? label : null;
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}

export async function readFanoutOwners(env: NodeJS.ProcessEnv = process.env): Promise<Map<string, string> | null> {
  const found = roostTarget(env);
  if (!found.ok) return null;
  const r = await runChild(found.target.roost, ['fanout', 'list', '--json'], { env, timeoutMs: TIMEOUTS.status });
  if (r.outcome !== 'ok') return null;
  try {
    const rows: unknown = JSON.parse(r.stdout);
    if (!Array.isArray(rows)) return null;
    const owners = new Map<string, string>();
    for (const row of rows) {
      if (row && typeof row.fanout === 'string' && typeof row.by === 'string' && row.by) owners.set(row.fanout, row.by);
    }
    return owners;
  } catch {
    return null;
  }
}

/**
 * Planted for teardown.test.ts: start a server and one working agent, say
 * where everything is, then wait to be killed.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { it } from 'vitest';
import { startRoostServer } from '../lib/roost-server.js';
import { plantedOnly } from './guard.js';

it('holds a server until it is killed', async () => {
  plantedOnly();
  const server = await startRoostServer();
  const agent = await server.spawnAgent({ name: 'held' });
  await agent.working();
  const panes = await server.tmux(['list-panes', '-a', '-F', '#{pane_pid}']);
  const info = {
    dir: server.dir,
    socket: server.socket,
    serverPid: Number((await server.tmux(['display-message', '-p', '#{pid}'])).stdout.trim()),
    panePids: panes.stdout.trim().split('\n').map(Number),
    // The agent itself, a child of its pane's shell.
    agentPid: Number(readFileSync(path.join(agent.dir, 'pid'), 'utf8')),
    worker: process.pid,
  };
  writeFileSync(process.env.BOARDWALK_PLANTED_READY ?? '', JSON.stringify(info));
  await new Promise(() => {});
});

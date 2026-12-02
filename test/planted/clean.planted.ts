/**
 * Planted control for canary.test.ts: a run that uses the harness the way a
 * real test does and writes nowhere it should not. It must pass, so a
 * failure of the two leaking files is theirs, not the canary's.
 */
import { it } from 'vitest';
import { startRoostServer } from '../lib/roost-server.js';
import { plantedOnly } from './guard.js';

it('runs an agent and writes nothing outside its sandbox', async () => {
  plantedOnly();
  const server = await startRoostServer();
  try {
    const agent = await server.spawnAgent({ name: 'clean' });
    await agent.working();
    await agent.done('Nothing leaked.');
    await agent.transcriptAppend('claude-turn-done.jsonl');
  } finally {
    await server.stop();
  }
});

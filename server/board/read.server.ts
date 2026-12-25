import { defineAction } from '@beatzball/litro/actions';
import { sessionOf } from '../gate/gate.js';
import { cardSource } from './source.js';

// Only an explicit null means all. A malformed key must never clear the board.
export const markRead = defineAction({
  handler: async (input: unknown, { event }) => {
    const session = event && sessionOf(event);
    const key = (input as { key?: unknown } | null)?.key;
    if (!session || (key !== null && (typeof key !== 'string' || !key || key.length > 300))) return false;
    const source = cardSource();
    await source.ready();
    if (!source.markRead) return false;
    source.markRead(session, key);
    return true;
  },
});

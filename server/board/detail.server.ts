/**
 * The card detail's two reads, as litro Server Actions (issue #8). Every
 * export of a `.server.ts` file is a public endpoint, so this file exports
 * only these two.
 *
 * - `cardDetail({ key })`: the newest page of a card's conversation, with
 *   roost's reply. The page calls it again each time the feed says the
 *   card's conversation may have moved on.
 * - `earlierMessages({ key, before, conversation })`: the page of messages
 *   before a cursor in the transcript the page shows, for "Show earlier
 *   messages".
 *
 * The request gate (server/gate/gate.ts) has already checked the peer, the
 * host, the origin and the browser session before either runs. The input is
 * checked here too: a key only selects one of the board's own cards, a
 * cursor is a whole number, and a conversation is only compared with the
 * card's own. None reaches a path or a command.
 */
import { defineAction } from '@beatzball/litro/actions';
import type { CardDetail, EarlierPage } from '../../board/detail.js';
import { failedDetail } from '../../board/page-detail.js';
import { detailDeps } from './detail-deps.js';
import { readCardDetail, readEarlier, UNKNOWN_CARD } from './detail.js';
import { cardSource, MODEL } from './source.js';

/** Longer than any key the board makes (card spec, section 4). */
const KEY_MAX = 300;
/** Longer than any conversation name the server gives (server/board/detail.ts, conversationOf). */
const CONVERSATION_MAX = 64;

function keyOf(input: unknown): string | null {
  const key = (input as { key?: unknown } | null)?.key;
  return typeof key === 'string' && key.length > 0 && key.length <= KEY_MAX ? key : null;
}

export const cardDetail = defineAction({
  handler: async (input: unknown): Promise<CardDetail> => {
    const key = keyOf(input);
    if (key === null) return failedDetail('', 'The page asked for a card without a name.');
    const source = cardSource();
    await source.ready();
    return readCardDetail(source, key, MODEL, detailDeps());
  },
});

export const earlierMessages = defineAction({
  handler: async (input: unknown): Promise<EarlierPage> => {
    const key = keyOf(input);
    const { before, conversation } = (input as { before?: unknown; conversation?: unknown } | null) ?? {};
    const named = conversation === null || (typeof conversation === 'string' && conversation.length <= CONVERSATION_MAX);
    if (key === null || typeof before !== 'number' || !Number.isSafeInteger(before) || before < 0 || !named) {
      return { conversation: null, messages: [], before: null, notes: [UNKNOWN_CARD] };
    }
    const source = cardSource();
    await source.ready();
    return readEarlier(source, key, before, conversation as string | null, detailDeps());
  },
});

/**
 * The board's live feed, as one streaming litro Server Action (card spec,
 * section 10). Every export of a `.server.ts` file is a public endpoint, so
 * this file exports only the feed.
 *
 * The page calls it with no input. It answers NDJSON: litro's framing, one
 * line per value, and each value is one feed line as a JSON string
 * (server/board/feed.ts says why a string).
 *
 * The request gate (server/gate/gate.ts) has already checked the peer, the
 * host, the origin and the browser session before this runs. The session it
 * found is the viewer, for the fields that differ per browser.
 */
import { defineAction } from '@beatzball/litro/actions';
import { sessionOf } from '../gate/gate.js';
import { FeedStream } from './feed.js';
import { cardSource, MODEL } from './source.js';

export const boardFeed = defineAction({
  handler: (_input: unknown, { event }) => {
    const feed = new FeedStream(cardSource(), { session: event ? (sessionOf(event) ?? null) : null }, { model: MODEL });
    // h3 pipes the stream into the response and never cancels it when the
    // browser goes away: writes to a closed socket fail without a word, so
    // the feed would beat into nothing forever, still subscribed (measured on
    // h3 1.15.11, sendStream). The socket's close ends it instead.
    event?.node.res.once('close', () => feed.close());
    return feed;
  },
});

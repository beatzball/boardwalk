/**
 * Wires the feed (board/feed-client.ts) to the browser: the fetch that opens
 * the stream, the tab's visibility, and one feed for the whole page.
 *
 * One feed, shared, because on load litro's router renders a second
 * `page-home` beside the server's and removes the server's a few
 * milliseconds later (#27). Each element joins the one feed and leaves it,
 * so the page opens one stream, not two, and the feed closes only when no
 * board is on the page.
 *
 * While the tab is hidden the stream is closed; when it shows again a new
 * one opens and its `hello` brings the board up to date (spec section 10).
 */
import { actionUrl } from '@beatzball/litro/actions/client';
import { createStreamDecoder, serializeValue } from '@beatzball/litro/stream';
import { boardFeed } from '../server/board/feed.server.js';
import type { PageBoard } from './card.js';
import { BoardFeed, type FeedDeps } from './feed-client.js';

/**
 * Opens the feed's action and yields each line's text. litro frames each
 * value as one NDJSON line; the value is a feed line as a JSON string
 * (server/board/feed.ts). Anything else ends the stream with an error, which
 * the feed counts as a drop.
 */
async function* openFeed(signal: AbortSignal): AsyncIterable<string> {
  const res = await fetch(actionUrl(boardFeed), {
    method: 'POST',
    // litro's action gate wants this header; the board's gate checks Origin.
    headers: { 'content-type': 'application/json', 'x-litro-action': '1' },
    body: serializeValue([]),
    cache: 'no-store',
    signal,
  });
  const type = res.headers.get('content-type') ?? '';
  if (!res.ok || !type.includes('application/x-ndjson') || !res.body) {
    throw new Error(`the feed answered ${res.status} ${type}`);
  }
  const decode = createStreamDecoder();
  const reader = res.body.getReader();
  const text = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += text.decode(value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf('\n')) !== -1) {
        const raw = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (!raw.trim()) continue;
        const chunk = decode(raw);
        if (chunk.kind === 'done') return;
        if (chunk.kind === 'error') throw new Error(String(chunk.payload?.message ?? 'the feed failed'));
        if (typeof chunk.value !== 'string') throw new Error('the feed sent a line that is not text');
        yield chunk.value;
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

const RELOAD_KEY = 'boardwalk:reloaded-at';
/** A second reload within this time is refused, so a page cannot reload forever. */
const RELOAD_GAP_MS = 30_000;

function reloadOnce(): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0);
    if (Date.now() - last < RELOAD_GAP_MS) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    // No storage: reload anyway. A loop needs a server that changes its
    // model on every request, which this board does not do.
  }
  location.reload();
  return true;
}

const browserDeps: FeedDeps = {
  open: openFeed,
  now: () => Date.now(),
  random: () => Math.random(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  reload: reloadOnce,
};

let shared: { feed: BoardFeed; members: number; onVisibility: () => void } | null = null;

export interface Membership {
  feed: BoardFeed;
  leave(): void;
}

/**
 * Joins the page's feed, starting it from `seed` (the board the server
 * rendered) when it is the first to join. `onChange` runs on every change.
 */
export function joinFeed(seed: PageBoard, onChange: () => void): Membership {
  if (!shared) {
    const feed = new BoardFeed(seed, browserDeps);
    const onVisibility = () => (document.visibilityState === 'hidden' ? feed.stop() : feed.start());
    document.addEventListener('visibilitychange', onVisibility);
    shared = { feed, members: 0, onVisibility };
    if (document.visibilityState !== 'hidden') feed.start();
  }
  const mine = shared;
  mine.members++;
  const unsubscribe = mine.feed.subscribe(onChange);
  let left = false;
  return {
    feed: mine.feed,
    leave() {
      if (left) return;
      left = true;
      unsubscribe();
      mine.members--;
      if (mine.members === 0 && shared === mine) {
        document.removeEventListener('visibilitychange', mine.onVisibility);
        mine.feed.stop();
        shared = null;
      }
    },
  };
}

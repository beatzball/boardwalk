/**
 * The board a page load renders from, and how it travels in the page.
 *
 * Two jobs, both about the boundary between the server and the page module:
 *
 * 1. **Where the page gets its board.** The page module is bundled for the
 *    browser too, so it must not import the server's card source. A server
 *    plugin hands this module a loader (`setBoardLoader`,
 *    server/plugins/serve-board.ts); the page's `definePageData` calls
 *    `loadPageBoard`, which uses it. In the browser no loader is set and
 *    nothing calls it.
 *
 * 2. **How the board is written into the page.** litro writes page data into
 *    `<script type="application/json">` with `JSON.stringify`, and escapes
 *    only `</script`. Chat text is in a card, and a reply that holds
 *    `<!--<script` puts the HTML parser into a state where the real
 *    `</script>` no longer ends that element, so the rest of the page is
 *    swallowed and nothing is drawn. So the board goes in as one JSON string
 *    with every `<` written `<`: no `<` from a card reaches the HTML, and
 *    `JSON.parse` gives the text back unchanged.
 */
import type { H3Event } from 'h3';
import type { PageBoard } from './card.js';

/** The page data: the board, as JSON with no `<` in it. */
export interface PageData {
  board: string;
}

export function encodePageBoard(board: PageBoard): PageData {
  return { board: JSON.stringify(board).replace(/</g, '\\u003c') };
}

/** The board from page data, or null when the data is not a board. */
export function decodePageBoard(data: unknown): PageBoard | null {
  const text = (data as Partial<PageData> | null)?.board;
  if (typeof text !== 'string') return null;
  try {
    const board = JSON.parse(text) as PageBoard;
    if (!board || !Array.isArray(board.cards) || !Array.isArray(board.warnings)) return null;
    return board;
  } catch {
    return null;
  }
}

export type BoardLoader = (event: H3Event) => Promise<PageBoard>;

let loader: BoardLoader | null = null;

/** Called once by the server plugin; `null` in a test to take it away. */
export function setBoardLoader(next: BoardLoader | null): void {
  loader = next;
}

/**
 * The board for this request, ready for the page. It never throws: a board
 * that cannot be read still renders, empty, with a warning that says why
 * (issue #7: "the rest of the board still renders"). `model` is empty then,
 * which tells the page not to reload when the feed's `hello` names one.
 */
export async function loadPageBoard(event: H3Event): Promise<PageData> {
  if (!loader) {
    return encodePageBoard({
      model: '',
      at: Date.now(),
      cards: [],
      warnings: [{ code: 'read-failed', text: 'The board server has no card source.' }],
    });
  }
  try {
    return encodePageBoard(await loader(event));
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    return encodePageBoard({
      model: '',
      at: Date.now(),
      cards: [],
      warnings: [{ code: 'read-failed', text: `The board could not be read: ${why}` }],
    });
  }
}

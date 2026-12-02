/**
 * The card detail a page load renders from, and how it travels in the page.
 *
 * The same two jobs as board/page-board.ts, for the detail page:
 *
 * 1. **Where the page gets its detail.** The page module is bundled for the
 *    browser too, so it must not import the server's reader. A server plugin
 *    hands this module a loader (`setDetailLoader`,
 *    server/plugins/serve-board.ts).
 * 2. **How the detail is written into the page.** A conversation will hold
 *    `<!--<script` sooner or later, which would swallow the rest of the page
 *    (litro #328; page-board.ts says how). So the detail goes in as one JSON
 *    string with every `<` written `<`.
 */
import type { H3Event } from 'h3';
import type { CardDetail } from './detail.js';

/** The page data: the detail, as JSON with no `<` in it. */
export interface PageDetailData {
  detail: string;
}

export function encodePageDetail(detail: CardDetail): PageDetailData {
  return { detail: JSON.stringify(detail).replace(/</g, '\\u003c') };
}

/** The detail from page data, or null when the data is not a detail. */
export function decodePageDetail(data: unknown): CardDetail | null {
  const text = (data as Partial<PageDetailData> | null)?.detail;
  if (typeof text !== 'string') return null;
  try {
    const detail = JSON.parse(text) as CardDetail;
    if (!detail || typeof detail.key !== 'string' || !Array.isArray(detail.messages) || !Array.isArray(detail.notes)) {
      return null;
    }
    return detail;
  } catch {
    return null;
  }
}

export type DetailLoader = (event: H3Event, key: string) => Promise<CardDetail>;

let loader: DetailLoader | null = null;

/** Called once by the server plugin; `null` in a test to take it away. */
export function setDetailLoader(next: DetailLoader | null): void {
  loader = next;
}

/** A detail that says, in words, that it could not be read. */
export function failedDetail(key: string, text: string): CardDetail {
  return {
    key,
    model: '',
    at: Date.now(),
    card: null,
    status: 'unknown',
    conversation: null,
    messages: [],
    before: null,
    notes: [],
    other: null,
    warnings: [{ code: 'read-failed', text }],
  };
}

/** The route's `key`, decoded; the raw text when it does not decode. */
export function keyFromParam(param: unknown): string {
  const raw = typeof param === 'string' ? param : '';
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * The detail for this request, ready for the page. It never throws: a
 * detail that cannot be read still renders, with a warning that says why.
 */
export async function loadPageDetail(event: H3Event, key: string): Promise<PageDetailData> {
  if (!loader) return encodePageDetail(failedDetail(key, 'The board server has no card source.'));
  try {
    return encodePageDetail(await loader(event, key));
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    return encodePageDetail(failedDetail(key, `The conversation could not be read: ${why}`));
  }
}

/**
 * The board by tmux session (issue #81): which session a card is in, the
 * sessions on the board with their counts, and the page's filter, which
 * shows some sessions and hides the rest, and can group each column's cards
 * by session.
 *
 * The filter is the page's alone. The feed keeps every card, and the store
 * keeps nothing (AGENTS.md section 8): the filter lives in the URL, so a
 * filtered view can be bookmarked, and in the browser's local storage, so a
 * plain visit to the board comes back to it.
 *
 * Pure functions, so the server's render and the page's render agree, and
 * each rule is a unit test (test/board-sessions.test.ts).
 */
import type { Card } from './card.js';

/**
 * The key of the sessions outside roost, and of a roost card whose session
 * is not known (a died card the board never read, server/board/build.ts).
 * tmux does not allow `:` in a session name, so neither can be a real one.
 */
export const OUTSIDE_SESSION = ':outside';
export const NO_SESSION = ':none';

/** The session a card is in, as a key. */
export function sessionOf(card: Card): string {
  if (card.origin === 'outside') return OUTSIDE_SESSION;
  return card.pane?.session || card.order[0] || NO_SESSION;
}

/** What the page calls a session. */
export function sessionLabel(key: string): string {
  if (key === OUTSIDE_SESSION) return 'Outside roost';
  if (key === NO_SESSION) return 'No session';
  return key;
}

/** Does this card need the person? The same rule as the board's summary: ATTENTION or WAITING. */
export function needsYou(card: Card): boolean {
  return card.column === 'attention' || card.column === 'waiting';
}

export interface SessionCount {
  key: string;
  label: string;
  /** Cards in the session. */
  cards: number;
  /** Of those, how many need you. */
  needYou: number;
}

/**
 * roost's order for sessions, the order cards sort in (board/columns.ts): a
 * roost card with no session name first (its name sorts as ''), then the
 * sessions by name, then the sessions outside roost.
 */
export function compareSessions(a: string, b: string): number {
  const rank = (key: string) => (key === NO_SESSION ? 0 : key === OUTSIDE_SESSION ? 2 : 1);
  return rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0);
}

/**
 * Every session on the board, in roost's order, each with its counts. A
 * session the filter names but the board does not have is listed too, with
 * no cards, so it can still be turned off.
 */
export function sessionsOf(cards: Iterable<Card>, also: Iterable<string> = []): SessionCount[] {
  const by = new Map<string, SessionCount>();
  const add = (key: string) => {
    let s = by.get(key);
    if (!s) by.set(key, (s = { key, label: sessionLabel(key), cards: 0, needYou: 0 }));
    return s;
  };
  for (const card of cards) {
    const s = add(sessionOf(card));
    s.cards += 1;
    if (needsYou(card)) s.needYou += 1;
  }
  for (const key of also) add(key);
  return [...by.values()].sort((a, b) => compareSessions(a.key, b.key));
}

export interface SessionFilter {
  /**
   * The sessions shown, as keys; null shows every session. An empty list
   * is not every session: it shows none (PR #90 review), and the board
   * says so.
   */
  only: string[] | null;
  /** Group each column's cards under a heading per session. */
  grouped: boolean;
}

export const NO_FILTER: SessionFilter = { only: null, grouped: false };

/** Is this card shown under the filter? */
export function shows(filter: SessionFilter, card: Card): boolean {
  return sessionShown(filter, sessionOf(card));
}

/**
 * The filter after a click on a session's chip, which shows or hides that
 * one session (issue #81). `onBoard` is every session the board has now.
 * When the sessions shown come to be all of them, the filter goes back to
 * showing every session, and the address is the plain board again. Hiding
 * the last one shown hides it: the board then shows no session, and says
 * so (PR #90 review).
 */
export function toggled(filter: SessionFilter, key: string, onBoard: string[]): SessionFilter {
  const shown = filter.only ?? onBoard;
  const only = shown.includes(key) ? shown.filter((k) => k !== key) : [...shown, key];
  const all = onBoard.length > 0 && onBoard.every((k) => only.includes(k));
  return { ...filter, only: all ? null : only };
}

/** Is this session shown under the filter? */
export function sessionShown(filter: SessionFilter, key: string): boolean {
  return filter.only === null || filter.only.includes(key);
}

/** `:` stays as it is in the URL, so `?session=web,:outside` reads plainly. */
function encodeKey(key: string): string {
  return encodeURIComponent(key).replace(/%3A/gi, ':');
}

/** The value of one query parameter, as written, or null. */
function rawParam(search: string, name: string): string | null {
  for (const pair of search.replace(/^\?/, '').split('&')) {
    const at = pair.indexOf('=');
    if ((at === -1 ? pair : pair.slice(0, at)) === name) return at === -1 ? '' : pair.slice(at + 1);
  }
  return null;
}

function decodeKey(raw: string): string | null {
  try {
    return decodeURIComponent(raw.replace(/\+/g, ' '));
  } catch {
    return null;
  }
}

/**
 * The filter a URL's query names, or null when it names none. No `session`
 * shows every session, and `session=` with no name shows none. The names
 * are split on `,` before they are decoded, so a session whose name holds a
 * comma (written `%2C`) survives the trip.
 */
export function filterFromSearch(search: string): SessionFilter | null {
  const session = rawParam(search, 'session');
  const group = rawParam(search, 'group');
  if (session === null && group === null) return null;
  const only =
    session === null
      ? null
      : [
          ...new Set(
            session
              .split(',')
              .filter((raw) => raw !== '')
              .map(decodeKey)
              .filter((key): key is string => key !== null && key !== ''),
          ),
        ];
  return { only, grouped: group === 'session' };
}

/**
 * `search` with the filter written into it, and every other parameter kept.
 * No filter writes nothing, so the board's plain address stays plain.
 */
export function searchWithFilter(search: string, filter: SessionFilter): string {
  const kept = search
    .replace(/^\?/, '')
    .split('&')
    .filter((pair) => pair !== '' && !/^(session|group)(=|$)/.test(pair));
  if (filter.only !== null) kept.push(`session=${filter.only.map(encodeKey).join(',')}`);
  if (filter.grouped) kept.push('group=session');
  return kept.length ? `?${kept.join('&')}` : '';
}

/**
 * Only the filter's part of a query, written again from the filter: what a
 * link from the board to a card, and back, carries (PR #90 review). Every
 * name is percent-encoded, so no `<` from a URL reaches a page's JSON
 * (board/page-board.ts says why that matters).
 */
export function filterQuery(search: string): string {
  return searchWithFilter('', filterFromSearch(search) ?? NO_FILTER);
}

/** Where the filter is kept in the browser. */
export const FILTER_STORAGE_KEY = 'boardwalk.sessionFilter';

/** The filter kept in local storage, or null when there is none or it does not read. */
export function filterFromStorage(text: string | null): SessionFilter | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as Partial<SessionFilter>;
    const grouped = value.grouped === true;
    if (value.only === null) return { only: null, grouped };
    if (!Array.isArray(value.only) || !value.only.every((k) => typeof k === 'string' && k !== '')) return null;
    return { only: [...new Set(value.only)], grouped };
  } catch {
    return null;
  }
}

/** The text that local storage keeps. */
export function filterToStorage(filter: SessionFilter): string {
  return JSON.stringify({ only: filter.only, grouped: filter.grouped });
}

/**
 * Consecutive cards of one session, for a column grouped by session. The
 * cards come sorted (board/columns.ts), so each session is one run.
 */
export function bySession(cards: Card[]): Array<{ key: string; label: string; cards: Card[] }> {
  const out: Array<{ key: string; label: string; cards: Card[] }> = [];
  for (const card of cards) {
    const key = sessionOf(card);
    const last = out.at(-1);
    if (last && last.key === key) last.cards.push(card);
    else out.push({ key, label: sessionLabel(key), cards: [card] });
  }
  return out;
}

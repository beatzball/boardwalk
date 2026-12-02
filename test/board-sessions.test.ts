/**
 * The board by tmux session (issue #81): which session a card is in, the
 * sessions with their counts, and the filter as the URL and local storage
 * keep it.
 */
import { describe, expect, it } from 'vitest';
import {
  NO_FILTER,
  NO_SESSION,
  OUTSIDE_SESSION,
  bySession,
  filterFromSearch,
  filterFromStorage,
  filterQuery,
  filterToStorage,
  searchWithFilter,
  sessionLabel,
  sessionOf,
  sessionsOf,
  shows,
  toggled,
} from '../board/sessions.js';
import { arrange } from '../board/columns.js';
import { card } from './lib/cards.js';

/** A roost card in tmux session `session`. */
function inSession(session: string, fields: Parameters<typeof card>[0] = {}) {
  const c = card(fields);
  return { ...c, pane: { ...c.pane!, session }, order: [session, 0, c.order[2]] as [string, number, number] };
}

const outside = () => card({ origin: 'outside', pane: null, chip: 'outside', order: ['', 1, 0] });

describe('the session a card is in', () => {
  it('is the tmux session for a roost card, one key for every session outside roost', () => {
    expect(sessionOf(inSession('web'))).toBe('web');
    expect(sessionOf(outside())).toBe(OUTSIDE_SESSION);
    expect(sessionLabel(OUTSIDE_SESSION)).toBe('Outside roost');
  });

  it('is "No session" for a roost card whose session is not known', () => {
    const c = inSession('');
    expect(sessionOf(c)).toBe(NO_SESSION);
    expect(sessionLabel(NO_SESSION)).toBe('No session');
  });
});

describe('the sessions on the board', () => {
  it("are in roost's order, outside roost last, each with its cards and how many need you", () => {
    const cards = [
      outside(),
      inSession('web', { column: 'attention', chip: 'needs-you' }),
      inSession('api', { column: 'waiting', chip: 'waiting' }),
      inSession('web'),
      inSession('api', { column: 'done', chip: 'done', group: 'done' }),
    ];
    expect(sessionsOf(cards)).toEqual([
      { key: 'api', label: 'api', cards: 2, needYou: 1 },
      { key: 'web', label: 'web', cards: 2, needYou: 1 },
      { key: OUTSIDE_SESSION, label: 'Outside roost', cards: 1, needYou: 0 },
    ]);
  });

  it('lists a session the filter names but the board does not have, with no cards', () => {
    expect(sessionsOf([inSession('web')], ['gone'])).toEqual([
      { key: 'gone', label: 'gone', cards: 0, needYou: 0 },
      { key: 'web', label: 'web', cards: 1, needYou: 0 },
    ]);
  });

  it('puts a sorted column into one run per session, for grouping', () => {
    const cards = [inSession('web'), outside(), inSession('api'), inSession('web')];
    const idle = arrange(cards).get('idle')!;
    expect(bySession(idle).map((g) => [g.label, g.cards.length])).toEqual([
      ['api', 1],
      ['web', 2],
      ['Outside roost', 1],
    ]);
  });
});

describe('the filter', () => {
  it('shows every card when it names no session, and only the named sessions when it does', () => {
    const web = inSession('web');
    const api = inSession('api');
    expect(shows(NO_FILTER, web) && shows(NO_FILTER, api)).toBe(true);
    const onlyWeb = { only: ['web'], grouped: false };
    expect(shows(onlyWeb, web)).toBe(true);
    expect(shows(onlyWeb, api)).toBe(false);
    // An empty list is not every session: it shows none (PR #90 review).
    const none = { only: [], grouped: false };
    expect(shows(none, web) || shows(none, api)).toBe(false);
    expect(shows({ only: [OUTSIDE_SESSION], grouped: false }, outside())).toBe(true);
  });

  it('a click shows or hides one session; all shown is no filter, none shown is none', () => {
    const board = ['api', 'web', 'cli'];
    const noApi = toggled(NO_FILTER, 'api', board);
    expect(noApi.only).toEqual(['web', 'cli']);
    const webOnly = toggled(noApi, 'cli', board);
    expect(webOnly.only).toEqual(['web']);
    // Showing the others again is the plain board.
    expect(toggled(toggled(webOnly, 'api', board), 'cli', board).only).toBeNull();
    // Hiding the last one shown hides it: no session is shown (PR #90 review).
    const none = toggled(webOnly, 'web', board);
    expect(none.only).toEqual([]);
    // And a click from there shows that one session.
    expect(toggled(none, 'api', board).only).toEqual(['api']);
    // Grouping is kept through a click.
    expect(toggled({ only: null, grouped: true }, 'api', board)).toEqual({ only: ['web', 'cli'], grouped: true });
  });

  it('is written into the URL and read back, other parameters kept', () => {
    const filter = { only: ['web', OUTSIDE_SESSION, 'a,b c'], grouped: true };
    const search = searchWithFilter('?x=1', filter);
    expect(search).toBe('?x=1&session=web,:outside,a%2Cb%20c&group=session');
    expect(filterFromSearch(search)).toEqual(filter);
    // The plain board's address stays plain.
    expect(searchWithFilter('?session=web&group=session', NO_FILTER)).toBe('');
    expect(searchWithFilter('', { only: ['web'], grouped: false })).toBe('?session=web');
    // None shown is written too, as a session parameter with no name.
    expect(searchWithFilter('', { only: [], grouped: false })).toBe('?session=');
  });

  it("gives a link the filter's part of a query, and nothing else", () => {
    expect(filterQuery('?x=1&session=web&group=session')).toBe('?session=web&group=session');
    expect(filterQuery('?session=')).toBe('?session=');
    expect(filterQuery('?x=1')).toBe('');
    expect(filterQuery('')).toBe('');
  });

  it('writes a name from the URL back percent-encoded, so no < reaches the page data', () => {
    const search = searchWithFilter('', filterFromSearch('?session=%3C!--%3Cscript,a<b')!);
    expect(search).not.toContain('<');
    expect(filterFromSearch(search)?.only).toEqual(['<!--<script', 'a<b']);
  });

  it('reads no filter from a URL that names none, and skips a name that does not decode', () => {
    expect(filterFromSearch('')).toBeNull();
    expect(filterFromSearch('?x=1')).toBeNull();
    expect(filterFromSearch('?session=')).toEqual({ only: [], grouped: false });
    expect(filterFromSearch('?session=web,%E0%A4%A,,web')).toEqual({ only: ['web'], grouped: false });
    expect(filterFromSearch('?group=session')).toEqual({ only: null, grouped: true });
  });

  it('round-trips through local storage, and anything else there reads as no filter', () => {
    const filter = { only: ['web'], grouped: true };
    expect(filterFromStorage(filterToStorage(filter))).toEqual(filter);
    expect(filterFromStorage(null)).toBeNull();
    expect(filterFromStorage('not json')).toBeNull();
    expect(filterFromStorage('{"only":[3]}')).toBeNull();
    expect(filterFromStorage('{"only":["web"]}')).toEqual({ only: ['web'], grouped: false });
    expect(filterFromStorage(filterToStorage(NO_FILTER))).toEqual(NO_FILTER);
    expect(filterFromStorage(filterToStorage({ only: [], grouped: false }))).toEqual({ only: [], grouped: false });
  });
});

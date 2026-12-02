/**
 * The board by tmux session (issue #81): which session a card is in, the
 * sessions with their counts, and the filter, which shows only the sessions
 * selected (issue #102), as the URL and local storage keep it.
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
  selecting,
  sessionLabel,
  sessionOf,
  sessionSelected,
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
  it('shows every card when it selects no session, and only the selected sessions when it does', () => {
    const web = inSession('web');
    const api = inSession('api');
    expect(shows(NO_FILTER, web) && shows(NO_FILTER, api)).toBe(true);
    expect(selecting(NO_FILTER)).toBe(false);
    const onlyWeb = { only: ['web'], grouped: false };
    expect(selecting(onlyWeb)).toBe(true);
    expect(shows(onlyWeb, web)).toBe(true);
    expect(shows(onlyWeb, api)).toBe(false);
    expect(sessionSelected(onlyWeb, 'web')).toBe(true);
    expect(sessionSelected(onlyWeb, 'api')).toBe(false);
    // With nothing selected, every session shows, and no chip is selected.
    expect(sessionSelected(NO_FILTER, 'web')).toBe(false);
    // An empty list, which no filter should hold, shows every session too:
    // nothing can make the board show none (issue #102).
    const empty = { only: [], grouped: false };
    expect(shows(empty, web) && shows(empty, api)).toBe(true);
    expect(selecting(empty)).toBe(false);
    // "Outside roost" is selected like any other session.
    expect(shows({ only: [OUTSIDE_SESSION], grouped: false }, outside())).toBe(true);
    expect(shows({ only: [OUTSIDE_SESSION], grouped: false }, web)).toBe(false);
  });

  it('a click selects a session or clears it; clearing the last one shows every session', () => {
    const webOnly = toggled(NO_FILTER, 'web');
    expect(webOnly.only).toEqual(['web']);
    const webAndApi = toggled(webOnly, 'api');
    expect(webAndApi.only).toEqual(['web', 'api']);
    expect(toggled(webAndApi, OUTSIDE_SESSION).only).toEqual(['web', 'api', OUTSIDE_SESSION]);
    // Clearing one keeps the rest.
    expect(toggled(webAndApi, 'web').only).toEqual(['api']);
    // Clearing the last one is no filter: every session again, never none.
    expect(toggled(webOnly, 'web').only).toBeNull();
    expect(toggled(toggled(webAndApi, 'web'), 'api')).toEqual(NO_FILTER);
    // Grouping is kept through a click.
    expect(toggled({ only: null, grouped: true }, 'api')).toEqual({ only: ['api'], grouped: true });
    expect(toggled({ only: ['api'], grouped: true }, 'api')).toEqual({ only: null, grouped: true });
  });

  it('is written into the URL and read back, other parameters kept', () => {
    const filter = { only: ['web', OUTSIDE_SESSION, 'a,b c'], grouped: true };
    const search = searchWithFilter('?x=1', filter);
    expect(search).toBe('?x=1&session=web,:outside,a%2Cb%20c&group=session');
    expect(filterFromSearch(search)).toEqual(filter);
    // The plain board's address stays plain.
    expect(searchWithFilter('?session=web&group=session', NO_FILTER)).toBe('');
    expect(searchWithFilter('', { only: ['web'], grouped: false })).toBe('?session=web');
    // An empty selection is the plain board too, never `?session=`.
    expect(searchWithFilter('?session=web', { only: [], grouped: false })).toBe('');
  });

  it("gives a link the filter's part of a query, and nothing else", () => {
    expect(filterQuery('?x=1&session=web&group=session')).toBe('?session=web&group=session');
    // PR #90's "no session" link is now the plain board.
    expect(filterQuery('?session=')).toBe('');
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
    // `session=` with no name selects none, so shows every session: it is
    // what PR #90 wrote for "show no session", and a bookmark can hold it.
    expect(filterFromSearch('?session=')).toEqual(NO_FILTER);
    expect(filterFromSearch('?session=,,')).toEqual(NO_FILTER);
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
    // PR #90 kept an empty list for "show no session": now it selects none.
    expect(filterFromStorage('{"only":[],"grouped":true}')).toEqual({ only: null, grouped: true });
  });
});

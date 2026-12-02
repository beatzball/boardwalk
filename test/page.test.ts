/**
 * The home page as the server renders it: the real board in the first
 * paint, not a spinner (issue #7). These read the HTML the server sends; the
 * browser suite (test/browser/board.spec.ts) checks what is drawn.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { html } from 'lit';
import { render } from '@lit-labs/ssr';
import { collectResult } from '@lit-labs/ssr/lib/render-result.js';
import type { H3Event } from 'h3';
import type { PageBoard } from '../board/card.js';
import { decodePageBoard, encodePageBoard, loadPageBoard, setBoardLoader } from '../board/page-board.js';
import { OUTSIDE_LINE } from '../board/display.js';
import '../pages/index.js';
import { card, threeCards } from './lib/cards.js';

/** `search`: the page data's filter, as pages/index.ts writes it from the request's query. */
async function renderPage(board: PageBoard, search = ''): Promise<string> {
  const data = { ...encodePageBoard(board), search };
  return collectResult(render(html`<page-home .serverData=${data}></page-home>`));
}

/** A roost card named `name` in tmux session `session`. */
function inSession(session: string, name: string, fields: Parameters<typeof card>[0] = {}) {
  const c = card({ name, ...fields });
  return { ...c, pane: { ...c.pane!, session }, order: [session, 0, 0] as [string, number, number] };
}

const board = (fields: Partial<PageBoard> = {}): PageBoard => ({
  model: 'm-test',
  at: 1_796_140_000_000,
  cards: [],
  warnings: [],
  ...fields,
});

/**
 * Which column each card name falls in: the columns render one after
 * another, so a card belongs to the last column label before it.
 */
function columnOfEach(out: string, names: string[]): Record<string, string> {
  const marks = [...out.matchAll(/<section aria-label="([A-Za-z]+)"/g)].map((m) => ({ at: m.index!, label: m[1] }));
  const found: Record<string, string> = {};
  for (const name of names) {
    const at = out.indexOf(`>${name}<`);
    expect(at, `${name} is in the page`).toBeGreaterThan(-1);
    found[name] = marks.filter((m) => m.at < at).at(-1)?.label ?? 'none';
  }
  return found;
}

afterEach(() => setBoardLoader(null));

describe('the home page, rendered on the server', () => {
  it('renders into declarative shadow roots, so the phone gets HTML first', async () => {
    const out = await renderPage(board());
    expect(out).toContain('<template shadowroot="open" shadowrootmode="open">');
  });

  it('draws every column, and says what an empty one means', async () => {
    const out = await renderPage(board());
    const labels = [...out.matchAll(/<section aria-label="([A-Za-z]+)"/g)].map((m) => m[1]);
    expect(labels).toEqual(['Attention', 'Idle', 'Waiting', 'Working', 'Done']);
    expect(out).toContain('Nobody needs you.');
    expect(out).toContain('Nothing running.');
  });

  it('puts each card in its column', async () => {
    const out = await renderPage(board({ cards: threeCards() }));
    expect(columnOfEach(out, ['blocked-agent', 'working-agent', 'done-agent'])).toEqual({
      'blocked-agent': 'Attention',
      'working-agent': 'Working',
      'done-agent': 'Done',
    });
  });

  it("draws DONE's groups under their headings", async () => {
    const out = await renderPage(
      board({
        cards: [
          card({ name: 'lands', column: 'done', group: 'landing', chip: 'done' }),
          card({ name: 'review-me', column: 'done', group: 'review', chip: 'done' }),
        ],
      }),
    );
    const landing = out.indexOf('>Landing<');
    const review = out.indexOf('>Ready for review<');
    expect(landing).toBeGreaterThan(-1);
    expect(review).toBeGreaterThan(landing);
    expect(out.indexOf('>lands<')).toBeGreaterThan(landing);
    expect(out.indexOf('>review-me<')).toBeGreaterThan(review);
    expect(out).not.toContain('>Done</h3>');
  });

  it('puts a died card last in DONE, under "Ended unexpectedly", and does not count it as needing you (#64)', async () => {
    const ended = card({
      key: 'p-end-000-a',
      name: 'ended-agent',
      column: 'done',
      group: 'ended',
      chip: 'failed',
      reason: 'died: the pane closed while it was working',
      order: ['work', 0, 3],
    });
    const out = await renderPage(board({ cards: [...threeCards(), ended] }));
    expect(columnOfEach(out, ['ended-agent'])).toEqual({ 'ended-agent': 'Done' });
    // Without Lit's markers, which split every bound text.
    const plain = out.replace(/<!--[^]*?-->/g, '');
    const doneHeading = plain.indexOf('<h3>Done</h3>');
    const endedHeading = plain.indexOf('<h3>Ended unexpectedly</h3>');
    expect(doneHeading).toBeGreaterThan(-1);
    expect(endedHeading).toBeGreaterThan(doneHeading);
    expect(plain.indexOf('>ended-agent<')).toBeGreaterThan(endedHeading);
    // The group's list is named after its heading, for a screen reader.
    expect(plain).toMatch(/<div class="cards" role="group" aria-label="Ended unexpectedly"/);
    // Four agents, and only the blocked one needs you.
    const summary = plain.match(/<p class="summary">([^]*?)<\/p>/)?.[1]?.replace(/\s+/g, ' ').trim();
    expect(summary).toBe('4 agents, 1 needs you');
  });

  it('marks the card and column for the stylesheet: its chip, lit in ATTENTION, and ATTENTION when filled', async () => {
    const out = await renderPage(board({ cards: threeCards() }));
    expect(out).toMatch(/<article[^>]* data-chip="needs-you"[^>]* data-lit/);
    // Only a card in ATTENTION is lit.
    expect(out).toMatch(/<article[^>]* data-chip="done"(?![^>]* data-lit)[^>]*>/);
    expect(out).toMatch(/<bw-column[^>]* column="attention"[^>]* filled/);
  });

  it('sends the card stylesheet once per column, not once per card (#55)', async () => {
    const cards = Array.from({ length: 60 }, (_, n) =>
      card({ column: (['attention', 'idle', 'waiting', 'working', 'done'] as const)[n % 5], chip: 'idle' }),
    );
    const out = await renderPage(board({ cards }));
    expect(out.match(/<article class="card/g)?.length, 'every card is drawn').toBe(60);
    // A rule only the card stylesheet has, counted in the HTML.
    const copies = out.match(/\.card h3 a\s*\{/g)?.length ?? 0;
    expect(copies, 'one copy in each column that is drawn').toBeGreaterThan(0);
    expect(copies).toBeLessThanOrEqual(6);
  });

  it('shows the reason a card needs you', async () => {
    const out = await renderPage(board({ cards: threeCards() }));
    expect(out).toContain('Bash: rm -rf build/');
  });

  it('puts the sensitive class on everything that shows chat text or a path', async () => {
    const out = await renderPage(
      board({
        cards: [
          card({
            name: 'secret-name',
            dir: '~/secret/dir',
            project: 'secret-project',
            branch: 'secret-branch',
            column: 'attention',
            chip: 'needs-you',
            reason: 'secret-reason',
            prompt: { text: 'secret-prompt', at: 1 },
            reply: { text: 'secret-reply', at: 1, final: true },
          }),
        ],
      }),
    );
    for (const text of ['name', 'dir', 'project', 'branch', 'reason', 'prompt', 'reply']) {
      // The element whose text this is, or whose child it is, has the class.
      const at = out.indexOf(`secret-${text}`);
      const open = out.lastIndexOf('<', out.lastIndexOf('class="', at));
      expect(out.slice(open, at), `secret-${text}`).toMatch(/class="[^"]*\bsensitive\b/);
    }
  });

  it('shows chat text as text, never as markup', async () => {
    const out = await renderPage(
      board({ cards: [card({ reply: { text: '<img src=x onerror=alert(1)>', at: 1, final: true } })] }),
    );
    expect(out).not.toContain('<img src=x');
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('greys a session outside roost and says why it cannot be reached', async () => {
    const out = await renderPage(board({ cards: [card({ origin: 'outside', pane: null, chip: 'outside' })] }));
    expect(out).toContain(OUTSIDE_LINE);
    expect(out).toContain('<article class="card outside"');
  });

  it('shows each warning at the top, in words, and still draws the board', async () => {
    const out = await renderPage(board({ warnings: [{ code: 'roost-down', text: 'roost is not running' }] }));
    expect(out).toContain('roost is not running');
    expect(out.indexOf('roost is not running')).toBeLessThan(out.indexOf('aria-label="Attention"'));
    expect(out).toContain('Nobody needs you.');
  });

  it('says the board is as of the time the server took it, not that it is live', async () => {
    const out = await renderPage(board({ at: new Date(2026, 11, 1, 11, 7, 42).getTime() }));
    expect(out).toContain('As of 11:07:42');
    expect(out).not.toContain('>Live<');
  });

  it('says what each unknown field shows, not a blank', async () => {
    const out = await renderPage(board({ cards: [card({ harness: null, dir: null, prompt: null, reply: null })] }));
    expect(out).toContain('unknown harness');
    expect(out).toContain('directory unknown');
    expect(out).toContain('no prompt yet');
    expect(out).toContain('no reply recorded');
  });
});

describe('the board by tmux session, rendered on the server (issues #81, #102)', () => {
  const twoSessions = () => [
    inSession('web', 'web-agent'),
    inSession('api', 'api-agent', { column: 'attention', chip: 'needs-you', reason: 'Bash: ls' }),
  ];

  it('has no session chips while the board has one session', async () => {
    const out = await renderPage(board({ cards: [inSession('web', 'web-agent')] }));
    expect(out).not.toContain('aria-label="Sessions"');
  });

  it('draws a chip per session, none selected and "All" on, when nothing is selected', async () => {
    const out = await renderPage(board({ cards: twoSessions() }));
    expect(out).toContain('aria-label="Sessions"');
    expect(out.match(/class="session"\s+aria-pressed="false"/g)).toHaveLength(2);
    expect(out).not.toMatch(/class="session"\s+aria-pressed="true"/);
    expect(out).toMatch(/aria-pressed="true"[^>]*>\s*(<!--[^>]*-->)?\s*All /);
    expect(out).toContain('>web-agent<');
    expect(out).toContain('>api-agent<');
    expect(out).not.toContain('Showing');
    expect(out).toContain('2 agents, 1 needs you<');
  });

  it("draws only the selected sessions' cards, and counts the hidden ones", async () => {
    const out = await renderPage(board({ cards: twoSessions() }), '?session=web');
    // Only web's chip is selected, and "All" is off.
    expect(out.match(/class="session"\s+aria-pressed="true"/g)).toHaveLength(1);
    expect(out.match(/class="session"\s+aria-pressed="false"/g)).toHaveLength(1);
    expect(out).not.toMatch(/aria-pressed="true"[^>]*>\s*(<!--[^>]*-->)?\s*All /);
    expect(out).toContain('>web-agent<');
    expect(out).not.toContain('>api-agent<');
    expect(out).toContain('Showing 1 of 2 sessions, 1 of 2 agents');
    expect(out).toContain('2 agents, 1 needs you, in a hidden session<');
    expect(columnOfEach(out, ['1 more in a hidden session'])).toEqual({ '1 more in a hidden session': 'Attention' });
    // ATTENTION has a line about its hidden card, not "Nobody needs you."
    expect(out).not.toContain('Nobody needs you.');
  });

  it("reads PR #90's \"no session\" link, `?session=`, as every session (issue #102)", async () => {
    const out = await renderPage(board({ cards: twoSessions() }), '?session=');
    expect(out).toContain('>web-agent<');
    expect(out).toContain('>api-agent<');
    expect(out).not.toContain('Showing');
    expect(out).toContain('2 agents, 1 needs you<');
    expect(out).not.toMatch(/class="session"\s+aria-pressed="true"/);
  });

  it('says so when the sessions selected have no agent now, and still counts who needs you', async () => {
    // A bookmark's session that is gone: its chip stays, selected, so it can be cleared.
    const out = await renderPage(board({ cards: twoSessions() }), '?session=gone');
    expect(out).not.toContain('>web-agent<');
    expect(out).not.toContain('>api-agent<');
    expect(out).toContain('Showing no sessions. All 2 agents are hidden.');
    expect(out).toContain('2 agents, 1 needs you, in a hidden session<');
    expect(out).toMatch(/class="session"\s+aria-pressed="true"[^>]*>\s*(<!--[^>]*-->)?\s*<span class="sensitive">(<!--[^>]*-->)?gone/);
  });

  it("carries the filter in each card's link, for the card's way back (PR #90 review)", async () => {
    const out = await renderPage(board({ cards: twoSessions() }), '?session=web&group=session');
    expect(out).toMatch(/href="\/card\/[^"?]+\?session=web&amp;group=session"/);
    const plain = await renderPage(board({ cards: twoSessions() }));
    expect(plain).not.toMatch(/href="\/card\/[^"]*\?/);
  });

  it('puts each card under its session heading when grouped', async () => {
    const cards = [...twoSessions(), inSession('api', 'api-idle')];
    // Without lit's markers, which sit round every value it renders.
    const out = (await renderPage(board({ cards }), '?group=session')).replace(/<!--[^>]*-->/g, '');
    const heads = [...out.matchAll(/<h3 class="session-head sensitive">([^<]+)<\/h3>/g)].map((m) => m[1]);
    expect(heads).toEqual(['api', 'api', 'web']);
    // In Idle: api's heading, api-idle, web's heading, web-agent.
    const idle = out.slice(out.indexOf('<section aria-label="Idle"'), out.indexOf('<section aria-label="Waiting"'));
    const at = (text: string) => idle.indexOf(text);
    expect(at('>api</h3>')).toBeLessThan(at('>api-idle<'));
    expect(at('>api-idle<')).toBeLessThan(at('>web</h3>'));
    expect(at('>web</h3>')).toBeLessThan(at('>web-agent<'));
  });
});

describe("each card's harness badge (#89)", () => {
  it('sits beside the name, not in it, named for a screen reader and as a tooltip', async () => {
    const cards = [
      card({ key: 'a', name: 'claude-agent', harness: 'claude' }),
      card({ key: 'b', name: 'codex-agent', harness: 'codex' }),
      card({ key: 'c', name: 'odd-agent', harness: null }),
    ];
    const out = (await renderPage(board({ cards }))).replace(/<!--[^>]*-->/g, '');
    expect(out).toContain('<span class="badge" data-harness="claude" role="img" aria-label="Claude Code" title="Claude Code">CC</span>');
    expect(out).toContain('<span class="badge" data-harness="codex" role="img" aria-label="Codex" title="Codex">Cx</span>');
    expect(out).toContain('<span class="badge" data-harness="unknown" role="img" aria-label="unknown harness" title="unknown harness">?</span>');
    // No heading holds a badge, so each card's name is its name alone.
    for (const h3 of out.match(/<h3[^>]*>[\s\S]*?<\/h3>/g) ?? []) expect(h3).not.toContain('badge');
  });
});

describe('the board in the page data', () => {
  it('holds no < from a card, so a reply cannot end the script element early', () => {
    const evil = '<!--<script>x</script><!--';
    const data = encodePageBoard(board({ cards: [card({ reply: { text: evil, at: 1, final: true } })] }));
    // litro writes JSON.stringify(data) into the page.
    expect(JSON.stringify(data)).not.toContain('<');
    expect(decodePageBoard(JSON.parse(JSON.stringify(data)))?.cards[0].reply?.text).toBe(evil);
  });

  it('decodes to null when the data is not a board', () => {
    expect(decodePageBoard(null)).toBeNull();
    expect(decodePageBoard({ board: '{' })).toBeNull();
    expect(decodePageBoard({ board: '{"cards":1}' })).toBeNull();
  });

  const event = {} as H3Event;

  it('loads the board from the loader the server plugin set', async () => {
    const b = board({ cards: [card({ name: 'loaded' })] });
    setBoardLoader(async () => b);
    expect(decodePageBoard(await loadPageBoard(event))).toEqual(b);
  });

  it('a loader that fails still gives a board, empty, with a warning that says why', async () => {
    setBoardLoader(async () => {
      throw new Error('roost status timed out');
    });
    const got = decodePageBoard(await loadPageBoard(event));
    expect(got?.cards).toEqual([]);
    expect(got?.model).toBe('');
    expect(got?.warnings[0].text).toContain('roost status timed out');
  });

  it('no loader at all gives an empty board with a warning', async () => {
    const got = decodePageBoard(await loadPageBoard(event));
    expect(got?.cards).toEqual([]);
    expect(got?.warnings).toHaveLength(1);
  });
});

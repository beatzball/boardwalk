/**
 * The harness badges as a person sees them (issue #89, "Done when"): cards
 * for a Claude Code, a Codex and an unknown agent each show their badge,
 * visible, with the harness's name readable by a screen reader; and a
 * planted control, the badges hidden, must fail that check.
 *
 * The fleet graph (#82) shows the same badges, on each node and in its
 * side panel; the last test checks them on the graph's sample fleet, where
 * a node shows its badge when it shows its name; and a graph badge takes
 * the pointer, for its tooltip and to select its node.
 *
 * The cards come from a planted feed (planted-feed.ts), as in board.spec.ts.
 */
import type { Page } from '@playwright/test';
import type { Card } from '../../board/card.js';
import { harnessText } from '../../board/display.js';
import { card } from '../lib/cards.js';
import { stateLabels } from '../../graph/data.js';
import { sampleGraph } from '../lib/graph-sample.js';
import { expect, test } from './fixtures.js';
import { PlantedFeed, type PlantedStream } from './planted-feed.js';
import { expectShown } from './visible.js';

const column = (page: Page, name: string) => page.getByRole('region', { name, exact: true, includeHidden: true });

const cardIn = (page: Page, columnName: string, cardName: string) =>
  column(page, columnName).getByRole('article', { name: cardName, exact: true, includeHidden: true });

/** A card's badge, found the way a screen reader finds it: an image named for the harness. */
const badgeOf = (page: Page, columnName: string, cardName: string, harness: string) =>
  cardIn(page, columnName, cardName).getByRole('img', { name: harness, exact: true });

const plant = new PlantedFeed();
let plantUrl = '';

test.beforeAll(async () => {
  plantUrl = await plant.start();
});
test.afterAll(async () => {
  await plant.stop();
});

async function openBoard(page: Page, boardUrl: string): Promise<PlantedStream> {
  const before = plant.streams.length;
  await page.route('**/__litro/action/**', (route) => route.continue({ url: plantUrl }));
  const res = await page.goto(boardUrl);
  expect(res?.status()).toBe(200);
  return plant.stream(before + 1);
}

async function sendCards(page: Page, stream: PlantedStream, cards: Card[]): Promise<void> {
  const model = await page.locator('bw-board').first().getAttribute('data-model');
  if (model === null) throw new Error('the board has no data-model');
  stream.send({ v: 1, t: 'hello', seq: 0, at: Date.now(), model, cards, warnings: [] });
}

const CARDS = [
  card({ key: 'p-bdg-000-a', name: 'claude-agent', harness: 'claude', column: 'working', chip: 'working', order: ['work', 0, 0] }),
  card({ key: 'p-bdg-000-b', name: 'codex-agent', harness: 'codex', column: 'working', chip: 'working', order: ['work', 0, 1] }),
  card({ key: 'p-bdg-000-c', name: 'mystery-agent', harness: null, column: 'idle', chip: 'unknown', order: ['work', 0, 2] }),
  // On a lit card too: the badge keeps its own colour on the fill.
  card({ key: 'p-bdg-000-d', name: 'blocked-agent', harness: 'claude', column: 'attention', chip: 'needs-you', reason: 'Bash: ls', order: ['work', 0, 3] }),
];

/** Each card's badge: visible, named for its harness, with the name as a tooltip. */
async function expectEveryBadge(page: Page): Promise<void> {
  const cases: Array<[string, string, string, string]> = [
    ['Working', 'claude-agent', 'Claude Code', 'CC'],
    ['Working', 'codex-agent', 'Codex', 'Cx'],
    ['Idle', 'mystery-agent', 'unknown harness', '?'],
    ['Attention', 'blocked-agent', 'Claude Code', 'CC'],
  ];
  for (const [col, name, harness, mark] of cases) {
    const badge = badgeOf(page, col, name, harness);
    await expectShown(badge, { timeout: 3_000 });
    await expect(badge).toHaveText(mark);
    await expect(badge).toHaveAttribute('title', harness);
  }
}

test('each card shows its harness badge, named for a screen reader', async ({ page, board }) => {
  const stream = await openBoard(page, board.url);
  await sendCards(page, stream, CARDS);
  await expectShown(cardIn(page, 'Working', 'claude-agent'));
  await expectEveryBadge(page);
  // The badge is beside the name, so the card's name is still the name alone.
  await expectShown(cardIn(page, 'Working', 'codex-agent'));
});

test('planted control, must fail the check: the badges are hidden', async ({ page, board }) => {
  const stream = await openBoard(page, board.url);
  await sendCards(page, stream, CARDS);
  await expectShown(cardIn(page, 'Working', 'claude-agent'));
  await page.evaluate(() => {
    for (const home of document.querySelectorAll('page-home')) {
      for (const col of home.shadowRoot?.querySelector('bw-board')?.shadowRoot?.querySelectorAll('bw-column') ?? []) {
        const style = document.createElement('style');
        style.textContent = '.badge { visibility: hidden; }';
        col.shadowRoot?.append(style);
      }
    }
  });
  const failure = await expectEveryBadge(page).then(
    () => null,
    (err: Error) => err,
  );
  expect(failure, 'the badge check passed with every badge hidden').not.toBeNull();
});

test('the fleet graph shows the badge on each node and in its side panel', async ({ page, board }) => {
  const graph = sampleGraph(Date.now());
  await page.route('**/api/graph', (route) =>
    route.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify(graph)}\n\n` }),
  );
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`${board.url}/graph`);
  const map = page.getByRole('group', { name: 'Agents grouped by session' });
  const nodes = map.getByRole('button').and(map.locator('.node'));
  await expect(nodes).toHaveCount(graph.nodes.length);

  // Every node: its harness in the name a screen reader reads, and that
  // harness's badge inside it.
  for (const node of graph.nodes) {
    const name = `${node.name}, ${stateLabels[node.chip]}, ${node.session}, ${harnessText(node.harness ?? null)}`;
    const badge = map
      .getByRole('button', { name, exact: true })
      .locator(`.badge-mark[data-harness="${node.harness ?? 'unknown'}"]`);
    await expect(badge, name).toHaveCount(1);
  }
  const lead = graph.nodes.find((n) => n.name === 'Survey lead')!;
  const leadName = harnessText(lead.harness ?? null);
  const leadNode = map.getByRole('button', { name: new RegExp(`^Survey lead, .*, ${leadName}$`) });

  // On a map this big, a node shows its badge when it shows its name: a
  // quiet node's badge is hidden until the node has focus.
  const quiet = graph.nodes.find((n) => n.chip === 'idle')!;
  const quietNode = map.getByRole('button', { name: new RegExp(`^${quiet.name}, Idle,`) });
  await expect(quietNode.locator('.badge-mark')).toBeHidden();
  await quietNode.focus();
  await expectShown(quietNode.locator('.badge-mark'));

  // Chosen, the node shows its badge, and so does the side panel.
  await leadNode.press('Enter');
  await expectShown(leadNode.locator('.badge-mark'));
  const panel = page.getByRole('region', { name: 'Survey lead', exact: true });
  await expectShown(panel.getByRole('img', { name: leadName, exact: true }));
});

/** Does the badge's own rectangle get the pointer at its centre, so its tooltip shows? */
async function badgeTakesPointer(rect: ReturnType<Page['locator']>): Promise<boolean> {
  return rect.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const root = el.getRootNode() as ShadowRoot | Document;
    const hit = root.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return hit !== null && hit.closest('.badge-mark') === el.closest('.badge-mark');
  });
}

test('a graph badge takes the pointer: its tooltip shows, and a click selects its node', async ({ page, board }) => {
  const graph = sampleGraph(Date.now());
  await page.route('**/api/graph', (route) =>
    route.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify(graph)}\n\n` }),
  );
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`${board.url}/graph`);
  const map = page.getByRole('group', { name: 'Agents grouped by session' });
  // A node that needs you: its badge sits outside the node's own target.
  const gate = graph.nodes.find((n) => n.chip === 'needs-you')!;
  const node = map.getByRole('button', { name: new RegExp(`^${gate.name}, Needs you,`) });
  const rect = node.locator('.badge-mark rect');
  await expectShown(rect);
  // The graph opens on the node that needs you; choose another first.
  const other = map.getByRole('button', { name: /^Survey lead,/ });
  await other.press('Enter');
  await expect(other).toHaveAttribute('aria-pressed', 'true');
  await expect(node).toHaveAttribute('aria-pressed', 'false');

  expect(await badgeTakesPointer(rect), 'the badge gets the pointer, for its tooltip').toBe(true);
  await expect(node.locator('.badge-mark title')).toHaveText(harnessText(gate.harness ?? null));
  await rect.click();
  await expect(node).toHaveAttribute('aria-pressed', 'true');
  await expectShown(page.getByRole('heading', { level: 2, name: gate.name, exact: true }));

  // Planted control, must fail the check: the badge set back to take no
  // pointer, as it was.
  await rect.evaluate((el) => el.setAttribute('style', 'pointer-events: none'));
  expect(await badgeTakesPointer(rect), 'the check passed with the badge taking no pointer').toBe(false);
});

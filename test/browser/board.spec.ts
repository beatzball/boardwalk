/**
 * The board page as a person sees it: columns drawn, cards visible in the
 * right column, a change on screen without a reload, and an old board never
 * shown as current (issue #7; card spec, sections 7 and 10).
 *
 * The cards here come from a planted feed the test writes line by line
 * (planted-feed.ts), so every rule of the page's feed client is checked on
 * its own. The board server itself is real and built; only its feed answer
 * is replaced.
 */
import type { Page } from '@playwright/test';
import type { Card } from '../../board/card.js';
import { card, threeCards } from '../lib/cards.js';
import { expect, test } from './fixtures.js';
import { PlantedFeed, type PlantedStream } from './planted-feed.js';
import { expectShown } from './visible.js';

const COLUMN_NAMES = ['Attention', 'Idle', 'Waiting', 'Working', 'Done'];

const column = (page: Page, name: string) => page.getByRole('region', { name, exact: true, includeHidden: true });

/** A card, found by its name inside one column. */
const cardIn = (page: Page, columnName: string, cardName: string) =>
  column(page, columnName).getByRole('article', { name: cardName, exact: true, includeHidden: true });

/** The notice a drop puts at the top of the page (spec section 10). */
const dropNotice = (page: Page) =>
  page.getByRole('alert').filter({ hasText: /Live updates stopped at \d\d:\d\d:\d\d\. The board below is from then\./ });

/** The model id the server rendered with, which the planted hello must carry. */
async function modelOf(page: Page): Promise<string> {
  const model = await page.locator('bw-board').first().getAttribute('data-model');
  if (model === null) throw new Error('the board has no data-model');
  return model;
}

let seq = 0;
function hello(model: string, cards: Card[]) {
  seq = 0;
  return { v: 1, t: 'hello', seq: seq++, at: Date.now(), model, cards, warnings: [] };
}
function cardLine(c: Card) {
  return { v: 1, t: 'card', seq: seq++, at: Date.now(), card: c };
}

/** Hides or shows the tab, as far as the page can tell. */
async function setHidden(page: Page, hidden: boolean): Promise<void> {
  await page.evaluate((h) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

const plant = new PlantedFeed();
let plantUrl = '';

test.beforeAll(async () => {
  plantUrl = await plant.start();
});
test.afterAll(async () => {
  await plant.stop();
});

/** Opens the board with its feed routed to the plant, and returns the stream. */
async function openBoard(page: Page, boardUrl: string): Promise<PlantedStream> {
  const before = plant.streams.length;
  await page.route('**/__litro/action/**', (route) => route.continue({ url: plantUrl }));
  const res = await page.goto(boardUrl);
  expect(res?.status()).toBe(200);
  return plant.stream(before + 1);
}

test('the board draws every column, from the server, before any feed line', async ({ page, board }) => {
  await openBoard(page, board.url);
  for (const name of COLUMN_NAMES) await expectShown(column(page, name));
  await expectShown(page.getByText('Nobody needs you.', { exact: true }));
});

test('cards from the feed are drawn in their columns, and a change moves one without a reload', async ({
  page,
  board,
}) => {
  const stream = await openBoard(page, board.url);
  const model = await modelOf(page);
  await page.evaluate(() => ((window as unknown as { planted: number }).planted = 1));

  const [blocked, working, done] = threeCards();
  stream.send(hello(model, [blocked, working, done]));
  await expectShown(cardIn(page, 'Attention', 'blocked-agent'));
  await expectShown(cardIn(page, 'Working', 'working-agent'));
  await expectShown(cardIn(page, 'Done', 'done-agent'));
  await expectShown(page.getByText('Live', { exact: true }));

  stream.send(cardLine({ ...working, column: 'done', group: 'done', chip: 'done' }));
  await expectShown(cardIn(page, 'Done', 'working-agent'));
  await expect(cardIn(page, 'Working', 'working-agent')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { planted?: number }).planted)).toBe(1);
});

test('a stream that skips a seq shows the notice and greys the board, though it stays open', async ({
  page,
  board,
}) => {
  const stream = await openBoard(page, board.url);
  const model = await modelOf(page);
  stream.send(hello(model, threeCards()));
  await expectShown(cardIn(page, 'Working', 'working-agent'));

  // seq 1 is missing.
  stream.send({ v: 1, t: 'beat', seq: 2, at: Date.now() });
  await expectShown(dropNotice(page));
  await expect(page.locator('bw-board .columns').first()).toHaveAttribute('data-state', 'dropped');
  // The page closed the stream itself: the plant did not end it.
  await stream.closed;
  // The cards are still drawn, greyed, where they were.
  await expectShown(cardIn(page, 'Working', 'working-agent'));

  // It tries again, and the next hello makes the board live again.
  const again = await plant.stream(plant.streams.indexOf(stream) + 2);
  again.send(hello(model, threeCards()));
  await expect(dropNotice(page)).toHaveCount(0);
  await expectShown(page.getByText('Live', { exact: true }));
});

test('a hidden tab closes the stream, and showing it again opens a new one', async ({ page, board }) => {
  const stream = await openBoard(page, board.url);
  const model = await modelOf(page);
  stream.send(hello(model, threeCards()));
  await expectShown(cardIn(page, 'Working', 'working-agent'));
  const opened = plant.streams.length;

  await setHidden(page, true);
  await stream.closed;
  expect(plant.streams.length).toBe(opened);

  await setHidden(page, false);
  const next = await plant.stream(opened + 1);
  next.send(hello(model, [card({ name: 'after-the-tab', column: 'idle', chip: 'idle' })]));
  await expectShown(cardIn(page, 'Idle', 'after-the-tab'));
});

/**
 * Every column of the board lies inside the screen's width: drawn, in the
 * viewport, and with its right edge on screen, not just a sliver of it.
 */
async function expectEveryColumnAcross(page: Page): Promise<void> {
  const width = page.viewportSize()!.width;
  for (const name of COLUMN_NAMES) {
    await expectShown(column(page, name));
    const box = await column(page, name).boundingBox();
    expect(box, `${name} has a box`).not.toBeNull();
    expect(box!.x, `${name} starts on screen`).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width, `${name} ends on a ${width} px screen`).toBeLessThanOrEqual(width);
  }
}

test('every column fits across a 1024 px and a 1200 px screen (PR #85 review)', async ({ page, board }) => {
  for (const width of [1024, 1200]) {
    await page.setViewportSize({ width, height: 800 });
    const stream = await openBoard(page, board.url);
    stream.send(hello(await modelOf(page), threeCards()));
    await expectShown(cardIn(page, 'Done', 'done-agent'));
    await expectEveryColumnAcross(page);
  }

  // Planted control, must fail the check: a minimum width that five
  // columns cannot share on a 1200 px screen, as the board had before
  // (14rem with the old, wider gaps), pushes DONE past the edge.
  await page.evaluate(() => {
    for (const home of document.querySelectorAll('page-home')) {
      for (const col of home.shadowRoot?.querySelector('bw-board')?.shadowRoot?.querySelectorAll('bw-column') ?? []) {
        (col as HTMLElement).style.minWidth = '16rem';
      }
    }
  });
  const failure = await expectEveryColumnAcross(page).then(
    () => null,
    (err: Error) => err,
  );
  expect(failure, 'the check passed with DONE past the edge').not.toBeNull();
  expect(failure?.message).toMatch(/Done ends on a 1200 px screen/);
});

test('planted control, must fail the check: the columns are hidden', async ({ page, board }) => {
  const stream = await openBoard(page, board.url);
  const model = await modelOf(page);
  stream.send(hello(model, threeCards()));
  await expectShown(cardIn(page, 'Working', 'working-agent'));

  // Hide the columns the way a broken stylesheet would.
  await page.evaluate(() => {
    for (const home of document.querySelectorAll('page-home')) {
      const columns = home.shadowRoot?.querySelector('bw-board')?.shadowRoot?.querySelector('.columns');
      if (columns instanceof HTMLElement) columns.style.display = 'none';
    }
  });
  const failure = await expectShown(cardIn(page, 'Working', 'working-agent'), { timeout: 2_000 }).then(
    () => null,
    (err: Error) => err,
  );
  expect(failure, 'the check passed with the columns hidden').not.toBeNull();
  expect(failure?.message).toMatch(/toBeVisible/);
});

test('Done shows Landing, Ready for review and Done with their own cards', async ({ page, board }) => {
  const stream = await openBoard(page, board.url);
  const review = { added: 12, removed: 4, dirty: false, ahead: 2, behind: 0, pr: null, at: Math.floor(Date.now() / 1000) };
  const done = { column: 'done', chip: 'done', project: 'example' } as const;
  const cards = [
    card({ ...done, group: 'landing', name: 'search', branch: 'search', review: {
      ...review, pr: { number: 24, draft: false, checks: 'pass' },
    } }),
    card({ ...done, group: 'review', name: 'filters', branch: 'filters', review: { ...review, dirty: true } }),
    card({ ...done, group: 'done', name: 'docs', branch: 'main' }),
  ];
  stream.send(hello(await modelOf(page), cards));
  const region = column(page, 'Done');
  const inGroup = (label: string, name: string) => region.getByRole('group', { name: label, exact: true })
    .getByRole('article', { name, exact: true });
  for (const [label, name] of [['Landing', 'search'], ['Ready for review', 'filters'], ['Done', 'docs']]) {
    const heading = region.getByRole('heading', { name: label, level: 3, exact: true });
    await heading.scrollIntoViewIfNeeded();
    await expectShown(heading);
    const agent = inGroup(label, name);
    await agent.scrollIntoViewIfNeeded();
    await expectShown(agent);
  }
  await expect(expectShown(inGroup('Landing', 'filters'), { timeout: 350 })).rejects.toThrow();
  await expect(inGroup('Landing', 'search')).toContainText('#24 open');
  await expect(inGroup('Ready for review', 'filters')).toContainText('uncommitted');
  if (process.env.REVIEW_SCREENS) {
    for (const [width, height, colorScheme] of [[1440, 900, 'dark'], [1440, 900, 'light'], [390, 844, 'dark']] as const) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme });
      await region.evaluate(el => el.scrollIntoView({ block: 'start' }));
      await page.screenshot({ path: `${process.env.REVIEW_SCREENS}/${width}-${colorScheme}.png` });
    }
  }
});

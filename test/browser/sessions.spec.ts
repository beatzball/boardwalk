/**
 * The board by tmux session (issues #81 and #102, "Done when"), against a
 * real throwaway roost server with agents in two sessions, `alpha` and
 * `beta`. The chips select what to show (#102):
 *
 * - with nothing selected both sessions show; selecting `alpha` shows only
 *   alpha's cards, and beta's are asserted not visible; adding `beta` shows
 *   both; clearing both shows both again (All), all without a reload;
 * - "All" clears a selection;
 * - a planted control: a filter that shows everything, whatever is
 *   selected, must fail the not-visible check;
 * - the URL and local storage each bring a selection back after a reload;
 * - grouped by session, each card is under its own session's heading;
 * - an agent that needs you, in a session not shown, is still counted;
 * - a bookmarked selection survives opening a card and coming back (PR #90
 *   review);
 * - a session that starts while a selection is on is not shown, and its
 *   chip still counts it and says that its agent needs you.
 *
 * This file starts its own roost server and board, so its sessions never
 * show on another file's board. The board gets a stand-in `claude` that
 * lists no session, so no real Claude Code session is read.
 */
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Browser, Locator, Page } from '@playwright/test';
import { startRoostServer, type FakeAgent, type RoostServer } from '../lib/roost-server.js';
import { expect, startBoard, test, type StartedBoard } from './fixtures.js';
import { expectShown } from './visible.js';

const column = (page: Page, name: string) => page.getByRole('region', { name, exact: true, includeHidden: true });

/** A card, found by its name inside one column. */
const cardIn = (page: Page, columnName: string, cardName: string) =>
  column(page, columnName).getByRole('article', { name: cardName, exact: true, includeHidden: true });

/**
 * A session's chip, by the session's name (its accessible name goes on with
 * its count). Each part of a chip is a flex item, so Chromium puts a space
 * between the count and ", 1 needs you".
 */
const chip = (page: Page, session: string) =>
  page
    .getByRole('group', { name: 'Sessions', exact: true })
    .getByRole('button', { name: new RegExp(`^${session} \\d`) });

const allChip = (page: Page) =>
  page.getByRole('group', { name: 'Sessions', exact: true }).getByRole('button', { name: /^All \d/ });

const groupChip = (page: Page) => page.getByRole('button', { name: 'Group by session', exact: true });

/**
 * The check that a card is not on screen. It must hold for a moment, not
 * once: a card that comes back a beat later is a failure.
 */
async function expectNotShown(el: Locator, opts: { timeout?: number } = {}): Promise<void> {
  await expect(el).toBeHidden({ timeout: opts.timeout ?? 5_000 });
  await new Promise((r) => setTimeout(r, 300));
  await expect(el).toBeHidden({ timeout: 250 });
}

/** Every card of both sessions is on screen. */
async function expectBothShown(page: Page): Promise<void> {
  await expectShown(cardIn(page, 'Working', 'alpha-agent'));
  await expectShown(cardIn(page, 'Attention', 'beta-agent'));
  await expectShown(cardIn(page, 'Done', 'beta-done'));
}

/** Which chips are on: "All", then each session's. */
async function expectPressed(page: Page, pressed: { all: boolean; alpha: boolean; beta: boolean }): Promise<void> {
  await expect(allChip(page)).toHaveAttribute('aria-pressed', String(pressed.all));
  await expect(chip(page, 'alpha')).toHaveAttribute('aria-pressed', String(pressed.alpha));
  await expect(chip(page, 'beta')).toHaveAttribute('aria-pressed', String(pressed.beta));
}

let server: RoostServer;
let finished: FakeAgent;
let board: StartedBoard;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  server = await startRoostServer();
  const bin = path.join(server.dir, 'fake-bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\necho "[]"\n');
  chmodSync(path.join(bin, 'claude'), 0o755);
  const env = { ...server.env, PATH: `${bin}:${server.env.PATH}` };

  const alpha = await server.spawnAgent({ name: 'alpha-agent', tmuxSession: 'alpha' });
  const beta = await server.spawnAgent({ name: 'beta-agent', tmuxSession: 'beta' });
  finished = await server.spawnAgent({ name: 'beta-done', tmuxSession: 'beta' });
  await alpha.working();
  await beta.working();
  await beta.blocked('Bash', { command: 'rm -rf build/' });
  await finished.working();
  await finished.done('Finished.');
  board = await startBoard(server, env);
});

test.afterAll(async () => {
  await board?.stop();
  await server?.stop();
});

/** A page in a fresh context (no local storage) with the board's session. */
async function openOn(browser: Browser, b: StartedBoard): Promise<Page> {
  const context = await browser.newContext();
  await context.addCookies([{ ...b.session, url: b.url, httpOnly: true, sameSite: 'Strict' }]);
  return context.newPage();
}

/**
 * Opens the board and waits until its chips are drawn and the feed is live.
 * Live means the browser's own page has replaced the server-rendered one
 * (#27), so a click lands on a chip that answers it.
 */
async function openBoard(page: Page, search = ''): Promise<void> {
  const res = await page.goto(`${board.url}/${search}`);
  expect(res?.status()).toBe(200);
  await expectShown(chip(page, 'alpha'));
  await expectShown(page.locator('bw-board p.live[data-state="live"]'));
}

test('selected chips show only their sessions; clearing the last one shows every session, without a reload', async ({
  browser,
}) => {
  const page = await openOn(browser, board);
  await openBoard(page);
  // Nothing selected: both sessions show, and "All" is the chip that is on.
  await expectBothShown(page);
  await expectPressed(page, { all: true, alpha: false, beta: false });
  await expect(page.locator('bw-board p.showing')).toHaveText('');

  // A mark only this page load has: a reload would lose it.
  await page.evaluate(() => ((window as unknown as Record<string, unknown>).__sameLoad = true));

  // Select alpha: only alpha's cards.
  await chip(page, 'alpha').click();
  await expectPressed(page, { all: false, alpha: true, beta: false });
  await expectShown(cardIn(page, 'Working', 'alpha-agent'));
  await expectNotShown(cardIn(page, 'Attention', 'beta-agent'));
  await expectNotShown(cardIn(page, 'Done', 'beta-done'));
  // It says what is shown, in words, and the agent that needs you is still
  // counted: in the summary, in ATTENTION, in the tab's title, and on its
  // session's chip.
  await expect(page.locator('bw-board p.showing')).toHaveText('Showing 1 of 2 sessions, 1 of 3 agents');
  await expect(page.locator('bw-board p.summary')).toHaveText('3 agents, 1 needs you, in a hidden session');
  await expectShown(column(page, 'Attention').getByText('1 more in a hidden session', { exact: true }));
  await expect(page).toHaveTitle('(1) boardwalk');
  await expect(chip(page, 'beta')).toHaveAccessibleName(/^beta 2 ?, 1 needs you$/);
  await expect(page).toHaveURL(`${board.url}/?session=alpha`);

  // Add beta: both sessions show.
  await chip(page, 'beta').click();
  await expectPressed(page, { all: false, alpha: true, beta: true });
  await expectBothShown(page);
  await expect(page.locator('bw-board p.showing')).toHaveText('Showing 2 of 2 sessions, 3 of 3 agents');
  await expect(page.locator('bw-board p.summary')).toHaveText('3 agents, 1 needs you');
  await expect(page).toHaveURL(`${board.url}/?session=alpha,beta`);

  // Clear alpha: only beta's cards.
  await chip(page, 'alpha').click();
  await expectPressed(page, { all: false, alpha: false, beta: true });
  await expectNotShown(cardIn(page, 'Working', 'alpha-agent'));
  await expectShown(cardIn(page, 'Attention', 'beta-agent'));
  await expect(page).toHaveURL(`${board.url}/?session=beta`);

  // Clear beta, the last one: every session again, never none.
  await chip(page, 'beta').click();
  await expectPressed(page, { all: true, alpha: false, beta: false });
  await expectBothShown(page);
  await expect(page.locator('bw-board p.showing')).toHaveText('');
  await expect(page.locator('bw-board p.summary')).toHaveText('3 agents, 1 needs you');
  await expect(page).toHaveURL(`${board.url}/`);
  expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__sameLoad)).toBe(true);
  await page.context().close();
});

test('"All" clears a selection', async ({ browser }) => {
  const page = await openOn(browser, board);
  await openBoard(page);
  await chip(page, 'alpha').click();
  await expectNotShown(cardIn(page, 'Attention', 'beta-agent'));
  await chip(page, 'beta').click();
  await expectPressed(page, { all: false, alpha: true, beta: true });

  await allChip(page).click();
  await expectPressed(page, { all: true, alpha: false, beta: false });
  await expectBothShown(page);
  await expect(page).toHaveURL(`${board.url}/`);
  await page.context().close();
});

test('planted control, must fail the check: a filter that shows everything, whatever is selected', async ({
  browser,
}) => {
  const page = await openOn(browser, board);
  await openBoard(page);
  // The plant: the board's filter always shows every session, so a click
  // on a chip changes the address and nothing on screen.
  await page.evaluate(() => {
    const el = document.querySelector('page-home')?.shadowRoot?.querySelector('bw-board') as
      | (HTMLElement & { requestUpdate(): void })
      | null;
    if (!el) throw new Error('no bw-board on the page');
    Object.defineProperty(el, 'filter', {
      configurable: true,
      get: () => ({ only: null, grouped: false }),
      set: () => {},
    });
    el.requestUpdate();
  });
  await chip(page, 'alpha').click();
  await expect(page).toHaveURL(`${board.url}/?session=alpha`);
  const failure = await expectNotShown(cardIn(page, 'Attention', 'beta-agent'), { timeout: 1_500 }).then(
    () => null,
    (err: Error) => err,
  );
  expect(failure, 'the not-shown check passed for a card on screen').not.toBeNull();
  await page.context().close();
});

test('the URL and local storage each bring a selection back after a reload', async ({ browser }) => {
  // The URL alone: a fresh browser, nothing kept.
  const fromLink = await openOn(browser, board);
  await openBoard(fromLink, '?session=alpha');
  await expectShown(cardIn(fromLink, 'Working', 'alpha-agent'));
  await expectNotShown(cardIn(fromLink, 'Attention', 'beta-agent'));
  await expectPressed(fromLink, { all: false, alpha: true, beta: false });
  await fromLink.context().close();

  const page = await openOn(browser, board);
  await openBoard(page);
  await chip(page, 'alpha').click();
  await expectNotShown(cardIn(page, 'Attention', 'beta-agent'));

  await page.reload();
  await expectShown(cardIn(page, 'Working', 'alpha-agent'));
  await expectNotShown(cardIn(page, 'Attention', 'beta-agent'));
  await expectPressed(page, { all: false, alpha: true, beta: false });

  // The plain address: the selection comes from local storage, and the
  // address is written to say so.
  await openBoard(page);
  await expectShown(cardIn(page, 'Working', 'alpha-agent'));
  await expectNotShown(cardIn(page, 'Attention', 'beta-agent'));
  await expectPressed(page, { all: false, alpha: true, beta: false });
  await expect(page).toHaveURL(`${board.url}/?session=alpha`);

  // Control: with nothing kept, the plain address shows every session, so
  // the step above came from local storage.
  await page.evaluate(() => localStorage.clear());
  await openBoard(page);
  await expectBothShown(page);
  await expect(page).toHaveURL(`${board.url}/`);
  await page.context().close();
});

test('grouped by session, each card is under its own session heading', async ({ browser }) => {
  const page = await openOn(browser, board);
  await openBoard(page);
  await groupChip(page).click();
  await expect(groupChip(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(`${board.url}/?group=session`);

  const under = (columnName: string, session: string, cardName: string) =>
    column(page, columnName)
      .getByRole('group', { name: session, exact: true })
      .getByRole('article', { name: cardName, exact: true, includeHidden: true });

  await expectShown(column(page, 'Working').getByRole('heading', { name: 'alpha', exact: true }));
  await expectShown(under('Working', 'alpha', 'alpha-agent'));
  await expectShown(column(page, 'Attention').getByRole('heading', { name: 'beta', exact: true }));
  await expectShown(under('Attention', 'beta', 'beta-agent'));
  // In DONE, inside DONE's own group.
  await expectShown(under('Done', 'beta', 'beta-done'));
  // And not under the other session's heading.
  await expect(page.getByRole('group', { name: 'beta', exact: true }).getByRole('article', { name: 'alpha-agent' })).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'alpha', exact: true }).getByRole('article', { name: 'beta-agent' })).toHaveCount(0);

  // Grouping is kept across a reload, from the URL.
  await page.reload();
  await expectShown(under('Working', 'alpha', 'alpha-agent'));
  await page.context().close();
});

test('a bookmarked selection survives opening a card and coming back', async ({ browser }) => {
  const page = await openOn(browser, board);
  await openBoard(page);
  // What this browser kept is another selection, beta only: a way back
  // that dropped the bookmark's selection would land on it and hide alpha.
  await page.evaluate(() => localStorage.setItem('boardwalk.sessionFilter', '{"only":["beta"],"grouped":false}'));

  await openBoard(page, '?session=alpha');
  await expectShown(cardIn(page, 'Working', 'alpha-agent'));
  await expectNotShown(cardIn(page, 'Attention', 'beta-agent'));

  await cardIn(page, 'Working', 'alpha-agent').getByRole('link', { name: 'alpha-agent', exact: true }).click();
  await expect(page).toHaveURL(/\/card\/[^?]+\?session=alpha$/);
  await expectShown(page.getByRole('heading', { level: 1, name: 'alpha-agent', exact: true }));

  await page.getByRole('link', { name: 'Back to the board', exact: true }).click();
  await expect(page).toHaveURL(`${board.url}/?session=alpha`);
  await expectShown(cardIn(page, 'Working', 'alpha-agent'));
  await expectNotShown(cardIn(page, 'Attention', 'beta-agent'));
  await page.context().close();
});

test('on a phone, every chip is in reach', async ({ browser }) => {
  const page = await openOn(browser, board);
  await page.setViewportSize({ width: 390, height: 800 });
  await openBoard(page);
  await expectShown(chip(page, 'alpha'));
  await chip(page, 'beta').scrollIntoViewIfNeeded();
  await expectShown(chip(page, 'beta'));
  await expectShown(groupChip(page).first());
  await chip(page, 'beta').click();
  await expect(chip(page, 'beta')).toHaveAttribute('aria-pressed', 'true');
  await expectNotShown(cardIn(page, 'Working', 'alpha-agent'));
  await page.context().close();
});

test('read filters count visible cards and explain hidden cards with and without grouping', async ({ browser }) => {
  const page = await openOn(browser, board);
  await openBoard(page);
  await chip(page, 'beta').click();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Unread').click();
  for (const grouped of [false, true]) {
    if (grouped) await groupChip(page).click();
    await expectShown(page.getByText('Showing 0 of 2 sessions, 0 of 3 agents', { exact: true }));
    await expectShown(chip(page, 'beta').locator('.need'));
    await expect(chip(page, 'beta')).toHaveAccessibleName(/^beta 0 ?, 1 needs you$/);
    await expectShown(column(page, 'Attention').getByText('1 more hidden by filters', { exact: true }));
    await expect(page.locator('bw-board p.summary')).toHaveText('3 agents, 1 needs you, hidden by filters');
    await expect(column(page, 'Attention').locator('.empty')).toHaveCount(0);
    await expect(page.getByRole('article')).toHaveCount(0);
  }
  await button('All').click();
  await button('Needs you').click();
  await expectShown(page.getByText('Showing 1 of 2 sessions, 1 of 3 agents', { exact: true }));
  await expectShown(cardIn(page, 'Attention', 'beta-agent'));
  await expectShown(column(page, 'Done').getByText('1 more hidden by filters', { exact: true }));
  await page.context().close();
});

test('unread and needs you compose with session chips, grouping and the N key', async ({ browser }) => {
  const page = await openOn(browser, board);
  await openBoard(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const dot = page.locator('article .unread');
  await expect(dot).toHaveCount(0);
  await finished.working();
  await expectShown(cardIn(page, 'Working', 'beta-done'));
  await finished.blocked('Bash', { command: 'make check' });
  await expectShown(dot);
  await expectShown(button('Next N'));
  await chip(page, 'beta').click();
  await groupChip(page).click();
  await expectShown(button('Unread'));
  await button('Unread').click();
  await button('Needs you').click();
  await expectShown(dot);
  await expectNotShown(cardIn(page, 'Attention', 'beta-agent'));
  await page.keyboard.press('n');
  const link = page.getByRole('link', { name: 'beta-done', exact: true });
  await expect(link).toBeFocused();
  await expect(link).toHaveAccessibleDescription('Unread');
  await expectShown(link);
  // Plant a missing dot to prove the visibility assertion catches it.
  await dot.evaluate(el => el.setAttribute('style', 'display:none'));
  await expect(expectShown(dot, { timeout: 350 })).rejects.toThrow();
  await dot.evaluate(el => el.removeAttribute('style'));
  await button('All').click();
  await button('Needs you').click();
  await allChip(page).click();
  await groupChip(page).click();
  // The two blocked agents are now both shown. A pointer focuses the
  // button before its click, while N leaves focus on the current link.
  const first = page.getByRole('link', { name: 'beta-agent', exact: true });
  await first.focus();
  for (const jump of [() => button('Next N').click(), () => page.keyboard.press('n')]) {
    for (const target of [link, first, link, first]) {
      await jump();
      await expect(target).toBeFocused();
      await expectShown(target);
    }
  }
  const sizes = [[1440, 900, 'dark'], [1440, 900, 'light'], [390, 844, 'dark']] as const;
  for (const [width, height, theme] of sizes) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: theme });
    await expectShown(dot);
    await expectShown(button('Mark all read'));
    await expectShown(button('Next N'));
    await expectShown(button('Unread'));
    await expectShown(button('Needs you'));
    if (process.env.UNREAD_SHOTS) {
      await page.screenshot({ path: process.env.UNREAD_SHOTS + '/' + width + '-' + theme + '.png' });
    }
  }
  const tab = await page.context().newPage();
  await openBoard(tab);
  await link.click();
  await expectShown(page.getByRole('heading', { name: 'beta-done', level: 1 }));
  await expect(tab.locator('article .unread')).toHaveCount(0);
  await finished.working();
  await finished.done('Checked.');
  await expectShown(tab.locator('article .unread'));
  await tab.getByRole('button', { name: 'Mark all read' }).click();
  await expect(tab.locator('article .unread')).toHaveCount(0);
  await page.context().close();
});

// Adds a session the tests above do not count.
test('a session that starts while a selection is on is not shown, and its chip still counts it', async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const page = await openOn(browser, board);
  await openBoard(page, '?session=alpha');
  await expectNotShown(cardIn(page, 'Attention', 'beta-agent'));

  const gamma = await server.spawnAgent({ name: 'gamma-agent', tmuxSession: 'gamma' });
  await gamma.working();
  await gamma.blocked('Bash', { command: 'make deploy' });

  // Its chip arrives without a reload, not selected, with its count and the
  // agent that needs you, so the card is on the board but not shown.
  await expectShown(chip(page, 'gamma'), { timeout: 20_000 });
  await expect(chip(page, 'gamma')).toHaveAccessibleName(/^gamma 1 ?, 1 needs you$/, { timeout: 20_000 });
  await expect(chip(page, 'gamma')).toHaveAttribute('aria-pressed', 'false');
  await expectNotShown(cardIn(page, 'Attention', 'gamma-agent'));
  await expectShown(cardIn(page, 'Working', 'alpha-agent'));
  await expect(page.locator('bw-board p.summary')).toHaveText('4 agents, 2 need you, all in hidden sessions');
  await expect(page).toHaveTitle('(2) boardwalk');

  // Selecting it shows it.
  await chip(page, 'gamma').click();
  await expectShown(cardIn(page, 'Attention', 'gamma-agent'));
  await expect(page).toHaveURL(`${board.url}/?session=alpha,gamma`);
  await page.context().close();
});

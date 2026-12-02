/**
 * The board by tmux session (issue #81, "Done when"), against a real
 * throwaway roost server with agents in two sessions, `alpha` and `beta`:
 *
 * - hiding a session hides its cards (asserted not visible), and showing it
 *   again brings them back without a reload;
 * - a planted control: a filter that hides nothing must fail that check;
 * - the URL and local storage each bring the filter back after a reload;
 * - grouped by session, each card is under its own session's heading;
 * - an agent that needs you, in a hidden session, is still counted;
 * - hiding the last session shown hides it, and the board says no session
 *   is shown (PR #90 review);
 * - a bookmarked filter survives opening a card and coming back (PR #90
 *   review).
 *
 * This file starts its own roost server and board, so its sessions never
 * show on another file's board. The board gets a stand-in `claude` that
 * lists no session, so no real Claude Code session is read.
 */
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Browser, Locator, Page } from '@playwright/test';
import { startRoostServer, type RoostServer } from '../lib/roost-server.js';
import { expect, startBoard, test, type StartedBoard } from './fixtures.js';
import { expectShown } from './visible.js';

const column = (page: Page, name: string) => page.getByRole('region', { name, exact: true, includeHidden: true });

/** A card, found by its name inside one column. */
const cardIn = (page: Page, columnName: string, cardName: string) =>
  column(page, columnName).getByRole('article', { name: cardName, exact: true, includeHidden: true });

/** A session's chip, by the session's name (its accessible name goes on with its count). */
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

let server: RoostServer;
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
  const betaDone = await server.spawnAgent({ name: 'beta-done', tmuxSession: 'beta' });
  await alpha.working();
  await beta.working();
  await beta.blocked('Bash', { command: 'rm -rf build/' });
  await betaDone.working();
  await betaDone.done('Finished.');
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

/** Opens the board and waits until all three agents are drawn. */
async function openBoard(page: Page, search = ''): Promise<void> {
  const res = await page.goto(`${board.url}/${search}`);
  expect(res?.status()).toBe(200);
  await expectShown(chip(page, 'alpha'));
}

test('hiding a session hides its cards, and showing it again brings them back without a reload', async ({
  browser,
}) => {
  const page = await openOn(browser, board);
  await openBoard(page);
  await expectShown(cardIn(page, 'Working', 'alpha-agent'));
  await expectShown(cardIn(page, 'Attention', 'beta-agent'));
  await expectShown(cardIn(page, 'Done', 'beta-done'));
  await expect(chip(page, 'beta')).toHaveAttribute('aria-pressed', 'true');

  // A mark only this page load has: a reload would lose it.
  await page.evaluate(() => ((window as unknown as Record<string, unknown>).__sameLoad = true));

  await chip(page, 'beta').click();
  await expect(chip(page, 'beta')).toHaveAttribute('aria-pressed', 'false');
  await expectNotShown(cardIn(page, 'Attention', 'beta-agent'));
  await expectNotShown(cardIn(page, 'Done', 'beta-done'));
  await expectShown(cardIn(page, 'Working', 'alpha-agent'));

  // It says what is hidden, in words, and the agent that needs you is
  // still counted: in the summary, in ATTENTION, and in the tab's title.
  await expect(page.locator('bw-board p.showing')).toHaveText('Showing 1 of 2 sessions, 1 of 3 agents');
  await expect(page.locator('bw-board p.summary')).toHaveText('3 agents, 1 needs you, in a hidden session');
  await expectShown(column(page, 'Attention').getByText('1 more in a hidden session', { exact: true }));
  await expect(page).toHaveTitle('(1) boardwalk');
  await expect(page).toHaveURL(`${board.url}/?session=alpha`);

  await chip(page, 'beta').click();
  await expectShown(cardIn(page, 'Attention', 'beta-agent'));
  await expectShown(cardIn(page, 'Done', 'beta-done'));
  await expectNotShown(page.locator('bw-board p.showing'));
  await expect(page.locator('bw-board p.summary')).toHaveText('3 agents, 1 needs you');
  await expect(page).toHaveURL(`${board.url}/`);
  expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__sameLoad)).toBe(true);
  await page.context().close();
});

test('planted control, must fail the check: a filter that hides nothing', async ({ browser }) => {
  const page = await openOn(browser, board);
  // Both sessions named: a filter, but one that hides nothing.
  await openBoard(page, '?session=alpha,beta');
  await expectShown(cardIn(page, 'Attention', 'beta-agent'));
  const failure = await expectNotShown(cardIn(page, 'Attention', 'beta-agent'), { timeout: 1_500 }).then(
    () => null,
    (err: Error) => err,
  );
  expect(failure, 'the not-shown check passed for a card on screen').not.toBeNull();
  await page.context().close();
});

test('the URL and local storage each bring the filter back after a reload', async ({ browser }) => {
  // The URL alone: a fresh browser, nothing kept.
  const fromLink = await openOn(browser, board);
  await openBoard(fromLink, '?session=alpha');
  await expectShown(cardIn(fromLink, 'Working', 'alpha-agent'));
  await expectNotShown(cardIn(fromLink, 'Attention', 'beta-agent'));
  await fromLink.context().close();

  const page = await openOn(browser, board);
  await openBoard(page);
  await chip(page, 'beta').click();
  await expectNotShown(cardIn(page, 'Attention', 'beta-agent'));

  await page.reload();
  await expectShown(cardIn(page, 'Working', 'alpha-agent'));
  await expectNotShown(cardIn(page, 'Attention', 'beta-agent'));
  await expect(chip(page, 'beta')).toHaveAttribute('aria-pressed', 'false');

  // The plain address: the filter comes from local storage, and the
  // address is written to say so.
  await openBoard(page);
  await expectShown(cardIn(page, 'Working', 'alpha-agent'));
  await expectNotShown(cardIn(page, 'Attention', 'beta-agent'));
  await expect(page).toHaveURL(`${board.url}/?session=alpha`);

  // Control: with nothing kept, the plain address shows every session, so
  // the step above came from local storage.
  await page.evaluate(() => localStorage.clear());
  await openBoard(page);
  await expectShown(cardIn(page, 'Attention', 'beta-agent'));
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

test('hiding the last session shown hides it, and the board says so', async ({ browser }) => {
  const page = await openOn(browser, board);
  await openBoard(page);
  await chip(page, 'beta').click();
  await expectNotShown(cardIn(page, 'Attention', 'beta-agent'));
  await chip(page, 'alpha').click();
  await expect(chip(page, 'alpha')).toHaveAttribute('aria-pressed', 'false');
  await expect(allChip(page)).toHaveAttribute('aria-pressed', 'false');
  await expectNotShown(cardIn(page, 'Working', 'alpha-agent'));
  await expectNotShown(cardIn(page, 'Attention', 'beta-agent'));
  await expectNotShown(cardIn(page, 'Done', 'beta-done'));
  await expect(page.locator('bw-board p.showing')).toHaveText('Showing no sessions. All 3 agents are hidden.');
  // Still counted: the agent that needs you.
  await expect(page.locator('bw-board p.summary')).toHaveText('3 agents, 1 needs you, in a hidden session');
  await expectShown(column(page, 'Attention').getByText('1 more in a hidden session', { exact: true }));
  await expect(page).toHaveURL(`${board.url}/?session=`);

  await page.reload();
  await expectNotShown(cardIn(page, 'Working', 'alpha-agent'));

  await allChip(page).click();
  await expectShown(cardIn(page, 'Working', 'alpha-agent'));
  await expectShown(cardIn(page, 'Attention', 'beta-agent'));
  await expect(page).toHaveURL(`${board.url}/`);
  await page.context().close();
});

test('a bookmarked filter survives opening a card and coming back', async ({ browser }) => {
  const page = await openOn(browser, board);
  await openBoard(page);
  // What this browser kept is another filter, beta only: a way back that
  // dropped the bookmark's filter would land on it and hide alpha.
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
  await expectNotShown(cardIn(page, 'Attention', 'beta-agent'));
  await page.context().close();
});

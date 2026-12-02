/**
 * The card detail against a real throwaway roost server (issue #8, "Done
 * when"):
 *
 * - open a fake agent's card from the board, see its prompt and its reply,
 *   then record a new reply with `roost reply` as the turn ends, and see it
 *   without a reload;
 * - a reply holding a `<script>` and an `<img onerror>` is drawn as text,
 *   nothing ran, and the browser blocked nothing (so nothing tried to run);
 *   a planted control puts such an element on the page and must fail the
 *   check;
 * - a reply of more than 12 KB is shown whole;
 * - a pane that closes still opens, from its transcript and roost's kept
 *   replies.
 *
 * This file starts its own roost server and board, so its agents never show
 * on another file's board. The board gets a stand-in `claude` that lists no
 * session, so no real Claude Code session is read.
 */
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Browser, Locator, Page } from '@playwright/test';
import { startRoostServer, type FakeAgent, type RoostServer } from '../lib/roost-server.js';
import { expect, startBoard, test, type StartedBoard } from './fixtures.js';
import { expectShown } from './visible.js';

/** The fixture's prompt and reply (test/fixtures/transcripts/claude-turn-typed.jsonl). */
const PROMPT = 'Add a test for the empty list case.';
const REPLY = 'Added the test. All 12 tests pass.';
const NEW_REPLY = 'A second reply, recorded with roost reply as the turn ended.';
const HOSTILE = 'Careful: <script>window.__ran = 1</script> and <img src=x onerror="window.__ran = 2"> are text here.';

/** More than 12 KB, with its first and last lines in paragraphs of their own. */
const LONG_FIRST = 'LONG-START of a very long reply.';
const LONG_LAST = 'LONG-END is the last line of the reply.';
const LONG = `${LONG_FIRST}\n\n${Array.from({ length: 1600 }, (_, i) => `word${i}`).join(' ')}\n\n${LONG_LAST}`;

let server: RoostServer;
let board: StartedBoard;
let talker: FakeAgent;
let hostile: FakeAgent;
let long: FakeAgent;
let leaver: FakeAgent;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  expect(LONG.length).toBeGreaterThan(12 * 1024);
  server = await startRoostServer();
  const bin = path.join(server.dir, 'fake-bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\necho "[]"\n');
  chmodSync(path.join(bin, 'claude'), 0o755);
  const env = { ...server.env, PATH: `${bin}:${server.env.PATH}` };

  talker = await server.spawnAgent({ name: 'talker' });
  hostile = await server.spawnAgent({ name: 'hostile' });
  long = await server.spawnAgent({ name: 'long' });
  leaver = await server.spawnAgent({ name: 'leaver' });
  for (const agent of [talker, leaver]) {
    await agent.working();
    await agent.transcriptAppend('claude-turn-typed.jsonl');
    await agent.done(REPLY);
  }
  await hostile.working();
  await hostile.done(HOSTILE);
  await long.working();
  await long.done(LONG);
  board = await startBoard(server, env);
});

test.afterAll(async () => {
  await board?.stop();
  await server?.stop();
});

/** A page in a fresh context with the board's session. */
async function open(browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  await context.addCookies([{ ...board.session, url: board.url, httpOnly: true, sameSite: 'Strict' }]);
  return context.newPage();
}

async function keyOf(agent: FakeAgent): Promise<string> {
  const key = (await agent.status())?.roost_id;
  if (!key) throw new Error(`${agent.name} has no stable pane ID`);
  return key;
}

const conversation = (page: Page) => page.getByRole('region', { name: 'Conversation' });
const messages = (page: Page) => page.getByRole('list', { name: 'Messages' });
/** One message, found by text only it has. */
const message = (page: Page, text: string): Locator => messages(page).getByRole('listitem').filter({ hasText: text });
const live = (page: Page) => page.locator('bw-detail p.live[data-state="live"]');

test('a card opens from the board, and a new reply shows up without a reload', async ({ browser }) => {
  const page = await open(browser);
  await page.goto(board.url);
  const link = page
    .getByRole('region', { name: 'Done', exact: true })
    .getByRole('article', { name: 'talker', exact: true })
    .getByRole('link', { name: 'talker', exact: true });
  await expectShown(link);
  await link.click();
  await expect(page).toHaveURL(`${board.url}/card/${await keyOf(talker)}`);

  await expectShown(page.getByRole('heading', { name: 'talker', level: 1 }));
  await expectShown(conversation(page).getByText(PROMPT, { exact: true }));
  await expectShown(conversation(page).getByText(REPLY, { exact: true }));
  // roost's reply took the place of the transcript's copy: it is there once.
  await expect(message(page, REPLY)).toContainText('the reply roost recorded, turn 1');
  await expect(live(page)).toHaveCount(1);
  // A mark only this page load has: a reload would lose it.
  await page.evaluate(() => ((window as unknown as Record<string, unknown>).__sameLoad = true));

  // The turn ends as a harness ends one: `roost reply` records the reply,
  // then the badge goes to done. The transcript is not written for this
  // turn, as when roost has a reply before the harness has written it down.
  await talker.working();
  await talker.done(NEW_REPLY);
  await expectShown(conversation(page).getByText(NEW_REPLY, { exact: true }));
  await expect(message(page, NEW_REPLY)).toContainText('the reply roost recorded, turn 2');
  // Turn 1's reply is still there, once, before it: turn 2's did not take its place.
  await expectShown(conversation(page).getByText(REPLY, { exact: true }));
  await expect(message(page, REPLY)).not.toContainText('the reply roost recorded');
  await expectShown(conversation(page).getByText(PROMPT, { exact: true }));
  const words = await messages(page).getByRole('listitem').allTextContents();
  const turn1 = words.findIndex((w) => w.includes(REPLY));
  const turn2 = words.findIndex((w) => w.includes(NEW_REPLY));
  expect(turn1, 'turn 1\'s reply is shown').toBeGreaterThanOrEqual(0);
  expect(turn2, 'turn 2\'s reply comes after turn 1\'s').toBeGreaterThan(turn1);
  expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__sameLoad)).toBe(true);
  await page.context().close();
});

/**
 * Before any page script: every CSP violation is counted. If the reply's
 * HTML had reached the page as markup, the inline handler and the inline
 * script would have been blocked, and counted here.
 */
async function countViolations(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __violations: string[] };
    w.__violations = [];
    document.addEventListener('securitypolicyviolation', (e) => w.__violations.push(e.violatedDirective));
  });
}

/** The check: the reply's words are on screen as text, no element of its own is on the page, nothing ran, nothing was blocked. */
async function expectInert(page: Page): Promise<void> {
  await expectShown(conversation(page).getByText('<script>window.__ran = 1</script>', { exact: false }));
  await expect(conversation(page).getByText('<img src=x onerror="window.__ran = 2">', { exact: false })).toHaveCount(1);
  await expect(messages(page).locator('script, img'), 'an element from the reply is on the page').toHaveCount(0, { timeout: 1_000 });
  const ran = await page.evaluate(() => (window as unknown as Record<string, unknown>).__ran);
  expect(ran, 'something from the reply ran').toBeUndefined();
  const blocked = await page.evaluate(() => (window as unknown as { __violations: string[] }).__violations);
  expect(blocked, 'the browser blocked something from the page').toEqual([]);
}

test('a reply with a script and an img with onerror is text, and nothing ran', async ({ browser }) => {
  const page = await open(browser);
  await countViolations(page);
  await page.goto(`${board.url}/card/${await keyOf(hostile)}`);
  await expectInert(page);
  await page.context().close();
});

test('planted control, must fail the check: an img with onerror on the page', async ({ browser }) => {
  const page = await open(browser);
  await countViolations(page);
  await page.goto(`${board.url}/card/${await keyOf(hostile)}`);
  await expectInert(page);
  // What a renderer that let raw HTML through would have drawn.
  await page.evaluate(() => {
    for (const p of document.querySelectorAll('page-card-key')) {
      const list = p.shadowRoot?.querySelector('bw-detail')?.shadowRoot?.querySelector('ol.messages');
      const li = document.createElement('li');
      li.innerHTML = '<img src="x" onerror="window.__ran = 2">';
      list?.append(li);
    }
  });
  const failure = await expectInert(page).then(
    () => null,
    (err: Error) => err,
  );
  expect(failure, 'the check passed with an img from the reply on the page').not.toBeNull();
  expect(failure?.message).toMatch(/an element from the reply is on the page|the browser blocked something/);
  await page.context().close();
});

test('a reply of more than 12 KB is shown whole', async ({ browser }) => {
  const page = await open(browser);
  await page.goto(`${board.url}/card/${await keyOf(long)}`);
  await expectShown(conversation(page).getByText(LONG_FIRST, { exact: true }));
  const last = conversation(page).getByText(LONG_LAST, { exact: true });
  await last.scrollIntoViewIfNeeded();
  await expectShown(last);
  const words = await message(page, LONG_FIRST).locator('.md').textContent();
  expect(words?.replace(/\s+/g, ' ').trim()).toBe(LONG.replace(/\s+/g, ' ').trim());
  await expect(message(page, LONG_FIRST)).not.toContainText('Cut at');
  await page.context().close();
});

test('a pane that closes still opens, from its transcript and its kept replies', async ({ browser }) => {
  const key = await keyOf(leaver);
  const page = await open(browser);
  await page.goto(`${board.url}/card/${key}`);
  await expectShown(conversation(page).getByText(REPLY, { exact: true }));
  await expect(live(page)).toHaveCount(1);

  await leaver.close();
  // The open page hears the card go, and reads it again.
  await expectShown(page.getByText('This pane has closed.', { exact: false }));
  await expectShown(conversation(page).getByText(PROMPT, { exact: true }));
  await expectShown(conversation(page).getByText(REPLY, { exact: true }));

  // And it opens afresh.
  await page.reload();
  await expectShown(page.getByText('This pane has closed.', { exact: false }));
  await expectShown(conversation(page).getByText(PROMPT, { exact: true }));
  await expectShown(conversation(page).getByText(REPLY, { exact: true }));
  await expect(message(page, REPLY)).toContainText('the reply roost recorded, turn 1');
  await page.context().close();
});

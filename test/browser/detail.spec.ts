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
 * And the order (#88, #84):
 *
 * - the newest message is the first one drawn; a new reply appears at the
 *   top without a reload; "Show earlier messages" is at the bottom and adds
 *   older messages below;
 * - a reader who has scrolled down stays on what they were reading when a
 *   new message goes in above; a planted control turns the page's scrolling
 *   off and must fail the check;
 * - roost's reply from an earlier turn stays in that turn's place, below
 *   the transcript's newer turn, never on top as the newest;
 * - while the next turn runs, roost's earlier reply, shown apart, is below
 *   the list, and the new prompt is on top, in view; a planted control
 *   moves it above the list and must fail the check.
 *
 * This file starts its own roost server and board, so its agents never show
 * on another file's board. The board gets a stand-in `claude` that lists no
 * session, so no real Claude Code session is read.
 */
import { appendFileSync, chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { serializeValue } from '@beatzball/litro/stream';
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

/** follower's two prompts: the first gets LONG as its reply. */
const FOLLOW_FIRST = 'Write the long report.';
const FOLLOW_NEXT = 'Now shorten it to one paragraph.';

let server: RoostServer;
let board: StartedBoard;
let talker: FakeAgent;
let hostile: FakeAgent;
let long: FakeAgent;
let leaver: FakeAgent;
let reader: FakeAgent;
let behind: FakeAgent;
let follower: FakeAgent;
let malformed: FakeAgent;

/** The turns written to reader's transcript so far. */
let readerTurns = 0;
/** More than two pages of messages (100 each), so the earlier pages have something in them. */
const READER_TURNS = 130;

const pad = (n: number) => String(n).padStart(3, '0');
const promptOf = (n: number) => `Prompt number ${pad(n)}`;
const replyOf = (n: number) => `Reply number ${pad(n)}`;

/** One record of a Claude Code transcript, the shape of test/fixtures/transcripts/claude-turn-typed.jsonl. */
function record(agent: FakeAgent, id: string, fields: Record<string, unknown>): string {
  return JSON.stringify({
    parentUuid: null,
    sessionId: agent.sessionId,
    cwd: agent.cwd,
    version: '2.1.334',
    gitBranch: 'main',
    userType: 'external',
    entrypoint: 'cli',
    isSidechain: false,
    uuid: `00000000-0000-4000-b000-${id.padStart(12, '0')}`,
    timestamp: new Date().toISOString(),
    ...fields,
  });
}

function promptRecord(agent: FakeAgent, n: number, text = promptOf(n)): string {
  return record(agent, `1${pad(n)}`, {
    type: 'user',
    message: { role: 'user', content: text },
    origin: { kind: 'human' },
    promptSource: 'typed',
  });
}

function replyRecord(agent: FakeAgent, n: number, text = replyOf(n)): string {
  return [
    record(agent, `2${pad(n)}`, {
      type: 'assistant',
      message: {
        id: `msg_reader${pad(n)}`,
        type: 'message',
        role: 'assistant',
        model: 'claude-fixture',
        content: [{ type: 'text', text }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 5 },
      },
    }),
    record(agent, `3${pad(n)}`, { type: 'system', subtype: 'turn_duration', durationMs: 1000, messageCount: 2, isMeta: false }),
  ].join('\n');
}

/**
 * One more turn for reader, as Claude Code and roost record it: the prompt in
 * the transcript and the badge to working, then the reply in the transcript,
 * and roost's copy of it as the badge goes to done.
 */
async function readerTurn(): Promise<number> {
  const n = ++readerTurns;
  appendFileSync(reader.transcript, `${promptRecord(reader, n)}\n`);
  await reader.working();
  appendFileSync(reader.transcript, `${replyRecord(reader, n)}\n`);
  await reader.done(replyOf(n));
  return n;
}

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
  reader = await server.spawnAgent({ name: 'reader' });
  behind = await server.spawnAgent({ name: 'behind' });
  follower = await server.spawnAgent({ name: 'follower' });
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
  // reader: a long conversation, written at once; roost's copy of the last reply.
  const lines: string[] = [];
  for (readerTurns = 1; readerTurns <= READER_TURNS; readerTurns++) {
    lines.push(promptRecord(reader, readerTurns), replyRecord(reader, readerTurns));
  }
  readerTurns = READER_TURNS;
  writeFileSync(reader.transcript, `${lines.join('\n')}\n`);
  await reader.working();
  await reader.done(replyOf(READER_TURNS));
  // behind: what the design pass drew (#84). roost recorded turn 1's reply;
  // turn 2, a peck, is in the transcript and roost kept no reply for it.
  await behind.working();
  await behind.transcriptAppend('claude-turn-typed.jsonl');
  await behind.done(REPLY);
  await behind.working();
  await behind.transcriptAppend('claude-turn-peck.jsonl');
  await behind.done();
  // follower: one turn whose reply is many screens tall.
  writeFileSync(follower.transcript, `${promptRecord(follower, 1, FOLLOW_FIRST)}\n${replyRecord(follower, 1, LONG)}\n`);
  await follower.working();
  await follower.done(LONG);
  // JSON preserves lone surrogates. Keep the reply in the transcript only
  // so a copy from roost cannot replace it before Markdown rendering (#136).
  malformed = await server.spawnAgent({ name: 'malformed' });
  await malformed.working();
  writeFileSync(malformed.transcript, [
    promptRecord(malformed, 1, 'Prompt \uDC00\uDC00 end'),
    replyRecord(malformed, 1, '**Reply \uDC00\uDC00 end**'),
  ].join('\n') + '\n');
  await malformed.done();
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
  // Newest first (#88): turn 2's reply comes before turn 1's.
  expect(turn2, 'turn 2\'s reply comes before turn 1\'s').toBe(0);
  expect(turn1).toBeGreaterThan(turn2);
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

test('two low surrogates in a transcript still let detail and board render (#136)', async ({ browser }) => {
  const page = await open(browser);
  const detail = await page.goto(`${board.url}/card/${await keyOf(malformed)}`);
  expect(detail?.status()).toBe(200);
  // Check the server's HTML before hydration can hide a failed render.
  expect(await detail!.text()).toContain('<strong>Reply \uFFFD\uFFFD end</strong>');
  await expectShown(conversation(page).getByText(/^Prompt .. end$/));
  await expectShown(conversation(page).locator('strong').filter({ hasText: /^Reply .. end$/ }));

  const home = await page.goto(board.url);
  expect(home?.status()).toBe(200);
  const card = page.getByRole('article', { name: 'malformed', exact: true });
  const prompt = card.getByText(/^Prompt .. end$/);
  // Hydration can replace the card while it scrolls into view.
  await expect(async () => {
    await prompt.scrollIntoViewIfNeeded({ timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
  await expectShown(prompt);
  await page.context().close();
});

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

/** The top of an element in the window, in pixels. */
async function topOf(el: Locator): Promise<number> {
  const box = await el.boundingBox();
  if (!box) throw new Error('the element is not drawn');
  return box.y;
}

/**
 * The check for #88: `newest` is the first message, on screen, and drawn
 * above `older` (by where it is drawn, not only by the order of the list).
 */
async function expectNewestFirst(page: Page, newest: string, older: string): Promise<void> {
  const first = messages(page).getByRole('listitem').first();
  await expect(first).toContainText(newest, { timeout: 2_000 });
  await expectShown(first, { timeout: 2_000 });
  expect(await topOf(message(page, newest)), `${newest} is drawn above ${older}`).toBeLessThan(await topOf(message(page, older)));
}

test('the newest message is drawn first, and a new reply goes in at the top without a reload (#88)', async ({ browser }) => {
  const page = await open(browser);
  await page.goto(`${board.url}/card/${await keyOf(reader)}`);
  const last = readerTurns;
  await expectNewestFirst(page, replyOf(last), promptOf(last));
  await expectNewestFirst(page, replyOf(last), replyOf(last - 1));
  // roost's copy of the last reply took the transcript's place: it is there once.
  await expect(message(page, replyOf(last))).toContainText('the reply roost recorded');
  await expect(live(page)).toHaveCount(1);
  await page.evaluate(() => ((window as unknown as Record<string, unknown>).__sameLoad = true));

  const n = await readerTurn();
  await expectShown(conversation(page).getByText(replyOf(n), { exact: true }));
  await expectNewestFirst(page, replyOf(n), promptOf(n));
  expect(await topOf(message(page, promptOf(n)))).toBeLessThan(await topOf(message(page, replyOf(n - 1))));
  expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__sameLoad)).toBe(true);
  await page.context().close();
});

test('planted control, must fail the check: the list drawn bottom up', async ({ browser }) => {
  const page = await open(browser);
  await page.goto(`${board.url}/card/${await keyOf(reader)}`);
  const last = readerTurns;
  await expectNewestFirst(page, replyOf(last), replyOf(last - 1));
  // The first item of the list, drawn last: what a page that only reversed
  // the list's order in its markup, and not on screen, would look like.
  await page.evaluate(() => {
    for (const p of document.querySelectorAll('page-card-key')) {
      const list = p.shadowRoot?.querySelector('bw-detail')?.shadowRoot?.querySelector('ol.messages');
      if (list instanceof HTMLElement) {
        list.style.display = 'flex';
        list.style.flexDirection = 'column-reverse';
      }
    }
  });
  const failure = await expectNewestFirst(page, replyOf(last), replyOf(last - 1)).then(
    () => null,
    (err: Error) => err,
  );
  expect(failure, 'the check passed with the newest message drawn last').not.toBeNull();
  await page.context().close();
});

/**
 * Scroll down from the newest message until `text`'s message is in view,
 * and say where its top is.
 */
async function readFurtherDown(page: Page, text: string): Promise<number> {
  const el = message(page, text);
  await el.scrollIntoViewIfNeeded();
  await expectShown(el);
  // The newest message is above the window: the reader has scrolled down.
  expect(await topOf(messages(page).getByRole('listitem').first())).toBeLessThan(0);
  return topOf(el);
}

/** The check: `text`'s message is still where the reader saw it, once `newest` is on the page. */
async function expectStill(page: Page, text: string, top: number, newest: string): Promise<void> {
  await expect(message(page, newest)).toHaveCount(1);
  await expect(messages(page).getByRole('listitem').first()).toContainText(newest);
  const now = await topOf(message(page, text));
  expect(Math.abs(now - top), `${text} moved from ${top} to ${now}`).toBeLessThanOrEqual(1);
}

test('a reader who has scrolled down stays where they were when a new message goes in above (#88)', async ({ browser }) => {
  const page = await open(browser);
  await page.goto(`${board.url}/card/${await keyOf(reader)}`);
  await expectNewestFirst(page, replyOf(readerTurns), promptOf(readerTurns));
  const reading = replyOf(readerTurns - 10);
  const top = await readFurtherDown(page, reading);

  const n = await readerTurn();
  await expectStill(page, reading, top, replyOf(n));
  await expectShown(message(page, reading));
  // And the new reply is at the top, for when the reader goes back up.
  await page.evaluate(() => window.scrollTo(0, 0));
  await expectNewestFirst(page, replyOf(n), promptOf(n));
  await page.context().close();
});

test('planted control, must fail the check: the page does not scroll when a message goes in above', async ({ browser }) => {
  const page = await open(browser);
  await page.goto(`${board.url}/card/${await keyOf(reader)}`);
  await expectNewestFirst(page, replyOf(readerTurns), promptOf(readerTurns));
  const reading = replyOf(readerTurns - 10);
  const top = await readFurtherDown(page, reading);
  // What the page would do without keeping the reader's place.
  await page.evaluate(() => {
    window.scrollBy = () => {};
  });

  const n = await readerTurn();
  const failure = await expectStill(page, reading, top, replyOf(n)).then(
    () => null,
    (err: Error) => err,
  );
  expect(failure, 'the check passed though the page did not keep the reader\'s place').not.toBeNull();
  expect(failure?.message).toMatch(/moved from/);
  await page.context().close();
});

test('"Show earlier messages" is at the bottom, and adds the older messages below (#88)', async ({ browser }) => {
  const page = await open(browser);
  await page.goto(`${board.url}/card/${await keyOf(reader)}`);
  // The newest page is the last 50 turns: 100 messages.
  const oldestShown = readerTurns - 49;
  await expectNewestFirst(page, replyOf(readerTurns), promptOf(readerTurns));
  await expect(message(page, promptOf(oldestShown))).toHaveCount(1);
  await expect(message(page, replyOf(oldestShown - 1))).toHaveCount(0);

  const button = conversation(page).getByRole('button', { name: 'Show earlier messages' });
  await button.scrollIntoViewIfNeeded();
  await expectShown(button);
  const last = messages(page).getByRole('listitem').last();
  await expect(last).toContainText(promptOf(oldestShown));
  expect(await topOf(button), 'the button is below the oldest message shown').toBeGreaterThan(await topOf(last));
  const lastTop = await topOf(last);

  await button.click();
  // The page before: the 50 turns before, each drawn below the one after it.
  await expect(message(page, replyOf(oldestShown - 1))).toHaveCount(1);
  await expect(messages(page).getByRole('listitem').last()).toContainText(promptOf(oldestShown - 50));
  expect(await topOf(message(page, replyOf(oldestShown - 1)))).toBeGreaterThan(await topOf(message(page, promptOf(oldestShown))));
  // What the reader was looking at did not move: the older messages went in below.
  expect(Math.abs((await topOf(message(page, promptOf(oldestShown)))) - lastTop)).toBeLessThanOrEqual(1);
  // Still more before them: the button is still at the bottom.
  await expect(button).toHaveCount(1);
  expect(await topOf(button)).toBeGreaterThan(await topOf(messages(page).getByRole('listitem').last()));
  await page.context().close();
});

test('earlier messages stay when a newer read ends after them (CI on PR #96)', async ({ browser }) => {
  const page = await open(browser);
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  try {
    const key = await keyOf(reader);
    await page.goto(`${board.url}/card/${key}`);
    await expectNewestFirst(page, replyOf(readerTurns), promptOf(readerTurns));
    await expect(live(page)).toHaveCount(1);
    // The newest page is the last 50 turns; the page before it, 50 more.
    const oldestShown = readerTurns - 49;

    // Hold the newest responses so a read begins before the click and ends
    // after the earlier page joins the view. Earlier reads and the streaming
    // feed pass through, so cleanup never waits for the feed to end.
    const newestRequest = serializeValue([{ key }]);
    let held = 0;
    await page.route('**/__litro/action/**', async (route) => {
      if (route.request().postData() !== newestRequest) return route.continue();
      held += 1;
      const response = await route.fetch();
      await released;
      await route.fulfill({ response });
    });

    const n = await readerTurn();
    await expect.poll(() => held, { message: 'a read of the newest page began' }).toBeGreaterThan(0);
    const button = conversation(page).getByRole('button', { name: 'Show earlier messages' });
    await button.scrollIntoViewIfNeeded();
    await button.click();
    await expect(message(page, replyOf(oldestShown - 1))).toHaveCount(1);
    await expect(messages(page).getByRole('listitem').last()).toContainText(promptOf(oldestShown - 50));

    // The newer read ends now: the new turn goes on top, and the earlier
    // messages and their cursor stay.
    release();
    await expect(messages(page).getByRole('listitem').first()).toContainText(replyOf(n));
    await expect(message(page, replyOf(oldestShown - 1))).toHaveCount(1);
    await expect(messages(page).getByRole('listitem').last()).toContainText(promptOf(oldestShown - 50));
    // The cursor stayed too: the next click reads on from there, to turn 1.
    await button.click();
    await expect(messages(page).getByRole('listitem').last()).toContainText(promptOf(Math.max(1, oldestShown - 100)));
  } finally {
    // A follow-up read can still be fetching after the expected reply is
    // visible. Drain all handlers before the context disposes their requests.
    release();
    await page.unrouteAll({ behavior: 'wait' });
    await page.context().close();
  }
});

test("roost's reply from an earlier turn stays in that turn's place, under the transcript's newer turn (#84)", async ({ browser }) => {
  const page = await open(browser);
  await page.goto(`${board.url}/card/${await keyOf(behind)}`);
  const peck = 'The plan for the retry is ready.';
  await expectNewestFirst(page, peck, REPLY);
  await expect(message(page, REPLY)).toContainText('the reply roost recorded, turn 1');
  await expect(message(page, peck)).not.toContainText('the reply roost recorded');
  // Once each, and nothing apart.
  await expect(message(page, REPLY)).toHaveCount(1);
  await expect(conversation(page).getByRole('region', { name: 'Earlier reply' })).toHaveCount(0);
  await page.context().close();
});

/** The check: the newest message is first and in view, and the earlier reply is drawn below the list. */
async function expectEarlierBelow(page: Page, newest: string): Promise<void> {
  const earlier = conversation(page).getByRole('region', { name: 'Earlier reply' });
  await expect(earlier).toHaveCount(1);
  await expectNewestFirst(page, newest, FOLLOW_FIRST);
  const last = messages(page).getByRole('listitem').last();
  const lastBox = await last.boundingBox();
  if (!lastBox) throw new Error('the last message is not drawn');
  expect(await topOf(earlier), 'the earlier reply is below the list').toBeGreaterThanOrEqual(lastBox.y + lastBox.height);
}

test("while the next turn runs, roost's earlier reply is below the list, and the new prompt is in view (review of #96)", async ({ browser }) => {
  const page = await open(browser);
  await page.goto(`${board.url}/card/${await keyOf(follower)}`);
  await expectNewestFirst(page, LONG_FIRST, FOLLOW_FIRST);

  // The next prompt: in the transcript, and the badge to working. roost's
  // reply is now turn 1's, stale, and the page shows it apart.
  appendFileSync(follower.transcript, `${promptRecord(follower, 2, FOLLOW_NEXT)}\n`);
  await follower.working();
  await expectEarlierBelow(page, FOLLOW_NEXT);
  await page.context().close();
});

test('planted control, must fail the check: the earlier reply drawn above the list', async ({ browser }) => {
  const page = await open(browser);
  await page.goto(`${board.url}/card/${await keyOf(follower)}`);
  await expectEarlierBelow(page, FOLLOW_NEXT);
  // Where it was before the review: above the list.
  await page.evaluate(() => {
    for (const p of document.querySelectorAll('page-card-key')) {
      const root = p.shadowRoot?.querySelector('bw-detail')?.shadowRoot;
      const list = root?.querySelector('ol.messages');
      const earlier = root?.querySelector('section.other');
      if (list && earlier) list.before(earlier);
    }
  });
  const failure = await expectEarlierBelow(page, FOLLOW_NEXT).then(
    () => null,
    (err: Error) => err,
  );
  expect(failure, 'the check passed with the earlier reply above the list').not.toBeNull();
  await page.context().close();
});

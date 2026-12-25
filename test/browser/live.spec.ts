/**
 * The board against a real throwaway roost server (issue #7, "Done when"):
 * three fake agents, working, blocked and done, each visible in its column;
 * a state change on screen without a reload, within a second (card spec,
 * section 9, "Targets"); an intentional and an unexplained close (#69);
 * a reply that is a peck, in WAITING (#73); a
 * planted control that hides the columns and must fail the check; and, with
 * roost not running or not named, the page draws the board with the warning,
 * not an error page.
 *
 * This file starts its own roost server and boards, so the agents it makes
 * never show on another file's board. The board gets a stand-in `claude` that
 * lists no session, so no real Claude Code session is read.
 */
import { execFileSync } from 'node:child_process';
import { serializeValue } from '@beatzball/litro/stream';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Browser, Page } from '@playwright/test';
import { startRoostServer, type FakeAgent, type RoostServer } from '../lib/roost-server.js';
import { expect, startBoard, test, type StartedBoard } from './fixtures.js';
import { expectShown } from './visible.js';

const column = (page: Page, name: string) => page.getByRole('region', { name, exact: true, includeHidden: true });

/** A card, found by its name inside one column. */
const cardIn = (page: Page, columnName: string, cardName: string) =>
  column(page, columnName).getByRole('article', { name: cardName, exact: true, includeHidden: true });

/** A card inside one of DONE's groups, found by the group's heading. */
const cardInGroup = (page: Page, groupName: string, cardName: string) =>
  column(page, 'Done')
    .getByRole('group', { name: groupName, exact: true, includeHidden: true })
    .getByRole('article', { name: cardName, exact: true, includeHidden: true });

/** The live marker says the feed's `hello` arrived. */
const live = (page: Page) => page.locator('bw-board p.live[data-state="live"]');

let server: RoostServer;
let env: NodeJS.ProcessEnv;
let board: StartedBoard;
let working: FakeAgent;
let blocked: FakeAgent;
let done: FakeAgent;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  server = await startRoostServer();
  const bin = path.join(server.dir, 'fake-bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\necho "[]"\n');
  chmodSync(path.join(bin, 'claude'), 0o755);
  env = { ...server.env, PATH: `${bin}:${server.env.PATH}` };

  working = await server.spawnAgent({ name: 'working-agent' });
  blocked = await server.spawnAgent({ name: 'blocked-agent' });
  done = await server.spawnAgent({ name: 'done-agent' });
  await working.working();
  await blocked.working();
  await blocked.blocked('Bash', { command: 'rm -rf build/' });
  await done.working();
  await done.done('Finished.');
  board = await startBoard(server, env);
});

test.afterAll(async () => {
  await board?.stop();
  await server?.stop();
});

/** A page in a fresh context with the session of board `b`. */
async function openOn(browser: Browser, b: StartedBoard): Promise<Page> {
  const context = await browser.newContext();
  await context.addCookies([{ ...b.session, url: b.url, httpOnly: true, sameSite: 'Strict' }]);
  return context.newPage();
}

test('each agent is visible in its column', async ({ browser }) => {
  const page = await openOn(browser, board);
  await page.goto(board.url);
  await expectShown(cardIn(page, 'Working', 'working-agent'));
  await expectShown(cardIn(page, 'Attention', 'blocked-agent'));
  await expectShown(cardIn(page, 'Done', 'done-agent'));
  await expect(cardIn(page, 'Attention', 'blocked-agent')).toContainText('rm -rf build/');
  await expect(cardIn(page, 'Working', 'done-agent')).toHaveCount(0);
  await page.context().close();
});

test('a state change shows up without a reload, within a second', async ({ browser }) => {
  const page = await openOn(browser, board);
  await page.goto(board.url);
  await expectShown(cardIn(page, 'Done', 'done-agent'));
  await expect(live(page)).toHaveCount(1);
  // A mark only this page load has: a reload would lose it.
  await page.evaluate(() => ((window as unknown as Record<string, unknown>).__sameLoad = true));

  // `roost state working`, run by the agent in its own pane, has returned
  // (the harness sees the agent's answer within 50 ms).
  await done.run('working');
  const t0 = Date.now();
  // Looked for at every frame, in the page, so the number is the board's
  // and not the gaps between a locator's retries (100, 250, 500 ms).
  const seenAt = await page
    .waitForFunction(
      (name) => {
        for (const home of document.querySelectorAll('page-home')) {
          const col = home.shadowRoot?.querySelector('bw-board')?.shadowRoot?.querySelector('bw-column[column="working"]');
          // Cards are drawn in the column's own shadow root (#55); the
          // name is the link in each card's heading.
          for (const link of col?.shadowRoot?.querySelectorAll('article.card h3 a') ?? []) {
            if (link.textContent?.trim() === name) return Date.now();
          }
        }
        return false;
      },
      'done-agent',
      { polling: 'raf', timeout: 5_000 },
    )
    .then((h) => h.jsonValue() as Promise<number>);
  const ms = seenAt - t0;
  process.stderr.write(`live.spec: roost state working to the card visible in WORKING: ${ms} ms\n`);
  await expectShown(cardIn(page, 'Working', 'done-agent'));
  await expect(cardIn(page, 'Done', 'done-agent')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__sameLoad)).toBe(true);
  expect(ms, 'a change on screen within 1 s (card spec, section 9)').toBeLessThan(1_000);
  await page.context().close();
});

test('a deliberate close removes the working card and an unexplained close leaves an ended card (#69)', async ({ browser }) => {
  const closing = await server.spawnAgent({ name: 'closing-agent' });
  const ending = await server.spawnAgent({ name: 'ending-agent' });
  await closing.working();
  await ending.working();
  const page = await openOn(browser, board);
  await page.goto(board.url);
  await expect(live(page)).toHaveCount(1);
  const closingWorking = cardIn(page, 'Working', 'closing-agent');
  const endingWorking = cardIn(page, 'Working', 'ending-agent');
  await closingWorking.scrollIntoViewIfNeeded();
  await expectShown(closingWorking);
  await endingWorking.scrollIntoViewIfNeeded();
  await expectShown(endingWorking);
  const summary = page.locator('bw-board p.summary');
  const agents = Number(/^(\d+) agents?,/.exec(((await summary.textContent()) ?? '').trim())?.[1]);
  expect(agents, 'the summary names a count of agents').toBeGreaterThan(0);

  // Plain close refuses a working badge. Clear the fixture's badge without
  // writing a new state event so the close still follows `working` in the log.
  expect((await server.tmux(['set-option', '-pu', '-t', closing.pane, '@agent_state'])).code).toBe(0);
  expect((await server.roost(['close', closing.pane])).code).toBe(0);
  expect(await closing.expectClosed()).toMatchObject({ from: 'working', reason: 'roost close' });

  // Simulate the removal hook of an older config: it reconciles the closed
  // window without passing evidence of what closed it.
  const boot = (await server.events(ending.pane)).at(-1)!.server;
  expect((await server.tmux(['set-hook', '-gu', 'window-unlinked[98]'])).code).toBe(0);
  try {
    expect((await server.tmux(['kill-window', '-t', ending.pane])).code).toBe(0);
    expect((await server.roost(['events', '--reconcile', server.socket, boot])).code).toBe(0);
    expect(await ending.expectClosed()).toMatchObject({ from: 'working', reason: 'unknown' });
  } finally {
    expect((await server.tmux(['source-file', path.join(server.roostHome, 'tmux/roost.conf')])).code).toBe(0);
  }

  const endedCard = cardInGroup(page, 'Ended unexpectedly', 'ending-agent');
  await endedCard.scrollIntoViewIfNeeded();
  await expectShown(endedCard);
  await expectShown(endedCard.getByText(
    'died: the pane closed while it was working (roost could not determine the close reason)',
    { exact: true },
  ));
  const cardNamed = (name: string) => page.getByRole('article', { name, exact: true, includeHidden: true });
  const expectRemoved = (name: string, timeout?: number) => expect(cardNamed(name)).toHaveCount(0, { timeout });
  await expectRemoved('closing-agent');
  await expect(cardIn(page, 'Attention', 'ending-agent')).toHaveCount(0);
  await expect(cardIn(page, 'Working', 'ending-agent')).toHaveCount(0);
  // The deliberate close reduced the count by one. The unexplained close
  // left one card for that pane, and only the blocked agent needs you.
  await expect(summary).toHaveText(`${agents - 1} agents, 1 needs you`);

  // Planted control: the close without reason evidence must fail the same
  // absence check. Treating the deliberate close that way would fail above.
  const failure = await expectRemoved('ending-agent', 500).then(
    () => null,
    (err: Error) => err,
  );
  expect(failure, 'the absence check passed for the visible ended card').not.toBeNull();
  await page.context().close();
});

test('an agent whose reply is a peck shows in WAITING, with its first question (#73)', async ({ browser }) => {
  // Two Claude Code agents end a turn on the same peck, written by hand
  // (test/fixtures/transcripts). Only the first keeps the peck skill's
  // closing line; the second rewords it, so it is DONE.
  const pecking = await server.spawnAgent({ name: 'peck-agent' });
  const reworded = await server.spawnAgent({ name: 'reworded-agent' });
  for (const [agent, fixture] of [
    [pecking, 'claude-turn-peck.jsonl'],
    [reworded, 'claude-turn-peck-reworded.jsonl'],
  ] as const) {
    await agent.working();
    await agent.transcriptAppend(fixture);
    await agent.done();
  }
  const page = await openOn(browser, board);
  await page.goto(board.url);
  await expectShown(cardIn(page, 'Waiting', 'peck-agent'));
  // The question without its Markdown marks (#77).
  await expectShown(cardIn(page, 'Waiting', 'peck-agent').getByText('Q1 · How many retries', { exact: true }));
  await expect(cardIn(page, 'Done', 'peck-agent')).toHaveCount(0);

  // Planted control, must fail the check: the reworded peck is on screen,
  // in DONE, so the check above found WAITING from the closing line and
  // looked inside that column, not anywhere on the page.
  await expectShown(cardIn(page, 'Done', 'reworded-agent'));
  const failure = await expectShown(cardIn(page, 'Waiting', 'reworded-agent'), { timeout: 2_000 }).then(
    () => null,
    (err: Error) => err,
  );
  expect(failure, 'the check found a card that is not in WAITING').not.toBeNull();
  await page.context().close();
});

test('a crashed pane shows the same exit status on its card and detail (#109)', async ({ browser }) => {
  test.skip(!(await server.tmuxSupportsExitStatus()), 'Native exit details require tmux 3.6 or later');
  const agent = await server.spawnAgent({ name: 'crashed-agent', captureExit: true });
  await agent.working();
  const page = await openOn(browser, board);
  try {
    await page.goto(board.url);
    await expect(live(page)).toHaveCount(1);
    const working = cardIn(page, 'Working', agent.name);
    await working.scrollIntoViewIfNeeded();
    await expectShown(working);
    expect(await agent.close(1)).toMatchObject({ reason: 'exited', exit_status: 1 });

    const ended = cardInGroup(page, 'Ended unexpectedly', agent.name);
    await ended.scrollIntoViewIfNeeded();
    const text = 'died: the pane closed while it was working (exited with status 1)';
    const reason = ended.getByText(text, { exact: true });
    await expectShown(reason);

    // The text stays in the DOM so the control catches a visibility regression.
    await reason.evaluate((element) => { element.style.visibility = 'hidden'; });
    await expect(expectShown(reason, { timeout: 1_000 })).rejects.toThrow(/toBeVisible/);

    await ended.getByRole('link', { name: agent.name, exact: true }).click();
    const detail = page.getByRole('region', { name: 'Card', exact: true });
    await expectShown(detail.getByText(text, { exact: true }));
  } finally {
    await page.context().close();
  }
});

test('roost with asking keeps an older done peck in WAITING (#80)', async ({ browser }) => {
  const asking = await server.spawnAgent({ name: 'asking-status-agent' });
  const peck = await server.spawnAgent({ name: 'done-peck-agent' });
  const finished = await server.spawnAgent({ name: 'finished-status-agent' });
  await asking.working();
  await asking.transcriptAppend('claude-turn-done.jsonl');
  await asking.run('ask', 'done');
  await asking.expectState('asking');
  await peck.working();
  await peck.transcriptAppend('claude-turn-peck.jsonl');
  await peck.done();
  await finished.working();
  await finished.done('Finished.');

  // Start a fresh model so the first paint reads roost's native asking badge
  // beside the peck whose question only exists in the transcript.
  const native = await startBoard(server, env);
  try {
    const page = await openOn(browser, native);
    try {
      await page.goto(native.url);
      const waiting = cardIn(page, 'Waiting', 'asking-status-agent');
      await expectShown(waiting);
      await expect(waiting).toHaveAttribute('data-chip', 'waiting');

      const olderPeck = cardIn(page, 'Waiting', 'done-peck-agent');
      await olderPeck.scrollIntoViewIfNeeded();
      await expectShown(olderPeck.getByText('Q1 · How many retries', { exact: true }));
      await expect(olderPeck).toHaveAttribute('data-chip', 'waiting');

      // A finished turn without a question is the planted control.
      const control = cardIn(page, 'Done', 'finished-status-agent');
      await control.scrollIntoViewIfNeeded();
      await expectShown(control);
      await expect(expectShown(cardIn(page, 'Waiting', 'finished-status-agent'), { timeout: 1_000 })).rejects.toThrow();

      await page.goto(`${native.url}/graph`);
      const graph = page.getByRole('group', { name: 'Agents grouped by session' });
      await expectShown(graph.getByRole('button', { name: /^asking-status-agent, Waiting,/ }));
    } finally {
      await page.context().close();
    }
  } finally {
    await native.stop();
  }
});

test('planted control, must fail the check: the columns are hidden', async ({ browser }) => {
  const page = await openOn(browser, board);
  await page.goto(board.url);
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
  await page.context().close();
});

test('with roost not running, the page draws the board and the warning, not an error page', async ({ browser }) => {
  // A socket path where no server runs: roost answers `running: false`.
  const nowhere = path.join(server.dir, 'stopped');
  mkdirSync(nowhere, { recursive: true });
  const down = await startBoard(server, { ...env, ROOST_SOCKET: path.join(nowhere, 'roost') });
  try {
    const page = await openOn(browser, down);
    const res = await page.goto(down.url);
    expect(res?.status()).toBe(200);
    await expectShown(page.getByRole('list', { name: 'Warnings' }).getByText('roost is not running'));
    await expectShown(column(page, 'Attention'));
    await expect(column(page, 'Attention')).toContainText('Nobody needs you.');
    await expect(page.getByRole('article')).toHaveCount(0);
    await page.context().close();
  } finally {
    await down.stop();
  }
});

test('with no roost named, the page says so in words', async ({ browser }) => {
  const { ROOST_SOCKET_FLAG: _flag, ...unnamed } = env;
  const off = await startBoard(server, unnamed);
  try {
    const page = await openOn(browser, off);
    const res = await page.goto(off.url);
    expect(res?.status()).toBe(200);
    await expectShown(
      page
        .getByRole('list', { name: 'Warnings' })
        .getByText('The board does not know which roost server to read: ROOST_SOCKET_FLAG is not set.', { exact: false }),
    );
    await expectShown(column(page, 'Working'));
    await page.context().close();
  } finally {
    await off.stop();
  }
});

// A status-only update to an open detail should not request the transcript.
test('Done shows Landing, Ready for review and Done from real checkouts, then checks update an open detail', async ({ browser }) => {
  test.setTimeout(120_000);
  const fleet = await startRoostServer();
  let instance: StartedBoard | undefined;
  let tab: Page | undefined;
  try {
    const bin = path.join(fleet.dir, 'bin-review');
    mkdirSync(bin);
    const fake = (name: string, body: string) => writeFileSync(path.join(bin, name), '#!/bin/sh\n' + body, { mode: 0o755 });
    fake('claude', 'echo "[]"');
    const pulls = [
      { number: 24, headRefName: 'search', isCrossRepository: false, isDraft: false, statusCheckRollup: [{ conclusion: 'SUCCESS' }] },
      { number: 25, headRefName: 'main', isCrossRepository: true, isDraft: false, statusCheckRollup: [] },
    ];
    // Keep the pull list out of the first render until the detail has subscribed.
    const gate = path.join(bin, 'gh.release');
    fake('gh', `while [ ! -f "$0.release" ]; do sleep 0.1; done
echo '${JSON.stringify(pulls)}'`);
    const sandbox = { ...fleet.env, PATH: bin + ':' + fleet.env.PATH };
    const agents: FakeAgent[] = [];
    for (const name of ['search', 'filters', 'docs']) {
      const agent = await fleet.spawnAgent({ name });
      const git = (...args: string[]) => execFileSync('git', ['-C', agent.cwd, ...args], { env: sandbox, stdio: 'pipe' });
      git('init', '-q', '-b', name === 'docs' ? 'main' : name);
      writeFileSync(path.join(agent.cwd, 'example'), 'first\n');
      git('add', 'example');
      git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'base');
      git('remote', 'add', 'origin', 'https://github.com/team/demo.git');
      git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      if (name !== 'docs') writeFileSync(path.join(agent.cwd, 'example'), 'one\ntwo\n');
      await agent.working();
      await agent.done('Finished ' + name + '.');
      agents.push(agent);
    }
    instance = await startBoard(fleet, sandbox);
    const page = await openOn(browser, instance);
    tab = page;
    const key = (await agents[0]!.status())?.roost_id;
    if (!key) throw new Error('Missing agent ID');
    await page.goto(instance.url + '/card/' + key);
    const header = page.getByRole('region', { name: 'Card', exact: true });
    const reply = page.getByRole('region', { name: 'Conversation' }).getByText('Finished search.', { exact: true });
    await expectShown(reply);
    await expect(page.locator('bw-detail p.live[data-state="live"]')).toHaveCount(1);
    await expect(header).not.toContainText('#24 open');
    const reads: string[] = [];
    const newest = serializeValue([{ key }]);
    page.on('request', req => {
      if (req.postData() === newest && req.url().includes('/__litro/action/')) reads.push(req.url());
    });
    writeFileSync(gate, '');
    await expectShown(header.getByText('#24 open', { exact: false }));
    await expectShown(reply);
    await page.goto(instance.url);
    // Hydration briefly keeps the server board and the live board together.
    await expect(live(page)).toHaveCount(1);
    await expect(page.locator('bw-board')).toHaveCount(1);
    const region = column(page, 'Done');
    const inGroup = (label: string, name: string) => cardInGroup(page, label, name);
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
        // The filter controls cross-fade for 200 ms when the theme changes.
        await page.waitForTimeout(250);
        await page.screenshot({ path: `${process.env.REVIEW_SCREENS}/${width}-${colorScheme}.png` });
      }
    }
    expect(reads).toHaveLength(0);
  } finally {
    await tab?.context().close();
    await instance?.stop();
    await fleet.stop();
  }
});

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { expectShown } from './browser/visible.js';
import { sampleGraph } from './lib/graph-sample.js';
import { encodeWebp, scratch, test, themes } from './lib/readme-capture.js';
import type { FakeAgent } from './lib/roost-server.js';

// Keep all five sessions on screen and leave space for the transition to Attention.
const keys = new Set([
  'intake', 'dispatch', 'compiler', 'cache',
  'checks', 'gate', 'survey',
]);
const fleet = sampleGraph(0).nodes.filter(({ key }) => keys.has(key));
const columns = new Map([
  ['working', 'Working'], ['idle', 'Idle'], ['done', 'Done'], ['needs-you', 'Attention'],
]);
const prompt = 'Run the compiler tests.';
const reply = 'Ready to run.';
const command = 'npm test';

const card = (page: Page, name: string, column?: string) =>
  (column ? page.getByRole('region', { name: column, exact: true }) : page.locator('bw-board'))
    .getByRole('article', { name, exact: true });
const chip = (page: Page, name: 'Build' | 'All') =>
  page.getByRole('group', { name: 'Sessions', exact: true })
    .getByRole('button', { name: new RegExp(`^${name} \\d`) });

test('record the live board in both themes', async ({ browser, board, roost }) => {
  const agents = new Map<string, FakeAgent>();
  for (const { key, name, session, harness, chip } of fleet) {
    const agent = await roost.spawnAgent({
      name: key,
      windowName: name,
      tmuxSession: session ?? undefined,
      harness: harness ?? undefined,
      workFromHome: true,
    });
    agents.set(key, agent);
    if (chip === 'working') await agent.working();
    if (chip === 'idle') await agent.idle();
    if (chip === 'done') {
      await agent.working();
      await agent.done('Ready for review.');
    }
    if (chip === 'needs-you') {
      await agent.working();
      await agent.blocked('Bash', { command: 'make release' });
    }
  }
  const compiler = agents.get('compiler')!;
  writeFileSync(compiler.transcript, JSON.stringify({
    type: 'user', uuid: 'compiler-prompt', parentUuid: null,
    sessionId: compiler.sessionId, cwd: compiler.cwd, timestamp: new Date().toISOString(),
    origin: { kind: 'human' }, promptSource: 'typed',
    message: { role: 'user', content: prompt },
  }) + '\n');
  await compiler.run(`reply ${JSON.stringify(reply)}`);

  for (const colorScheme of themes) {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, colorScheme, reducedMotion: 'reduce',
    });
    await context.addCookies([{ ...board.session, url: board.url, httpOnly: true, sameSite: 'Strict' }]);
    const page = await context.newPage();
    const directory = join(scratch, `board-${colorScheme}`);
    mkdirSync(directory);
    const frames: string[] = [];
    let frame = 0;
    // Hold each view long enough to read it. The WebP timing stays the same
    // even if the live feed or a page navigation takes longer on another machine.
    const hold = async (ms: number) => {
      const path = join(directory, `frame-${frame++}.png`);
      await page.screenshot({ path, animations: 'disabled' });
      frames.push('-d', String(ms), path);
    };

    try {
      await page.goto(board.url);
      await expectShown(page.locator('bw-board p.live[data-state="live"]'));
      await expect(page.locator('bw-board').getByRole('article')).toHaveCount(fleet.length);
      for (const node of fleet) {
        const column = columns.get(node.chip);
        if (!column) throw new Error(`Unsupported sample state: ${node.chip}`);
        await expect(card(page, node.name, column)).toBeInViewport({ ratio: 1 });
      }
      await hold(2000);

      await compiler.blocked('Bash', { command });
      const attention = card(page, 'Compiler', 'Attention');
      await expectShown(attention);
      await expect(attention).toHaveAttribute('data-chip', 'needs-you');
      await expect(card(page, 'Compiler', 'Working')).toHaveCount(0);
      await expect(card(page, 'Release gate', 'Attention')).toBeInViewport({ ratio: 1 });
      await hold(2400);

      await chip(page, 'Build').click();
      await expect(chip(page, 'Build')).toHaveAttribute('aria-pressed', 'true');
      await expectShown(attention);
      await expect(card(page, 'Survey lead')).toHaveCount(0);
      await hold(1900);

      await chip(page, 'All').click();
      await expect(chip(page, 'All')).toHaveAttribute('aria-pressed', 'true');
      await expectShown(card(page, 'Survey lead', 'Working'));
      await hold(1400);

      await attention.getByRole('link', { name: 'Compiler', exact: true }).click();
      await expectShown(page.getByRole('region', { name: 'Card', exact: true })
        .getByRole('heading', { name: 'Compiler', exact: true }));
      const conversation = page.getByRole('region', { name: 'Conversation' });
      await expectShown(conversation.getByText(prompt, { exact: true }));
      await expectShown(conversation.getByText(reply, { exact: true }));
      await hold(2700);

      await compiler.working();
      await page.getByRole('link', { name: 'Back to the board', exact: true }).click();
      await expectShown(card(page, 'Compiler', 'Working'));
      await hold(1600);
      encodeWebp(`board-${colorScheme}.webp`, directory, frames);
    } finally {
      await context.close();
    }
  }
});

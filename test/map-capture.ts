import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test as base, expect, type Browser, type Page } from '@playwright/test';
import { startBoard, type StartedBoard } from './browser/fixtures.js';
import { expectShown } from './browser/visible.js';
import { startRoostServer } from './lib/roost-server.js';
import { sampleStream } from './lib/sample-stream.js';

const scratch = process.env.BOARDWALK_SCRATCH!;
const output = process.env.BOARDWALK_CAPTURE_DIR!;
const review = process.env.BOARDWALK_CAPTURE_MODE === 'review';
const themes = ['dark', 'light'] as const;
const test = base.extend<object, { board: StartedBoard }>({
  board: [async ({}, use) => {
    const directory = join(scratch, 'capture');
    mkdirSync(directory);
    const roost = await startRoostServer();
    try {
      execFileSync('git', ['-C', directory, 'init', '--quiet'], { env: roost.env });
      cpSync(join(process.env.BOARDWALK_CAPTURE_ROOT!, 'dist'), join(directory, 'dist'), { recursive: true });
      const board = await startBoard(roost, roost.env, directory);
      try {
        await use(board);
      } finally {
        await board.stop();
      }
    } finally {
      await roost.stop();
    }
  }, { scope: 'worker' }],
});

const search = (page: Page) => page.getByRole('searchbox', { name: 'Find an agent or group' });
const fit = (page: Page) => page.getByRole('button', { name: 'Fit all', exact: true });
const vertical = (page: Page) => page.getByRole('button', { name: 'Show groups vertically' });
const horizontal = (page: Page) => page.getByRole('button', { name: 'Show groups horizontally' });
const gate = (page: Page) => page.getByRole('button', { name: /^Release gate, Needs you,/ });
const inspector = (page: Page) => page.getByRole('region', { name: 'Release gate', exact: true });

async function findRelease(page: Page): Promise<void> {
  await search(page).fill('Release');
  await search(page).press('Enter');
  await search(page).blur();
}

async function showSample(
  browser: Browser, board: StartedBoard, theme: 'dark' | 'light', viewport: { width: number; height: number },
  use: (page: Page, stream: Awaited<ReturnType<typeof sampleStream>>) => Promise<void>,
) {
  const context = await browser.newContext({ viewport, colorScheme: theme, deviceScaleFactor: 1 });
  await context.addCookies([{ ...board.session, url: board.url, httpOnly: true, sameSite: 'Strict' }]);
  const page = await context.newPage();
  const stream = await sampleStream(page);
  try {
    if (!review) await page.clock.install();
    await page.goto(`${board.url}/graph`);
    await expectShown(gate(page));
    await expect(page.getByRole('status').filter({ hasText: 'Live graph updates stopped' })).toHaveCount(0);
    await use(page, stream);
  } finally {
    await context.close();
    await stream.close();
  }
}

// The timeline is in milliseconds, with the same fit and controls at the seam.
const tour: { at: number; act: (page: Page) => Promise<void> }[] = [
  { at: 3000, act: findRelease },
  { at: 5000, act: async (page) => { await gate(page).evaluate((node) => node.dispatchEvent(new MouseEvent('click', { bubbles: true }))); } },
  { at: 7000, act: async (page) => { await vertical(page).dispatchEvent('click'); } },
  { at: 9000, act: async (page) => { await page.keyboard.press('Escape'); } },
  { at: 9250, act: async (page) => { await fit(page).dispatchEvent('click'); } },
  { at: 10500, act: async (page) => { await horizontal(page).dispatchEvent('click'); } },
];

async function record(page: Page, stream: Awaited<ReturnType<typeof sampleStream>>, theme: 'dark' | 'light') {
  const directory = join(scratch, theme);
  mkdirSync(directory);
  stream.refresh(await page.evaluate(() => Date.now()));
  await expect(page.locator('.pulse[data-direction="send"]').first()).toHaveCSS('opacity', '1');
  const start = (await page.evaluate(() => Date.now())) + 100;
  await page.clock.pauseAt(start);

  const frames: string[] = [];
  let step = 0;
  const interval = 50;
  for (let at = 0; at < 12_000; at += interval) {
    const next = tour[step];
    if (next && next.at === at) {
      await next.act(page);
      await page.evaluate(() => {
        const active = document.querySelector('page-graph')!.shadowRoot!.activeElement;
        if (active instanceof HTMLElement) active.blur();
      });
      step++;
    }
    // Keep breathing on the same phase either side of the loop.
    const phase = (at % 6000) / 6000 * 7600;
    await page.evaluate((time) => {
      const main = document.querySelector('page-graph')!.shadowRoot!.querySelector('main')!;
      for (const animation of main.getAnimations({ subtree: true })) {
        if (animation instanceof CSSAnimation && animation.animationName === 'breathe') {
          animation.pause();
          animation.currentTime = time;
        }
      }
    }, phase);
    const path = join(directory, `frame-${String(frames.length).padStart(3, '0')}.png`);
    await page.screenshot({ path, timeout: 10_000 });
    frames.push(path);
    await page.clock.runFor(interval);
  }

  await expect(inspector(page)).toBeHidden();
  await expectShown(vertical(page));
  await expect(page.locator('.zoom-level')).toHaveText('100%');

  mkdirSync(output, { recursive: true });
  const file = join(output, `fleet-map-${theme}.webp`);
  for (const quality of [76, 60, 45, 34]) {
    execFileSync('img2webp', ['-loop', '0', '-lossy', '-q', String(quality), '-m', '4',
      '-d', String(interval), ...frames, '-o', file], { cwd: directory, stdio: 'inherit' });
    if (statSync(file).size <= 3_000_000) return;
  }
  throw new Error(`The ${theme} animation exceeds 3 MB`);
}

async function measure(page: Page, stream: Awaited<ReturnType<typeof sampleStream>>) {
  await expect(page.locator('.map .node')).toHaveCount(70);
  await expect(page.locator('.map .edge')).toHaveCount(36);
  const refresh = setInterval(() => stream.refresh(), 2700);
  stream.refresh();
  try {
    const frames = await page.locator('.map').evaluate(async (map) => {
      const box = map.getBoundingClientRect();
      const intervals: number[] = [];
      let previous: number | undefined;
      let zoom = 1;
      for (let i = 0; i <= 432; i++) {
        const now = await new Promise<number>((resolve) => requestAnimationFrame(resolve));
        if (previous !== undefined && i > 60) intervals.push(now - previous);
        previous = now;
        const next = 1.05 + (1 - Math.cos(i * Math.PI / 60)) / 2 * (3.2 - 1.05);
        map.dispatchEvent(new WheelEvent('wheel', {
          ctrlKey: true, cancelable: true, deltaY: -Math.log(next / zoom) / 0.012,
          clientX: box.left + box.width / 2, clientY: box.top + box.height / 2,
        }));
        zoom = next;
      }
      return intervals.sort((a, b) => a - b);
    });
    console.log(`Chromium ${page.context().browser()!.version()}: ${frames.length} frames, median ${frames[185]!.toFixed(1)} ms, p95 ${frames[353]!.toFixed(1)} ms, ${frames.filter((ms) => ms > 25).length} over 25 ms`);
  } finally {
    clearInterval(refresh);
  }
}

for (const theme of themes) {
  test(`${theme} fleet map`, async ({ browser, board }) => {
    await showSample(browser, board, theme, review ? { width: 1440, height: 900 } : { width: 1280, height: 720 },
      async (page, stream) => {
        if (!review) {
          await record(page, stream, theme);
          return;
        }
        await page.screenshot({ path: join(output, `${theme}-horizontal.png`) });
        await vertical(page).click();
        await expectShown(page.getByRole('region', { name: 'Groups', exact: true }));
        await page.screenshot({ path: join(output, `${theme}-vertical.png`) });
        if (theme === 'dark') {
          await horizontal(page).click();
          await fit(page).click();
          await expect(page.locator('.zoom-level')).toHaveText('100%');
          await measure(page, stream);
        }
      });
  });
}

if (review) test('phone inspector', async ({ browser, board }) => {
  await showSample(browser, board, 'dark', { width: 390, height: 844 }, async (page) => {
    await findRelease(page);
    await gate(page).click();
    await expectShown(inspector(page));
    await page.screenshot({ path: join(output, 'phone-dark-inspector.png') });
  });
});

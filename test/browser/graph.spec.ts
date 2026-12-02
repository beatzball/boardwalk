import { test, expect } from './fixtures.js';
import { expectShown } from './visible.js';

const desktopMap = 'svg.map-desktop';
const coordinatorLabel = { name: 'Coordinator, Working, Control', exact: true, includeHidden: true };

test('the fleet graph draws the sample and lets you inspect agents', async ({ page, board }) => {
  await page.goto(`${board.url}/graph`);
  const map = page.locator(desktopMap);
  const coordinator = map.getByRole('button', coordinatorLabel);
  await expectShown(page.getByRole('heading', { name: 'Fleet graph', exact: true }));
  await expectShown(coordinator);
  await expect(map.getByRole('button')).toHaveCount(40);
  await expectShown(map.getByRole('button', { name: 'Release gate, Needs you, Release' }));
  await expectShown(map.locator('.edge.related .track'));

  await expectShown(page.getByRole('heading', { name: 'Release gate', exact: true }));
  await coordinator.press('Enter');
  await expectShown(page.getByRole('heading', { name: 'Coordinator', exact: true }));
  await expectShown(page.getByRole('button', { name: 'Sent to Compiler' }));
  await page.getByRole('button', { name: 'Sent to Compiler' }).click();
  await expectShown(page.getByRole('heading', { name: 'Compiler', exact: true }));
  await page.getByRole('button', { name: /Checks replied/ }).click();
  await expectShown(page.getByRole('heading', { name: 'Checks', exact: true }));

  await expectShown(map.locator('.pulse').first());
  await page.getByRole('button', { name: 'Pause motion' }).click();
  await expect(map.locator('.pulse').first()).toBeHidden();
  await page.getByRole('button', { name: 'Resume motion' }).click();
  await expectShown(map.locator('.pulse').first());
});

test('the phone map keeps all agents in view with reduced motion', async ({ page, board }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`${board.url}/graph`);
  const map = page.getByRole('group', { name: 'Agents grouped by session' });
  const agents = map.getByRole('button');
  await expect(agents).toHaveCount(40);
  for (const agent of await agents.all()) await expectShown(agent);
  await expect(map.locator('.pulse').first()).toBeHidden();
  await expect(map.locator('.halo').first()).toBeHidden();
  await expectShown(page.getByRole('heading', { name: 'Release gate', exact: true }));
  await map.getByRole('button', { name: 'Survey lead, Working, Research' }).click();
  await expectShown(page.getByRole('heading', { name: 'Survey lead', exact: true }));
});

test('planted control, hidden agents must fail the visibility check', async ({ page, board }) => {
  await page.goto(`${board.url}/graph`);
  const coordinator = page.locator(desktopMap).getByRole('button', coordinatorLabel);
  await expectShown(coordinator);
  await coordinator.evaluate((node) => {
    node.closest('svg')!.setAttribute('style', 'visibility: hidden');
  });

  const failure = await expectShown(coordinator, { timeout: 1_000 }).then(
    () => null,
    (error: Error) => error,
  );
  expect(failure?.message).toMatch(/toBeVisible/);
});

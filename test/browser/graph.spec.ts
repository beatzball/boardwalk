import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sampleGraph } from '../lib/graph-sample.js';
import { test, expect } from './fixtures.js';
import { expectShown } from './visible.js';

test('a roost send lights a link to the working receiver and its reply travels back', async ({ page, board, roost }) => {
  const sender = await roost.spawnAgent({ name: 'graph-sender' });
  const receiver = await roost.spawnAgent({ name: 'graph-receiver', acceptPrompts: true });
  const from = await sender.idle();
  const to = await receiver.idle();
  expect(from.roost_id).toBeTruthy();
  expect(to.roost_id).toBeTruthy();

  await page.goto(board.url);
  const graphLink = page.getByRole('link', { name: 'Fleet graph', exact: true });
  await expectShown(graphLink);
  await graphLink.click();
  await expectShown(page.getByRole('heading', { name: 'Fleet graph', exact: true }));
  const map = page.getByRole('group', { name: 'Agents grouped by session' });
  const senderNode = map.getByRole('button', { name: /^graph-sender, Idle,/ });
  const receiverIdle = map.getByRole('button', { name: /^graph-receiver, Idle,/ });
  await expectShown(senderNode);
  await expectShown(receiverIdle);
  await expect(map.getByRole('img')).toHaveCount(0);

  await sender.run(`send ${JSON.stringify([to.roost_id, `pane:${from.roost_id}`, 'Check the sample.'])}`);
  const receiverWorking = map.getByRole('button', { name: /^graph-receiver, Working,/ });
  await expectShown(receiverWorking);
  const link = map.getByRole('img', { name: 'graph-sender to graph-receiver, prompt' });
  await expectShown(link.locator('.track'));
  const pulse = link.locator('.pulse');
  await expect(pulse).toHaveAttribute('data-direction', 'send');
  await expect(pulse).toHaveCSS('opacity', '1');
  await receiverWorking.press('Enter');
  await expectShown(page.getByRole('heading', { name: 'graph-receiver', exact: true }));
  const detail = page.getByRole('link', { name: 'Open card detail' });
  await expectShown(detail);
  await expect(detail).toHaveAttribute('href', `/card/${to.roost_id}`);

  await receiver.run('hook done --stop-hook stop.json {"last_assistant_message":"The sample is ready."}');
  await expectShown(map.getByRole('button', { name: /^graph-receiver, Done,/ }));
  await expectShown(page.getByRole('button', { name: /graph-receiver finished a turn graph-sender/ }));
  await expect(pulse).toHaveAttribute('data-direction', 'reply');
  await expect(pulse).toHaveCSS('opacity', '1');

  await page.getByRole('button', { name: 'Pause motion' }).click();
  await expect(link.locator('.pulse')).toBeHidden();
  await page.getByRole('button', { name: 'Resume motion' }).click();

  await sender.run(`send ${JSON.stringify([to.roost_id, 'external-job', 'Check it again.'])}`);
  await expectShown(receiverWorking);
  await expectShown(page.getByText('external-job', { exact: true }).and(page.locator('.external-sender strong')));
  await expect(map.getByRole('button')).toHaveCount(2);

  // A matching check must fail if the renderer hides the nodes.
  const planted = page.locator('svg.map-desktop').getByRole('button', {
    name: /^graph-sender, Idle,/, includeHidden: true,
  });
  await planted.evaluate((node) => node.closest('svg')!.setAttribute('style', 'visibility: hidden'));
  const failure = await expectShown(planted, { timeout: 1_000 }).then(() => null, (error: Error) => error);
  expect(failure?.message).toMatch(/toBeVisible/);
});

test('a real fan-out joins the owner and worker from roost', async ({ page, board, roost }) => {
  const lead = await roost.spawnAgent({ name: 'fanout-lead' });
  const owner = await lead.idle();
  const task = join(roost.dir, 'graph-fanout-task.md');
  writeFileSync(task, 'Check the sample.\n');
  await page.goto(`${board.url}/graph`);
  const map = page.getByRole('group', { name: 'Agents grouped by session' });
  await expectShown(map.getByRole('button', { name: /^fanout-lead, Idle,/ }));

  const created = await roost.roost(['fanout', 'new', '--cwd', lead.cwd, '--from', `pane:${owner.roost_id}`]);
  expect(created.code, created.stderr).toBe(0);
  const id = created.stdout.trim();
  const worker = await roost.roost([
    'fanout', 'add', '--no-prompt', id, 'graph-worker', task, '/bin/sh', '-c',
    '"$ROOST_HOME/bin/roost" state working && exec sleep 60',
  ]);
  expect(worker.code, worker.stderr).toBe(0);
  await expectShown(map.getByRole('button', { name: /graph-worker, Working,/ }));
  const edge = map.getByRole('img', { name: /fanout-lead to .*graph-worker, fan-out/ });
  await expectShown(edge.locator('.track'));

  const done = await roost.roost(['fanout', 'done', id, 'graph-worker']);
  expect(done.code, done.stderr).toBe(0);
  const waited = await roost.roost(['fanout', 'wait', id, '10']);
  expect(waited.code, waited.stderr).toBe(0);
  await expectShown(page.getByRole('button', { name: /fanout-lead fan-out finished/ }));
});

test('the phone map keeps the 70-node fixture in view with reduced motion', async ({ page, board }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/api/graph', (route) => route.fulfill({
    contentType: 'text/event-stream',
    body: `data: ${JSON.stringify(sampleGraph(Date.now()))}\n\n`,
  }));
  await page.goto(`${board.url}/graph`);
  const map = page.getByRole('group', { name: 'Agents grouped by session' });
  const lead = map.getByRole('button', { name: 'Survey lead, Working, Research' });
  const frozen = await lead.getAttribute('transform');
  const agents = map.getByRole('button');
  await expect(agents).toHaveCount(70);
  for (const agent of await agents.all()) await expectShown(agent);
  await expect(map.locator('.pulse').first()).toBeHidden();
  await expect(map.locator('.working .glow').first()).toHaveCSS('animation-name', 'none');
  await expect(page.getByRole('button', { name: 'Pause motion' })).toBeHidden();
  await lead.press('Enter');
  const selected = page.getByRole('heading', { name: 'Survey lead', exact: true });
  await selected.scrollIntoViewIfNeeded();
  await expectShown(selected);
  await expect(lead).toHaveAttribute('transform', frozen!);
});

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type CDPSession, type Locator, type Page } from '@playwright/test';
import { sampleStream } from '../lib/sample-stream.js';
import { test, expect, startBoard } from './fixtures.js';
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
  await expect(pulse).toHaveAttribute('data-direction', 'reply');
  await expect(pulse).toHaveCSS('opacity', '1');
  await page.locator('.activity-drawer summary').click();
  await expectShown(page.getByRole('button', { name: /graph-receiver finished a turn graph-sender/ }));
  await page.locator('.activity-drawer summary').click();

  await page.getByRole('button', { name: 'Pause motion' }).click();
  await expect(link.locator('.pulse')).toBeHidden();
  await page.getByRole('button', { name: 'Resume motion' }).click();

  await sender.run(`send ${JSON.stringify([to.roost_id, 'external-job', 'Check it again.'])}`);
  await expectShown(receiverWorking);
  await expectShown(page.getByText('external-job', { exact: true }).and(page.locator('.external-sender strong')));
  await expect(map.getByRole('button').and(map.locator('.node'))).toHaveCount(2);

  // A matching check must fail if the renderer hides the nodes.
  const planted = page.locator('svg.map').getByRole('button', {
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
  await page.locator('.activity-drawer summary').click();
  await expectShown(page.getByRole('button', { name: /fanout-lead fan-out finished/ }));
});

const mapOf = (page: Page) => page.getByRole('group', { name: 'Agents grouped by session' });
const fitOf = (page: Page) => page.getByRole('button', { name: 'Fit all', exact: true });

async function controlFails(check: () => Promise<void>, message: RegExp): Promise<void> {
  const error = await check().then(() => undefined, (err: Error) => err);
  expect(error?.message).toMatch(message);
}

async function hide(locator: Locator): Promise<void> {
  await locator.evaluate((element) => element.setAttribute('style', 'visibility: hidden'));
}

test('the map draws its server snapshot with client scripts blocked', async ({ page, roost }) => {
  const agent = await roost.spawnAgent({ name: 'server-map-agent' });
  await agent.idle();
  // A fresh model includes the pane on its first read, even when the worker's
  // shared board has a warm model from preceding tests.
  const seeded = await startBoard(roost, { ...roost.env, ROOST_EXT_STATE: join(roost.dir, 'graph-ssr-state') });
  try {
    await page.context().addCookies([{ ...seeded.session, url: seeded.url, httpOnly: true, sameSite: 'Strict' }]);
    await page.route('**/_litro/**', (route) => route.abort());
    await page.goto(`${seeded.url}/graph`);
    const node = mapOf(page).getByRole('button', { name: /^server-map-agent, Idle,/ });
    await expectShown(node);
    await hide(node);
    await controlFails(() => expectShown(node, { timeout: 800 }), /toHaveCount|toBeVisible/);
  } finally {
    await seeded.stop();
  }
});

const sampleTest = test.extend<{ sample: void }>({
  sample: async ({ page, board }, use) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const stream = await sampleStream(page);
    try {
      await page.goto(`${board.url}/graph`);
      await expectShown(mapOf(page).getByRole('button', { name: /^Coordinator, Working,/ }));
      await use();
    } finally {
      await stream.close();
    }
  },
});

sampleTest('the search hint fits the input on desktop and phone', async ({ page, sample }) => {
  void sample;
  const search = page.getByRole('searchbox', { name: 'Find an agent or group' });
  const checkFits = async () => {
    await expectShown(search);
    const { available, text } = await search.evaluate((element) => {
      const input = element as HTMLInputElement;
      const style = getComputedStyle(input);
      const hintStyle = getComputedStyle(input, '::placeholder');
      const canvas = document.createElement('canvas').getContext('2d')!;
      canvas.font = `${hintStyle.fontWeight} ${hintStyle.fontSize} ${hintStyle.fontFamily}`;
      return {
        available: input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
        text: canvas.measureText(input.placeholder).width,
      };
    });
    expect(text).toBeLessThanOrEqual(available);
  };

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: 'Show groups vertically' }).click();
  await checkFits();
  await page.setViewportSize({ width: 390, height: 844 });
  await checkFits();
  await search.evaluate((element) => element.setAttribute('style', 'width: 48px'));
  await controlFails(checkFits, /toBeLessThanOrEqual/);
});

for (const pinch of [false, true]) {
  sampleTest(`${pinch ? 'ctrl-wheel pinch' : 'wheel step'} zooms around the pointer`, async ({ page, sample }) => {
    void sample;
    const map = mapOf(page);
    const target = map.getByRole('button', { name: /^Coordinator, Working,/ }).locator('.dot');
    await expectShown(target);
    const before = (await target.boundingBox())!;
    const x = before.x + before.width / 2;
    const y = before.y + before.height / 2;
    const deltaY = pinch ? -23 : -120;
    const zoom = () => map.dispatchEvent('wheel', { clientX: x, clientY: y, ctrlKey: pinch, deltaY, cancelable: true });
    const check = async () => {
      await expectShown(target, { timeout: 800 });
      const after = (await target.boundingBox())!;
      expect(after.width).toBeGreaterThan(before.width * 1.2);
      expect(Math.abs(after.x + after.width / 2 - x)).toBeLessThan(1);
      expect(Math.abs(after.y + after.height / 2 - y)).toBeLessThan(1);
    };
    await zoom();
    await check();
    await fitOf(page).click();
    // Plant a canceled wheel before the camera's own listener can see it.
    await map.evaluate((element) => element.addEventListener('wheel', (event) => event.stopImmediatePropagation(), { capture: true }));
    await zoom();
    await controlFails(check, /toBeGreaterThan/);
  });
}

sampleTest('a two-touch pinch keeps zooming after the map captures a finger from an agent', async ({ page, sample }) => {
  void sample;
  const map = mapOf(page);
  const marker = map.getByRole('button', { name: /^Coordinator, Working,/ }).locator('.dot');
  await expectShown(marker);
  const box = (await marker.boundingBox())!;
  const first = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 0 };
  const second = { x: first.x + 90, y: first.y, id: 1 };
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
  await map.evaluate((element) => {
    element.addEventListener('lostpointercapture', (raw) => {
      const event = raw as PointerEvent;
      if ((event.target as Element).closest('.node') && element.hasPointerCapture(event.pointerId)) {
        element.setAttribute('data-agent-capture-transferred', 'true');
      }
    });
  });
  const pinch = async () => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [first] });
    // Move the first finger before the second lands so the browser has
    // processed the node's implicit capture when the map claims the finger.
    const captured = { ...first, x: first.x + 6 };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [captured] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [captured, second] });
    // Deliver the first finger's capture transfer before the second finger
    // spreads far enough to pass the zoom check.
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [first, second] });
    await expect(map).toHaveAttribute('data-agent-capture-transferred', 'true');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [first, { ...second, x: second.x + 60 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const check = async () => {
    await expectShown(marker, { timeout: 800 });
    expect((await marker.boundingBox())!.width).toBeGreaterThan(box.width * 1.4);
  };

  await pinch();
  await check();
  await fitOf(page).click();
  await expect(page.locator('.zoom-level')).toHaveText('100%');
  await map.evaluate((element) => {
    element.removeAttribute('data-agent-capture-transferred');
    // Reproduce the old cleanup when capture leaves the node mid-pinch.
    element.addEventListener('lostpointercapture', (raw) => {
      const event = raw as PointerEvent;
      if ((event.target as Element).closest('.node') && element.hasPointerCapture(event.pointerId)) {
        element.dispatchEvent(new PointerEvent('pointercancel', { pointerId: event.pointerId }));
      }
    });
  });
  await pinch();
  await controlFails(check, /toBeGreaterThan/);
});

sampleTest('Tab brings a clipped agent into view without opening the inspector', async ({ page, sample }) => {
  void sample;
  const map = mapOf(page);
  const agent = map.getByRole('button', { name: /^Coordinator, Working,/ });
  const marker = agent.locator('.dot');
  const zoomAway = async () => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.getByRole('searchbox').fill('Research');
    await page.getByRole('searchbox').press('Enter');
    await expect(marker).not.toBeInViewport();
    await map.getByRole('button', { name: 'Research group', exact: true }).focus();
  };
  const check = () => expectShown(marker, { timeout: 800 });

  await zoomAway();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.keyboard.press('Tab');
  await expect(agent).toBeFocused();
  await check();
  await expect(page.getByRole('region', { name: 'Coordinator', exact: true })).toBeHidden();

  await zoomAway();
  await page.keyboard.press('Tab');
  await expect(agent).toBeFocused();
  await check();

  await zoomAway();
  await agent.evaluate((element) => {
    const matches = element.matches.bind(element);
    element.matches = (selector) => selector !== ':focus-visible' && matches(selector);
  });
  await page.keyboard.press('Tab');
  await expect(agent).toBeFocused();
  await controlFails(check, /toBeInViewport|toBeVisible/);
});

sampleTest('fit all brings every group into view', async ({ page, sample }) => {
  void sample;
  const map = mapOf(page);
  const groups = map.locator('.session-label');
  const check = async () => {
    await expect(groups).toHaveCount(5);
    for (const group of await groups.all()) await expectShown(group, { timeout: 800 });
  };
  await page.getByRole('searchbox').fill('Release');
  await page.getByRole('searchbox').press('Enter');
  await expect(map.locator('.session-label').first()).not.toBeInViewport();
  await fitOf(page).click();
  await check();
  await hide(groups.last());
  await controlFails(check, /toBeVisible/);
});

sampleTest('a chip shows only its group', async ({ page, sample }) => {
  void sample;
  const map = mapOf(page);
  const control = map.getByRole('button', { name: /^Coordinator, Working,/ });
  const gate = map.getByRole('button', { name: /^Release gate, Needs you,/ });
  await expectShown(control);
  await page.getByRole('button', { name: /^Release 14$/ }).click();
  const check = async () => {
    await expectShown(gate, { timeout: 800 });
    await expect(control).toBeHidden({ timeout: 500 });
    await expect(map.getByRole('button').and(map.locator('.node'))).toHaveCount(14);
  };
  await check();
  await fitOf(page).click();
  await controlFails(check, /toBeHidden/);
});

sampleTest('the vertical groups card survives reload and collapses', async ({ page, sample }) => {
  void sample;
  await page.getByRole('button', { name: 'Show groups vertically' }).click();
  const card = page.getByRole('region', { name: 'Groups', exact: true });
  const check = async () => {
    await expectShown(card, { timeout: 800 });
    await expectShown(card.getByRole('button', { name: /^Build 14 Working 4/ }), { timeout: 800 });
  };
  await check();
  await page.reload();
  await check();
  await page.getByRole('button', { name: 'Collapse groups' }).click();
  await expect(card.getByRole('button', { name: /^Build 14/ })).toBeHidden();
  await page.getByRole('button', { name: 'Expand groups' }).click();
  await check();
  await page.getByRole('button', { name: 'Show groups horizontally' }).click();
  await page.reload();
  await controlFails(check, /toHaveCount|toBeVisible/);
});

sampleTest('Escape closes the open inspector', async ({ page, sample }) => {
  void sample;
  const node = mapOf(page).getByRole('button', { name: /^Release gate, Needs you,/ });
  const panel = page.getByRole('region', { name: 'Release gate', exact: true });
  const closed = () => expect(panel).toBeHidden({ timeout: 650 });
  await node.press('Enter');
  await expectShown(panel);
  // The shortcut still works after clicking the background drops keyboard focus.
  await node.evaluate((element) => (element as SVGElement).blur());
  await page.keyboard.press('Escape');
  await closed();
  await node.press('Enter');
  await expectShown(panel);
  await controlFails(closed, /toBeHidden/);
});

sampleTest('the reduced-motion phone renders the full sample and opens a bottom sheet', async ({ page, sample }) => {
  void sample;
  await page.setViewportSize({ width: 390, height: 844 });
  const map = mapOf(page);
  const lead = map.getByRole('button', { name: /^Survey lead, Working, Research/ });
  const frozen = await lead.getAttribute('transform');
  const agents = map.getByRole('button').and(map.locator('.node'));
  await expect(agents).toHaveCount(70);
  for (const agent of await agents.all()) await expectShown(agent);
  await expect(map.locator('.pulse').first()).toBeHidden();
  await expect(map.locator('.working .glow').first()).toHaveCSS('animation-name', 'none');
  await expect(page.getByRole('button', { name: 'Pause motion' })).toBeHidden();
  const overview = page.getByRole('img', { name: /^Overview map/ });
  await expectShown(overview);
  await lead.press('Enter');
  const panel = page.getByRole('region', { name: 'Survey lead', exact: true });
  const check = async () => {
    await expectShown(panel, { timeout: 800 });
    await expectShown(panel.getByRole('heading', { name: 'Survey lead', exact: true }));
    const box = (await panel.boundingBox())!;
    expect(box.x).toBe(0);
    expect(box.width).toBe(390);
    expect(box.y + box.height).toBeCloseTo(844, 0);
  };
  await check();
  await expect(overview).toBeHidden();
  await expect(lead).toHaveAttribute('transform', frozen!);
  await panel.evaluate((element) => element.setAttribute('style', 'bottom: 25px'));
  await controlFails(check, /toBeCloseTo/);
});

sampleTest('selecting a group dims its neighbors and shows its agents and links', async ({ page, sample }) => {
  void sample;
  const map = mapOf(page);
  const release = map.getByRole('button', { name: 'Release group', exact: true });
  const control = map.getByRole('button', { name: 'Control group', exact: true });
  const inspector = page.getByRole('region', { name: 'Release', exact: true });
  await release.locator('.session-tag').click();
  await page.getByRole('button', { name: 'Zoom out', exact: true }).click();

  const check = async () => {
    await expectShown(inspector, { timeout: 800 });
    await expectShown(control.locator('.session-halo'), { timeout: 800 });
    await expect(control).toHaveCSS('opacity', '0.3', { timeout: 500 });
    await expect(release).toHaveCSS('opacity', '1');
    await expectShown(map.getByRole('img', { name: 'Coordinator to Release gate, prompt' }).locator('.track'));
    const agents = inspector.getByRole('list', { name: 'Agents', exact: true });
    await expectShown(agents.getByRole('button').first());
    await expect(agents.getByRole('button').first()).toHaveText('Release gateNeeds you');
    await expectShown(inspector.getByRole('button', { name: 'Control 1 link', exact: true }));
  };
  await check();
  await control.evaluate((group) => group.removeAttribute('data-dimmed'));
  await controlFails(check, /toHaveCSS/);

  // A background click clears selection without changing the filter.
  await map.dispatchEvent('click');
  await expect(inspector).toBeHidden();
  await expectShown(page.getByRole('button', { name: 'All groups 70', exact: true, pressed: true }));
});

sampleTest('Shift-select keeps two groups in the inspector', async ({ page, sample }) => {
  void sample;
  await page.getByRole('button', { name: 'Show groups vertically' }).click();
  const card = page.getByRole('region', { name: 'Groups', exact: true });
  const release = card.getByRole('button', { name: /^Release 14/ });
  const build = card.getByRole('button', { name: /^Build 14/ });
  const inspector = page.getByRole('region', { name: '2 groups selected', exact: true });
  const check = async () => {
    await expectShown(inspector, { timeout: 800 });
    for (const name of ['Release', 'Build']) {
      const heading = inspector.getByRole('heading', { name, exact: true });
      await heading.scrollIntoViewIfNeeded();
      await expectShown(heading);
    }
    await expect(release).toHaveAttribute('aria-pressed', 'true');
    await expect(build).toHaveAttribute('aria-pressed', 'true');
  };

  await release.click();
  await build.click({ modifiers: ['Shift'] });
  await check();
  await build.click();
  await controlFails(check, /toHaveCount|toBeVisible/);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('region', { name: 'Build', exact: true })).toBeHidden();
});

sampleTest('the map shows compact summaries, nodes and links, then names and states as it zooms', async ({ page, sample }) => {
  void sample;
  const map = mapOf(page);
  const coordinator = map.getByRole('button', { name: /^Coordinator, Working,/ });
  const control = map.getByRole('button', { name: 'Control group', exact: true });
  const marker = coordinator.locator('.dot');
  const compact = control.locator('.compact-summary');
  const zoomOut = page.getByRole('button', { name: 'Zoom out', exact: true });
  const zoomIn = page.getByRole('button', { name: 'Zoom in', exact: true });
  const plant = (detail: string) => map.evaluate((element, value) => element.setAttribute('data-detail', value), detail);

  const middle = async () => {
    await expectShown(marker, { timeout: 800 });
    await expectShown(map.getByRole('img', { name: 'Coordinator to Compiler, prompt' }).locator('.track'));
    await expect(coordinator.locator('.node-state')).toBeHidden();
  };
  await middle();
  await plant('compact');
  await controlFails(middle, /toHaveCount|toBeVisible/);
  await fitOf(page).click();

  const far = async () => {
    await expectShown(compact.locator('.compact-name'), { timeout: 800 });
    await expectShown(compact.locator('.compact-count.working text'), { timeout: 800 });
    await expect(compact.locator('.compact-count.working text')).toHaveText('5');
    await expect(marker).toBeHidden();
  };
  await zoomOut.click();
  await zoomOut.click();
  await far();
  await plant('middle');
  await controlFails(far, /toBeVisible/);
  await fitOf(page).click();

  const close = async () => {
    await expectShown(coordinator.locator('.node-label'), { timeout: 800 });
    await expectShown(coordinator.locator('.node-state'), { timeout: 800 });
    await expect(coordinator.locator('.node-state')).toHaveText('Working');
  };
  for (let i = 0; i < 5; i++) await zoomIn.click();
  await close();

  // Offscreen nodes and labels skip paint. Fit reveals the same targets again.
  const remote = map.getByRole('button', { name: /^Release gate, Needs you,/ });
  const remoteGroup = map.getByRole('button', { name: 'Release group', exact: true });
  await expect(remote).toHaveAttribute('data-offscreen', '');
  await expect(remote.locator('.dot')).toBeHidden();
  await expect(remoteGroup.locator('.session-label')).toBeHidden();
  await plant('middle');
  await controlFails(close, /toBeVisible/);
  await fitOf(page).click();
  await expectShown(remote.locator('.dot'));
});

for (const target of ['a halo with a mouse', 'a compact group with touch', 'an agent with a mouse'] as const) {
  sampleTest(`dragging ${target} pans and a click or tap still selects`, async ({ page, sample }) => {
    void sample;
    const map = mapOf(page);
    const touch = target === 'a compact group with touch';
    const agent = target === 'an agent with a mouse';
    let cdp: CDPSession | undefined;
    if (touch) {
      await page.setViewportSize({ width: 390, height: 844 });
      cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
      const zoomOut = page.getByRole('button', { name: 'Zoom out', exact: true });
      await zoomOut.click();
      await zoomOut.click();
      await expect(map).toHaveAttribute('data-detail', 'compact');
    }

    const group = map.getByRole('button', { name: 'Release group', exact: true });
    const node = map.getByRole('button', { name: /^Release gate, Needs you,/ });
    const shape = agent ? node.locator('.dot') : group.locator(touch ? '.compact-halo' : '.session-halo');
    const inspector = page.getByRole('region', { name: agent ? 'Release gate' : 'Release', exact: true });
    const pointOn = (box: { x: number; y: number; width: number; height: number }) =>
      ({ x: box.x + box.width * (agent ? 0.5 : touch ? 0.25 : 0.06), y: box.y + box.height / 2 });
    const checkHit = async (point: { x: number; y: number }) => {
      expect(await shape.evaluate((element, { x, y }) => {
        const hit = (element.getRootNode() as ShadowRoot).elementFromPoint(x, y);
        return element.classList.contains('dot') ? hit?.closest('.node') === element.closest('.node') : hit === element;
      }, point)).toBe(true);
    };

    const drag = async () => {
      await expectShown(shape);
      const box = (await shape.boundingBox())!;
      const start = pointOn(box);
      await checkHit(start);
      const end = { x: start.x + 60, y: start.y + 25 };
      if (cdp) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [end] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        await page.mouse.move(start.x, start.y);
        await page.mouse.down();
        await page.mouse.move(end.x, end.y, { steps: 3 });
        await page.mouse.up();
      }
      return box;
    };

    const checkPan = async (before: { x: number; y: number; width: number }) => {
      await expectShown(shape, { timeout: 800 });
      const after = (await shape.boundingBox())!;
      expect(after.width).toBeCloseTo(before.width, 0);
      expect(after.x).toBeCloseTo(before.x + 60, 0);
      expect(after.y).toBeCloseTo(before.y + 25, 0);
    };

    await checkPan(await drag());
    await expect(inspector).toBeHidden();
    const point = pointOn((await shape.boundingBox())!);
    await checkHit(point);
    if (cdp) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else {
      await page.mouse.click(point.x, point.y);
    }
    await expectShown(inspector);

    // Reset to the same map view, then plant a pointer that cannot move it.
    await page.keyboard.press('Escape');
    await fitOf(page).click();
    if (touch) {
      const zoomOut = page.getByRole('button', { name: 'Zoom out', exact: true });
      await zoomOut.click();
      await zoomOut.click();
    }
    await map.evaluate((element) => {
      for (const name of ['pointermove', 'click']) {
        element.addEventListener(name, (event) => event.stopImmediatePropagation(), { capture: true });
      }
    });
    const before = await drag();
    await controlFails(() => checkPan(before), /toBeCloseTo/);
  });
}

for (const width of [390, 1440]) {
  sampleTest(`compact group text stays readable while zooming out at ${width}px`, async ({ page, sample }) => {
    void sample;
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const map = mapOf(page);
    const names = map.locator('.compact-name');
    const counts = map.locator('.compact-count text');
    const zoomOut = page.getByRole('button', { name: 'Zoom out', exact: true });
    const checkSize = async () => {
      await expectShown(names.first(), { timeout: 800 });
      await expectShown(counts.first(), { timeout: 800 });
      for (const [labels, minimum] of [[names, 11], [counts, 10]] as const) {
        const sizes = await labels.evaluateAll((elements) => elements.map((element) => {
          const scale = (element as SVGGraphicsElement).getScreenCTM()!.a;
          return Math.round(parseFloat(getComputedStyle(element).fontSize) * scale * 100) / 100;
        }));
        expect(Math.min(...sizes)).toBeGreaterThanOrEqual(minimum);
      }
    };

    await zoomOut.click();
    await zoomOut.click();
    await expect(map).toHaveAttribute('data-detail', 'compact');
    await checkSize();
    await zoomOut.click();
    await checkSize();
    await map.locator('.world').evaluate((element) => {
      (element as SVGGraphicsElement).style.setProperty('--summary-content-scale', '1');
    });
    await controlFails(checkSize, /toBeGreaterThanOrEqual/);
  });
}

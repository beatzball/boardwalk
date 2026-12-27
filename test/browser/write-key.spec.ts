import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { createApp, defineEventHandler, toNodeListener } from 'h3';
import { createGate, sessionOf } from '../../server/gate/gate.js';
import { expect, test } from './fixtures.js';
import { Store, stateDir } from '../../server/gate/store.js';
import { canWrite } from '../../server/gate/write.js';
import { SESSION_COOKIE, LINK_PATH } from '../../server/gate/gate.js';

test('a write link clears the address and survives reload, a read link gives no key', async ({ board, roost, page }) => {
  const store = Store.open(stateDir(roost.env));
  const link = (access: 'read' | 'write') =>
    `${board.url}${LINK_PATH}?token=${store.mintLink(Date.now(), access).token}`;
  const key = () => page.evaluate(() => localStorage.getItem('boardwalk.writeKey'));
  try {
    await page.goto(link('read'));
    await expect(page.getByText('Read only. Open a write link to reply.')).toBeVisible();
    expect(await key()).toBeNull();
    await page.goto(link('write'));
    await expect(page.getByRole('heading', { name: 'boardwalk', exact: true }).first()).toBeVisible();
    await expect(page).toHaveURL(board.url + '/');
    await page.reload();
    const cookie = (await page.context().cookies()).find(c => c.name === SESSION_COOKIE)!;
    const session = store.findSession([cookie.value]);
    expect(session.ok && canWrite(store, true, session.id, await key())).toBe(true);
    await page.goto(link('read'));
    await expect(page.getByText('Read only. Open a write link to reply.')).toBeVisible();
    expect(await key()).toBeNull();
    await page.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', { get() { throw new Error('blocked'); } });
    });
    await page.goto(link('write'));
    await expect(page.getByText(/could not save the write key/)).toBeVisible();
    await expect(page).toHaveURL(board.url + '/');
  } finally {
    store.close();
  }
});

test('one browser can stay signed in to the installed and dev boards', async ({ board, roost, page }) => {
  const dev = Store.open(join(stateDir(roost.env), 'dev'));
  const app = createApp();
  app.use(createGate(dev, { dev: true }));
  app.use(defineEventHandler(event => sessionOf(event)));
  const server = createServer(toNodeListener(app));
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await page.goto(board.url);
    const heading = page.getByRole('heading', { name: 'boardwalk', exact: true }).first();
    await expect(heading).toBeVisible();
    await page.goto(`${base}${LINK_PATH}?token=${dev.mintLink().token}`);
    await expect(page.locator('body')).toHaveText(String(dev.auditRows().at(-1)?.session_id));
    await page.goto(board.url);
    await expect(heading).toBeVisible();
  } finally {
    server.close();
    dev.close();
  }
});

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
    await expect(page.getByRole('heading', { name: 'boardwalk', exact: true })).toBeVisible();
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

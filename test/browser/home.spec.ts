/**
 * The home page is drawn, not merely served. And the check that says so has
 * planted controls that must fail, so a green run proves the check ran.
 */
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.js';
import { expectShown } from './visible.js';

const HEADING = 'boardwalk: nothing to show yet';

/**
 * The page's heading. `includeHidden`, so a heading that is there but hidden
 * is found and then judged by whether it is drawn (expectShown), rather than
 * left out of the count by the accessibility tree.
 */
const heading = (page: Page) => page.getByRole('heading', { name: HEADING, exact: true, includeHidden: true });

test('the home page draws its heading', async ({ page, board }) => {
  const res = await page.goto(board.url);
  expect(res?.status()).toBe(200);
  await expectShown(heading(page));
});

// Three pages that answer 200 with the heading in their HTML, so a check of
// the status and the body would pass them, and draw nothing a person sees.
// Each defeats a different part of expectShown, and says which: a part that
// stopped checking would let its plant through.
const planted = [
  {
    // The failure this app is most open to: server-rendered markup inside a
    // declarative shadow root the browser never attaches. The text is in the
    // HTML and never in the page.
    name: 'a shadow root that never attaches',
    failsOn: /toHaveCount/,
    body: `<page-home><template shadowrootmode="planted-bad-mode"><main><h1>${HEADING}</h1></main></template></page-home>`,
  },
  {
    name: 'a heading hidden by its stylesheet',
    failsOn: /toBeVisible/,
    body: `<style>main { display: none }</style><main><h1>${HEADING}</h1></main>`,
  },
  {
    name: 'a heading drawn off the screen',
    failsOn: /toBeInViewport/,
    body: `<style>h1 { position: absolute; left: -9999px }</style><main><h1>${HEADING}</h1></main>`,
  },
];

for (const plant of planted) {
  test(`planted control, must fail the check: ${plant.name}`, async ({ page, board }) => {
    const html = `<!doctype html><html><head><title>planted</title></head><body>${plant.body}</body></html>`;
    await page.route(`${board.url}/planted`, (route) =>
      route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }),
    );
    const res = await page.goto(`${board.url}/planted`);
    expect(res?.status()).toBe(200);
    expect(await res?.text()).toContain(HEADING);

    // Only this may fail here, and it must.
    const failure = await expectShown(heading(page), { timeout: 2_000 }).then(
      () => null,
      (err: Error) => err,
    );
    expect(failure, `the check passed on ${plant.name}`).not.toBeNull();
    expect(failure?.message).toMatch(plant.failsOn);
  });
}

/**
 * The one check every browser test uses to say "this is on screen".
 *
 * AGENTS.md section 9: a page can answer 200 and draw nothing, so a status
 * code proves nothing. This asserts three things of an element, together:
 *
 * - the locator finds exactly one. Two is a bug, not a pass, so pass a
 *   locator that means one thing: a role and a name, not bare text. (The
 *   router repeats a page's heading in a screen-reader status line, so
 *   getByText finds the heading twice on a healthy page.);
 * - it is drawn: a box of some size, not hidden;
 * - it is inside the viewport, where a person would see it.
 *
 * It asks again until all three hold at one moment, or the timeout runs out.
 * That is needed, not a convenience: on load, litro's router puts a new page
 * element into the outlet beside the server-rendered one and removes the old
 * one a few milliseconds later (measured 2026-12-01, litro 0.18.0: two
 * elements for 1 to 6 ms; #27). A check that looked once could land in that
 * gap.
 *
 * test/browser/home.spec.ts plants three pages that answer 200 and draw
 * nothing, one for each part, and proves the check fails on each.
 */
import { expect, type Locator } from '@playwright/test';

export async function expectShown(el: Locator, opts: { timeout?: number } = {}): Promise<void> {
  await expect(async () => {
    await expect(el).toHaveCount(1, { timeout: 250 });
    await expect(el).toBeVisible({ timeout: 250 });
    await expect(el).toBeInViewport({ timeout: 250 });
  }).toPass({ timeout: opts.timeout ?? 10_000 });
}

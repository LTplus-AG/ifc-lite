/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Every control of the schedule toolbar can be reached on a phone. The bar is
 * wider than the screen; it was clipped there, so ten controls and the end of
 * the date could not be reached: the same kind of fault as #14517.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { ViewerState } from '../../apps/viewer/src/store';

declare global { var __ifc_lite_viewer_store__: { getState(): ViewerState }; }

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, locale: 'en-US' });

/** Opens the panel and returns the row that holds the toolbar's controls. */
async function openSchedule(page: Page): Promise<Locator> {
  await page.addInitScript(() => localStorage.setItem('ifclite.extensions.privacy-disclosure.v2', 'e2e acknowledged'));
  await page.goto('/?model=/samples/hello-wall.ifc');
  await page.waitForFunction(() => {
    const state = globalThis.__ifc_lite_viewer_store__?.getState();
    return Boolean(state && state.models.size > 0 && !state.loading);
  }, null, { timeout: 120_000 });
  await page.getByRole('button', { name: 'Panels', exact: true }).click();
  await page.getByRole('button', { name: 'Schedule (Gantt)', exact: true }).click();
  const start = page.getByRole('button', { name: 'Jump to start', exact: true });
  await expect(start).toBeVisible();
  return start.locator('xpath=../..');
}

/** Both ends of the control are on screen with nothing on top. */
const inReach = (control: Locator) => control.evaluate((el) => {
  const box = el.getBoundingClientRect();
  const y = box.y + box.height / 2;
  return [box.left + 3, box.right - 3].every((x) => el.contains(document.elementFromPoint(x, y)));
});

test('a tap on the edge button brings the last toolbar control into reach', async ({ page }) => {
  const bar = await openSchedule(page);
  const last = bar.locator('button').last();
  const more = page.locator('[data-scroll-button="end"]').filter({ visible: true });
  expect(await inReach(last)).toBe(false);
  await expect(async () => {
    // The button goes once the end is reached, possibly between the check and the tap.
    if (await more.count()) await more.tap({ timeout: 1_000 });
    expect(await inReach(last)).toBe(true);
  }).toPass({ timeout: 15_000 });
  await expect(more).toHaveCount(0);
  await expect(page.locator('[data-scroll-button="start"]').filter({ visible: true })).toHaveCount(1);
});

test('from the keyboard every toolbar control comes fully into view', async ({ page }) => {
  const bar = await openSchedule(page);
  const controls = bar.locator('button:enabled, input:enabled');
  const count = await controls.count();
  expect(count).toBeGreaterThan(5);
  await controls.first().focus();
  for (let i = 0; i < count; i++) {
    const control = controls.nth(i);
    await expect(control).toBeFocused();
    await expect.poll(() => inReach(control), { message: `control ${i + 1} of ${count} is in view` }).toBe(true);
    await page.keyboard.press('Tab');
  }
});

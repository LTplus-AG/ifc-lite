/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Every control of the schedule toolbar can be reached on a phone. The bar is
 * wider than the screen; it was clipped there, so ten controls and the end of
 * the date could not be reached: the same kind of fault as #14517. The time
 * slider sits inside the scrolling bar, so a finger has to work on both.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { ViewerState } from '../../apps/viewer/src/store';

declare global { var __ifc_lite_viewer_store__: { getState(): ViewerState }; }

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, locale: 'en-US', timezoneId: 'UTC' });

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

/** One task, so playback, the time slider and the task controls work. */
async function loadSchedule(page: Page): Promise<void> {
  await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().setScheduleData({
    hasSchedule: true, workSchedules: [], sequences: [],
    tasks: [{
      expressId: 0, globalId: 'task', name: 'Walls', isMilestone: false, childGlobalIds: [],
      productExpressIds: [], productGlobalIds: [], controllingScheduleGlobalIds: [],
      taskTime: { scheduleStart: '2027-01-04T08:00:00', scheduleFinish: '2027-01-24T08:00:00' },
    }],
  }));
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
  await loadSchedule(page);
  await expect(bar.getByRole('slider', { name: 'Playback position' })).toBeEnabled();
  await expect(bar.getByRole('button', { name: 'Play', exact: true })).toBeEnabled();
  await expect(bar.getByRole('button', { name: 'Add task', exact: true })).toBeEnabled();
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

/** A real finger drag, so the browser itself decides between scrolling and the control. */
async function swipe(page: Page, from: { x: number; y: number }, dx: number): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y: from.y }] });
  await touch('touchStart', from.x);
  for (let step = 1; step <= 10; step++) await touch('touchMove', from.x + (dx * step) / 10);
  await touch('touchEnd');
  await cdp.detach();
}

test('a finger moves the date on the time slider and scrolls the bar beside it', async ({ page }) => {
  const bar = await openSchedule(page);
  await loadSchedule(page);
  const slider = bar.getByRole('slider', { name: 'Playback position' });
  await expect(slider).toBeEnabled();
  const date = slider.locator('xpath=following-sibling::span');
  // Where the slider starts on screen: it moves only when the bar scrolls.
  const sliderX = async () => (await slider.boundingBox())!.x;
  await expect(date).toHaveText('Jan 4, 2027');

  // The handle sits at the left end of the track.
  const track = (await slider.boundingBox())!;
  await swipe(page, { x: track.x + 8, y: track.y + track.height / 2 }, 50);
  await expect(date).toHaveText(/^Jan 1\d, 2027$/);
  expect(await sliderX()).toBe(track.x);

  const moved = await slider.inputValue();
  const label = (await date.boundingBox())!;
  await swipe(page, { x: label.x + label.width / 2, y: label.y + label.height / 2 }, -80);
  await expect.poll(sliderX).toBeLessThan(track.x - 30);
  expect(await slider.inputValue()).toBe(moved);
});

test.describe('on the narrowest phone', () => {
  test.use({ viewport: { width: 320, height: 568 } });

  test('the animation settings open inside the screen', async ({ page }) => {
    const bar = await openSchedule(page);
    await bar.getByRole('button', { name: 'Animation settings', exact: true }).click();
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    // Measured once the opening animation, which scales the menu, is over.
    await expect.poll(() => menu.evaluate((el) => {
      const { left, right, top, bottom } = el.getBoundingClientRect();
      return el.getAnimations().length === 0 && left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight && el.scrollWidth <= el.clientWidth;
    })).toBe(true);
  });
});

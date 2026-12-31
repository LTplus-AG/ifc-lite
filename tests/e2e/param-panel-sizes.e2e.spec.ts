/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The parameter panel at the narrowest docked width and on a phone: a value can be typed, its result is in view, and
 * every button can be pressed. A label wider than the pane was cut off, as the pane scrolls only downwards.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { paramPanelEn } from '../../apps/viewer/src/i18n/catalogues/param-panel.en';
import { paramPanelDe } from '../../apps/viewer/src/i18n/locales/de/param-panel';
import type { ViewerState } from '../../apps/viewer/src/store';

declare global { var __ifc_lite_viewer_store__: { getState(): ViewerState }; }

const SIZES = [
  { size: 'the narrowest docked pane', viewport: { width: 1024, height: 768 }, locale: 'en-US', text: paramPanelEn },
  // German words are longer.
  { size: 'the narrowest docked pane in German', viewport: { width: 1024, height: 768 }, locale: 'de-DE', text: paramPanelDe },
  { size: 'a phone', viewport: { width: 390, height: 844 }, locale: 'en-US', text: paramPanelEn },
] as const;

async function openModel(page: Page, url: string) {
  await page.addInitScript(() => localStorage.setItem('ifclite.extensions.privacy-disclosure.v2', 'e2e acknowledged'));
  await page.goto(`/?model=${url}`);
  await page.waitForFunction(() => {
    const state = globalThis.__ifc_lite_viewer_store__?.getState();
    return Boolean(state && state.models.size > 0 && !state.loading);
  }, null, { timeout: 120_000 });
  await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().setSidebarWidthPct(0));
}

/** Where a pointer can press `target` as the page stands, all of it in sight. Not `click()`: that scrolls clipped content into view first. */
const pressPoint = (target: Locator) => target.evaluate((el) => {
  const { left, right, top, bottom } = el.getBoundingClientRect();
  const y = (top + bottom) / 2;
  const seen = [left + 3, (left + right) / 2, right - 3].every((x) => el.contains(document.elementFromPoint(x, y)));
  return seen && top >= 0 && bottom <= innerHeight ? { x: (left + right) / 2, y } : null;
});

/** `pressPoint` of a target that has come to rest: a wheel scrolls on after the call that turns it has returned. */
async function restingPoint(page: Page, target: Locator) {
  const top = () => target.evaluate((el) => el.getBoundingClientRect().top);
  for (let before = await top(), still = 0; still < 2;) {
    await page.waitForTimeout(50);
    const now = await top();
    still = now === before ? still + 1 : 0;
    before = now;
  }
  return pressPoint(target);
}

/** Scrolls `area` with the wheel until `target` can be pressed, and returns where. */
async function reach(page: Page, area: Locator, target: Locator, what: string): Promise<{ x: number; y: number }> {
  await expect(target, what).toHaveCount(1);
  const box = await area.boundingBox();
  if (!box) throw new Error('the scroll area has no box');
  let at: { x: number; y: number } | null = null;
  await expect(async () => {
    at = await restingPoint(page, target);
    if (at) return;
    const middle = await target.evaluate((el) => { const { top, bottom } = el.getBoundingClientRect(); return (top + bottom) / 2; });
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, Math.sign(middle - box.y - box.height / 2) * Math.min(120, box.height / 3));
    throw new Error(`${what} cannot be pressed`);
  }).toPass({ timeout: 30_000, intervals: [0] });
  return at!;
}

async function press(page: Page, area: Locator, target: Locator, what: string) {
  const at = await reach(page, area, target, what);
  await page.mouse.click(at.x, at.y);
}

const scrollAreaOf = (inner: Locator) => inner.page().locator('[data-radix-scroll-area-viewport]').filter({ has: inner }).last();

for (const { size, viewport, locale, text } of SIZES) {
  test.describe(size, () => {
    test.use({ viewport, locale });

    test('a parameter can be changed, and restored', async ({ page }) => {
      await openModel(page, '/samples/param-slice.ifcx');
      await page.evaluate(() => {
        const state = globalThis.__ifc_lite_viewer_store__.getState();
        const [modelId, model] = [...state.models][0];
        const { parametric } = model.ifcDataStore as unknown as { parametric: { expressIds: Set<number>; occurrence(id: number): { pin: { definition: string } } } };
        const handle = [...parametric.expressIds].find((id) => parametric.occurrence(id).pin.definition.includes('lever-handle'));
        if (handle === undefined) throw new Error('the sample has no lever handle');
        state.setSelectedEntityId(state.toGlobalId(modelId, handle));
        state.showWorkspacePanel('properties');
      });
      const length = page.locator('[data-param-input="leverLength"] input');
      const area = scrollAreaOf(length);
      await expect(length).toBeAttached();
      const before = await length.inputValue();
      await press(page, area, length, 'the lever length');
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type('150');

      const result = page.locator('output[data-param-status]');
      // A runner without a healthy GPU has the values, but no 3D view that could show them.
      await expect(result).toHaveAttribute('data-param-status', /^(shown|undrawable)$/, { timeout: 60_000 });
      await reach(page, area, result, 'the result');
      for (const input of await page.locator('[data-param-input] :is(input, button)').all()) await reach(page, area, input, 'every input');

      const apply = page.getByRole('button', { name: text['paramPanel.apply'], exact: true });
      await reach(page, area, apply, 'Apply to draft');
      if (await result.getAttribute('data-param-status') === 'shown') {
        await expect(apply).toBeEnabled();
        await press(page, area, apply, 'Apply to draft');
        await expect(result).toHaveText(text['paramPanel.applied'], { timeout: 60_000 });
        await press(page, area, page.getByRole('button', { name: text['paramPanel.undo'], exact: true }), 'Undo');
        await expect(length).toHaveValue(before);
        await press(page, area, length, 'the lever length after undo');
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.type('150');
        await expect(result).toHaveAttribute('data-param-status', 'shown');
      } else {
        await expect(apply).toBeDisabled();
      }
      await press(page, area, page.getByRole('button', { name: String(text['paramPanel.reset']), exact: true }), 'Restore');
      await expect(result).toHaveAttribute('data-param-status', 'file');
      await expect(length).toHaveValue(before);
    });
  });
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Every ribbon command is reachable on a desktop window in every locale: a
 * band wider than the window shows a button on the edge that hides commands,
 * and following it brings the band's last command fully into view, with a
 * button back at the other edge.
 */
import { expect, test, type Page } from '@playwright/test';

const LOCALES = ['en', 'de', 'fr', 'it', 'ru'];
const WIDTHS = [1280, 1440];

async function openModel(page: Page, locale: string) {
  await page.addInitScript((tag) => {
    localStorage.setItem('ifclite.extensions.privacy-disclosure.v2', 'e2e acknowledged');
    localStorage.setItem('ifc-lite:locale', tag);
  }, locale);
  await page.goto('/?model=/samples/building-architecture.ifc');
  await page.waitForFunction(() => {
    const store = (globalThis as typeof globalThis & {
      __ifc_lite_viewer_store__?: { getState(): { models: Map<string, unknown>; loading: boolean; geometryStreamingActive: boolean } };
    }).__ifc_lite_viewer_store__;
    const state = store?.getState();
    return state?.models.size === 1 && !state.loading && !state.geometryStreamingActive;
  }, undefined, { timeout: 180_000 });
}

/** Waits until the band's smooth scroll has stopped (its offset holds for a few frames). */
async function settled(band: ReturnType<Page['locator']>) {
  await band.evaluate((el) => new Promise<void>((resolve) => {
    let last = -1;
    let still = 0;
    const tick = () => {
      still = el.scrollLeft === last ? still + 1 : 0;
      last = el.scrollLeft;
      if (still >= 5) resolve(); else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }));
}

for (const locale of LOCALES) {
  for (const width of WIDTHS) {
    test(`every ribbon command is reachable at ${width}px in ${locale}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await openModel(page, locale);
      const tabs = page.locator('[role="tablist"]').first().getByRole('tab');
      const count = await tabs.count();
      expect(count).toBeGreaterThan(3);
      for (let i = 0; i < count; i++) {
        const tab = tabs.nth(i);
        const name = (await tab.textContent())?.trim();
        await tab.click();
        const frame = page.locator('.scroll-strip-frame:has(.shell-ribbon-band)');
        const band = frame.locator('.shell-ribbon-band');
        const end = frame.locator('[data-scroll-button="end"]');
        const start = frame.locator('[data-scroll-button="start"]');
        const overflow = await band.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
        if (!overflow) {
          await expect(end, `${name}: nothing hidden, no button`).toBeHidden();
          continue;
        }
        // Start every overflowing tab at its beginning, whatever offset the band kept.
        await band.evaluate((el) => { el.scrollLeft = 0; });
        await settled(band);
        await expect(end, `${name}: the band hides commands, so its end shows a button`).toBeVisible();
        await expect(start, `${name}: nothing hidden at the start yet`).toBeHidden();
        for (let step = 0; step < 12 && await end.isVisible(); step++) {
          await end.click();
          await settled(band);
        }
        await expect(end, `${name}: at the end, no end button`).toBeHidden();
        await expect(start, `${name}: at the end, a button back`).toBeVisible();
        const commands = band.locator('button');
        const last = await commands.nth((await commands.count()) - 1).boundingBox();
        const box = await band.boundingBox();
        expect(last && box && last.x >= box.x - 1 && last.x + last.width <= box.x + box.width + 1,
          `${name}: the last command is fully in view`).toBeTruthy();
        await start.click();
        await settled(band);
      }
    });
  }
}

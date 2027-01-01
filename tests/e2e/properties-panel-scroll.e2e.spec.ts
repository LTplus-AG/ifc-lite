/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The property sets stay within reach of the wheel in the Properties panel
 * (#14517). They once had a scroll area of their own below everything else and
 * got only the leftover height: 0 px for an IfcSpace at 1280x720, and for a
 * wall too once the sidebar was split in two.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { ViewerState } from '../../apps/viewer/src/store';

declare global { var __ifc_lite_viewer_store__: { getState(): ViewerState }; }

/** Entities of `building-architecture.ifc`. */
const SPACE = 89;
const WALL = 262;
/** Enough for a set heading and a few rows. */
const USABLE = 150;

async function openPanel(page: Page, expressId: number, split: boolean) {
  await page.goto('/?model=/samples/building-architecture.ifc');
  await page.waitForFunction(() => {
    const s = globalThis.__ifc_lite_viewer_store__?.getState();
    return s?.models.size === 1 && !s.loading && [...s.models.values()].every((m) => m.ifcDataStore);
  }, undefined, { timeout: 120_000 });
  await page.evaluate(({ id, below }) => {
    const s = globalThis.__ifc_lite_viewer_store__.getState();
    if (below) s.setSidebarSecondaryPanel('bcf');
    s.setSelectedEntityIds([id]);
    s.setSelectedEntity({ modelId: [...s.models.keys()][0], expressId: id });
  }, { id: expressId, below: split });
  await expect(page.locator('.properties-tabs-list')).toHaveCount(1);
}

/** Pane box, and the height left for the tab content under the tab bar. */
const measure = (page: Page) => page.locator('.properties-tabs-list').evaluate((tabs) => {
  const pane = tabs.closest('[data-detach-root]');
  if (!pane) throw new Error('the Properties panel is not docked');
  const box = pane.getBoundingClientRect();
  return { x: box.x, bottom: box.bottom, content: Math.max(0, box.bottom - tabs.getBoundingClientRect().bottom) };
});

async function wheelDown(page: Page) {
  const { x, bottom } = await measure(page);
  await page.mouse.move(x + 60, bottom - 25);
  await page.mouse.wheel(0, 3000);
}

/** Wheels in small steps until the heading of the property set and its `IsExternal` row can both be hit. */
async function expectPropertySetReachable(page: Page) {
  const { x, bottom } = await measure(page);
  await page.mouse.move(x + 60, bottom - 25);
  await expect.poll(async () => {
    const hit = await page.evaluate(() => {
      const row = document.querySelector('[data-prop-key$="IsExternal"]');
      const heading = [...document.querySelectorAll('.properties-tabs-list ~ * *')]
        .find((el) => /^Pset_(Space|Wall)Common$/.test(el.textContent?.trim() ?? ''));
      return [heading, row].every((el) => {
        if (!el) return false;
        const box = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(box.x + 30, box.y + box.height / 2));
      });
    });
    if (!hit) await page.mouse.wheel(0, 60);
    return hit;
  }, { intervals: [100], timeout: 30_000 }).toBe(true);
}

/** Every control is on top at its centre, so no sticky element covers it. */
async function expectUncovered(controls: Locator) {
  await expect(controls.first()).toBeVisible();
  await expect.poll(() => controls.evaluateAll((els) => els.filter((el) => {
    const box = el.getBoundingClientRect();
    return !el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  }).map((el) => el.textContent || el.tagName))).toEqual([]);
}

for (const { name, viewport, entity, split, nameStays } of [
  { name: 'a space in a short window', viewport: { width: 1280, height: 720 }, entity: SPACE, split: false, nameStays: true },
  { name: 'a wall in a short window with the sidebar split', viewport: { width: 1280, height: 720 }, entity: WALL, split: true, nameStays: false },
  { name: 'a space in a tall window', viewport: { width: 1440, height: 1200 }, entity: SPACE, split: false, nameStays: true },
]) {
  test.describe(name, () => {
    test.use({ viewport });

    test('the wheel brings the property sets into view, under the find box and the tabs', async ({ page }) => {
      await openPanel(page, entity, split);
      await expectPropertySetReachable(page);
      const pane = page.locator('[data-detach-root]').filter({ has: page.locator('.properties-tabs-list') });
      await wheelDown(page);
      await expect.poll(async () => (await measure(page)).content).toBeGreaterThanOrEqual(USABLE);
      await expect(pane.locator('input[type="search"]')).toBeInViewport({ ratio: 1 });
      await expect(page.locator('.properties-tabs-list')).toBeInViewport({ ratio: 1 });
      await expectUncovered(pane.locator('input[type="search"]'));
      await expectUncovered(page.locator('.properties-tabs-list').getByRole('tab'));
      const title = pane.getByRole('heading', { level: 2 }).last(); // after the panel's own name
      if (nameStays) await expect(title).toBeInViewport({ ratio: 1 });
      else await expect(title).not.toBeInViewport();
    });
  });
}

test('a resize past the height where the name stops staying keeps the reading position', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openPanel(page, WALL, false);
  // Placed by script: a wheel step can still arrive after the position is read.
  const before = await page.locator('.properties-tabs-list').evaluate((tabs) => {
    let el = tabs.parentElement;
    while (el && !(/auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight)) el = el.parentElement;
    el?.scrollTo({ top: 60, behavior: 'instant' });
    return el?.scrollTop ?? 0;
  });
  expect(before).toBeGreaterThan(0);
  const scrollTop = () => page.locator('.properties-tabs-list').evaluate((tabs) => {
    for (let el = tabs.parentElement; el; el = el.parentElement) if (el.scrollTop > 0) return el.scrollTop;
    return 0;
  });
  const title = page.locator('[data-detach-root]').getByRole('heading', { level: 2 }).last(); // after the panel's own name
  await expect(title).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 1280, height: 480 });
  await expect(title).not.toBeInViewport();
  expect(await scrollTop()).toBe(before);
});

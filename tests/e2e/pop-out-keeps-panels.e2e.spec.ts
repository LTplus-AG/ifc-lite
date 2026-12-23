/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Popping a panel out into its own window leaves every other panel visible.
 * A second pop-out once closed the first window in Chrome (#14730), and
 * popping out the upper half of a split sidebar hid the lower half (#14731).
 */
import { expect, test, type Page } from '@playwright/test';
import type { WorkspacePanelId } from '../../apps/viewer/src/lib/panels/registry';
import type { ViewerState } from '../../apps/viewer/src/store';

declare global { var __ifc_lite_viewer_store__: { getState(): ViewerState }; }

test.use({ viewport: { width: 1440, height: 900 } });

async function openViewer(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('ifclite.extensions.privacy-disclosure.v2', 'e2e acknowledged');
    localStorage.setItem('ifc-lite:locale', 'en');
  });
  await page.goto('/?model=/samples/hello-wall.ifc');
  await page.waitForFunction(() => {
    const state = globalThis.__ifc_lite_viewer_store__?.getState();
    return Boolean(state && state.models.size > 0 && !state.loading);
  }, null, { timeout: 120_000 });
}

const show = (page: Page, panel: WorkspacePanelId) => page.evaluate((id) => {
  globalThis.__ifc_lite_viewer_store__.getState().showWorkspacePanel(id);
}, panel);
const popOut = (page: Page) => page.getByRole('button', { name: 'Pop out to another screen', exact: true }).click();
/** The Lens panel's own button, wherever the panel is drawn in this page. */
const lensPanel = (page: Page) => page.getByRole('button', { name: 'New Rule Lens', exact: true });

test('a second popped-out panel leaves the first window open (#14730)', async ({ page }) => {
  await openViewer(page);
  await show(page, 'lens');
  await popOut(page);
  const first = await page.waitForFunction(() => {
    const api = (window as unknown as { documentPictureInPicture?: { window: Window | null } }).documentPictureInPicture;
    return api?.window ?? null; // the case needs picture-in-picture: without it both open as normal windows
  });
  const firstShowsLens = () => first.evaluate((win) => !win!.closed && win!.document.body.innerText.includes('New Rule Lens'));
  await expect.poll(firstShowsLens).toBe(true);

  await show(page, 'bcf');
  const popup = page.waitForEvent('popup', { timeout: 10_000 });
  await popOut(page);
  const second = await popup;
  await expect(second.getByText('No topics yet')).toBeVisible();
  expect(await firstShowsLens()).toBe(true);

  // Closing either window gives that panel back.
  await second.close();
  await first.evaluate((win) => win!.close());
  await expect(page.getByRole('button', { name: /\(popped out\)/ })).toHaveCount(0);
});

test('popping out the upper split panel leaves the lower one in the sidebar (#14731)', async ({ page }) => {
  await openViewer(page);
  await show(page, 'properties');
  await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().setSidebarSecondaryPanel('lens'));
  await expect(lensPanel(page)).toBeVisible();
  await popOut(page);
  await expect(page.getByRole('button', { name: 'Information (popped out)' }).or(page.getByRole('button', { name: 'Properties (popped out)' }))).toBeVisible();
  await expect(lensPanel(page)).toBeVisible();

  // The lone panel can be split again and stays the upper half.
  await page.getByRole('button', { name: 'Split panel', exact: true }).click();
  await page.getByRole('menuitem', { name: /^BCF/ }).click();
  await expect(lensPanel(page)).toBeVisible();
  await expect(page.getByText('No topics yet')).toBeVisible();
});

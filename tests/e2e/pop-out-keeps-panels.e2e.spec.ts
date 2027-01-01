/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Popping a panel out into its own window leaves every other panel visible.
 * A second pop-out once closed the first window in Chrome (#14730), and
 * popping out the upper half of a split sidebar hid the lower half (#14731).
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { clickPanelWindowCommand } from './panel-header.helpers';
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
const popOut = (page: Page) => clickPanelWindowCommand(page, 'Pop out to another screen');
/** The Lens panel's own button, wherever the panel is drawn in this page. */
const lensPanel = (page: Page) => page.getByRole('button', { name: 'New coloring by rules', exact: true });

const railIcon = (page: Page, name: string) => page.locator('[data-activity-bar]').getByRole('button', { name, exact: true });
/** The handle between the two halves of a split sidebar. */
const divider = (page: Page) => page.getByRole('separator', { name: 'Resize split', exact: true });
/** A panel's heading: unlike its content, it never scrolls past the divider. */
const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true, level: 2 });
async function top(element: Locator) {
  await expect(element).toBeVisible();
  return (await element.boundingBox())!.y;
}
/** Properties above Lens in the sidebar, then Properties in its own window. */
async function popOutAboveLens(page: Page) {
  await show(page, 'properties');
  await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().setSidebarSecondaryPanel('lens'));
  await expect(lensPanel(page)).toBeVisible();
  await popOut(page);
  await expect(railIcon(page, 'Properties (popped out)')).toBeVisible();
  await expect(lensPanel(page)).toBeVisible();
}
/** The picture-in-picture window, which Playwright does not report as a page. */
const pipWindow = (page: Page) => page.waitForFunction(() => {
  const api = (window as unknown as { documentPictureInPicture?: { window: Window | null } }).documentPictureInPicture;
  return api?.window ?? null; // these cases need picture-in-picture: without it every panel opens in a normal window
});

test('a second popped-out panel leaves the first window open (#14730)', async ({ page }) => {
  await openViewer(page);
  await show(page, 'lens');
  await popOut(page);
  const first = await pipWindow(page);
  const firstShowsLens = () => first.evaluate((win) => !win!.closed && win!.document.body.innerText.includes('New coloring by rules'));
  await expect.poll(firstShowsLens).toBe(true);

  await show(page, 'bcf');
  const popup = page.waitForEvent('popup', { timeout: 10_000 });
  await popOut(page);
  const second = await popup;
  await expect(second.getByText('No issues yet')).toBeVisible();
  expect(await firstShowsLens()).toBe(true);

  // The sidebar has room for one: BCF, popped out last, returns to it. Lens
  // is closed and opens there again.
  await second.close();
  await expect(page.getByText('No issues yet')).toBeVisible();
  await first.evaluate((win) => win!.close());
  await expect(page.getByRole('button', { name: /\(popped out\)/ })).toHaveCount(0);
  await show(page, 'lens');
  await expect(lensPanel(page)).toBeVisible();
});

test('popping out the upper split panel leaves the lower one in the sidebar (#14731)', async ({ page }) => {
  await openViewer(page);
  await popOutAboveLens(page);

  // Closing the window puts Properties back on top, with Lens below it.
  await (await pipWindow(page)).evaluate((win) => win!.close());
  await expect(railIcon(page, 'Properties')).toHaveAttribute('aria-current', 'page');
  expect(await top(heading(page, 'Color by'))).toBeGreaterThan(await top(divider(page)));

  await popOutAboveLens(page);
  // The lone panel can be split again and stays the upper half.
  await clickPanelWindowCommand(page, 'Show a panel below');
  await page.getByRole('menuitem', { name: 'Issues', exact: true }).click();
  await expect(page.getByText('No issues yet')).toBeVisible();
  expect(await top(heading(page, 'Color by'))).toBeLessThan(await top(divider(page)));
  expect(await top(heading(page, 'Issues'))).toBeGreaterThan(await top(divider(page)));
});

test('the sidebar menu and the rail follow the lower panel while it is alone (#14731)', async ({ page }) => {
  await openViewer(page);
  await popOutAboveLens(page);
  await expect(railIcon(page, 'Color by')).toHaveAttribute('aria-current', 'page');

  await page.getByRole('button', { name: 'Sidebar options', exact: true }).click();
  const popup = page.waitForEvent('popup', { timeout: 10_000 });
  await page.getByRole('menuitem', { name: 'Pop out to another screen', exact: true }).click();
  const window2 = await popup;
  await expect(window2.getByRole('button', { name: 'New coloring by rules', exact: true })).toBeVisible();

  // Its icon brings it back from that window, and it stays in the sidebar.
  const closed = window2.waitForEvent('close');
  await railIcon(page, 'Color by (popped out)').click();
  await closed;
  await expect(lensPanel(page)).toBeVisible();
  await expect(railIcon(page, 'Color by')).toHaveAttribute('aria-current', 'page');
});

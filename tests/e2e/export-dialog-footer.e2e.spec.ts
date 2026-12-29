/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Export and Cancel stay inside the export dialog in a short window; only the
 * options between header and footer scroll. The options once kept 70 % of the
 * window height whatever the header and footer needed, inside a dialog that
 * clips, so the footer lay below its edge where no scrolling reached it. The
 * same kind of fault as #14517, in dialogs.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { ViewerState } from '../../apps/viewer/src/store';

declare global { var __ifc_lite_viewer_store__: { getState(): ViewerState }; }

test.use({ locale: 'en-US' });

async function openModel(page: Page) {
  await page.addInitScript(() => localStorage.setItem('ifclite.extensions.privacy-disclosure.v2', 'e2e acknowledged'));
  await page.goto('/?model=/samples/hello-wall.ifc');
  await page.waitForFunction(() => {
    const state = globalThis.__ifc_lite_viewer_store__?.getState();
    return Boolean(state && state.models.size > 0 && !state.loading);
  }, null, { timeout: 120_000 });
}

/** Below 768 px every export is in the bottom toolbar's menu. */
async function openFromPhoneMenu(page: Page, item: string): Promise<Locator> {
  await page.getByRole('button', { name: 'More actions', exact: true }).first().click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
  const dialog = page.locator('[data-export-dialog-shell]');
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Where a pointer can press `button` as the dialog stands. Not `click()`: that scrolls clipped content into view first. */
const pressPoint = (button: Locator) => button.evaluate((el) => {
  const box = el.getBoundingClientRect();
  const inside = box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  return inside && el.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
});

async function expectFooterInReach(dialog: Locator, exportName: string) {
  for (const name of ['Cancel', exportName]) {
    await expect.poll(() => pressPoint(dialog.getByRole('button', { name, exact: true })), { message: `${name} can be pressed` }).not.toBeNull();
  }
}

test.describe('1280x720 at 200 % zoom', () => {
  test.use({ viewport: { width: 640, height: 360 } });

  test('Export IFC can be pressed and only the options scroll', async ({ page }) => {
    await openModel(page);
    const dialog = await openFromPhoneMenu(page, 'Export IFC (with changes)');
    await expectFooterInReach(dialog, 'Export');

    const lastOption = dialog.getByRole('switch').last();
    expect(await pressPoint(lastOption)).toBeNull();
    await page.mouse.move(320, 200);
    await expect(async () => {
      await page.mouse.wheel(0, 200);
      expect(await pressPoint(lastOption)).not.toBeNull();
    }).toPass({ timeout: 15_000 });
    await expectFooterInReach(dialog, 'Export');

    const at = await pressPoint(dialog.getByRole('button', { name: 'Export', exact: true }));
    const download = page.waitForEvent('download', { timeout: 60_000 });
    await page.mouse.click(at!.x, at!.y);
    expect((await download).suggestedFilename()).toMatch(/\.ifc$/);
    await expect.poll(() => pressPoint(dialog.getByRole('alert').last()), { message: 'the result is in view' }).not.toBeNull();
  });
});

test.describe('a short laptop window without zoom', () => {
  test.use({ viewport: { width: 1280, height: 620 } });

  test('Export PDF, the longest form, keeps its footer in reach', async ({ page }) => {
    await openModel(page);
    await page.keyboard.press('ControlOrMeta+k');
    await page.getByRole('combobox').first().fill('export pdf');
    await expect(page.getByRole('option').first()).toContainText('Export PDF');
    await page.keyboard.press('Enter');
    const dialog = page.locator('[data-export-dialog-shell]');
    await expect(dialog).toBeVisible();
    await expectFooterInReach(dialog, 'Export');
  });
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('the anonymized export fits the screen and shows its elements', async ({ page }) => {
    await openModel(page);
    await page.evaluate(() => {
      const state = globalThis.__ifc_lite_viewer_store__.getState();
      const [modelId, model] = [...state.models][0];
      const mesh = model.geometryResult?.meshes[0];
      if (!mesh) throw new Error('hello-wall drew no mesh');
      state.setSelectedEntityIds([state.toGlobalId(modelId, mesh.expressId)]);
    });
    const dialog = await openFromPhoneMenu(page, 'Export anonymized subset (selection)');
    await expectFooterInReach(dialog, 'Export .ifc');
    const elements = dialog.locator('[data-related-entity-list]');
    await expect.poll(() => elements.evaluate((el) => el.clientHeight)).toBeGreaterThan(20);
  });
});

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A docked panel can be closed with its own Close button at a common window
 * size and at its narrowest. In German the longer labels pushed the button
 * out of these four headers, where it was clipped. Found in the panel audit for #14517.
 */
import { expect, test } from '@playwright/test';
import type { ViewerState } from '../../apps/viewer/src/store';

declare global { var __ifc_lite_viewer_store__: { getState(): ViewerState }; }

const PANELS = [
  { id: 'lens', close: 'Schließen' },
  { id: 'cost', close: 'Schließen' },
  { id: 'changes', close: 'Änderungen schließen' },
  { id: 'render', close: 'Rendering-Bereich schließen' },
] as const;

test.use({ viewport: { width: 1024, height: 768 } });

test('panels keep their Close button in reach in German', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('ifclite.extensions.privacy-disclosure.v2', 'e2e acknowledged');
    localStorage.setItem('ifc-lite:locale', 'de');
  });
  await page.goto('/?model=/samples/hello-wall.ifc');
  await page.waitForFunction(() => {
    const state = globalThis.__ifc_lite_viewer_store__?.getState();
    return Boolean(state && state.models.size > 0 && !state.loading);
  }, null, { timeout: 120_000 });

  // An active lens adds Clear to the Lens header, the case that lost Close first.
  await page.evaluate(() => {
    const state = globalThis.__ifc_lite_viewer_store__.getState();
    state.setActiveLens(state.savedLenses[0].id);
  });

  for (const width of ['default', 'narrowest'] as const) {
    // The store keeps the width inside the limits the resize handle has.
    if (width === 'narrowest') await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().setSidebarWidthPct(0));
    for (const { id, close } of PANELS) {
      await page.evaluate((panel) => globalThis.__ifc_lite_viewer_store__.getState().showWorkspacePanel(panel), id);
      const button = page.getByRole('button', { name: close, exact: true });
      await expect(button).toHaveCount(1);
      const inReach = () => button.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const y = box.y + box.height / 2;
        return [box.left + 3, box.right - 3].every((x) => el.contains(document.elementFromPoint(x, y)));
      });
      await expect(async () => {
        const message = `${id} at its ${width} width shows Close`;
        expect(await inReach(), message).toBe(true);
        // Other header buttons can arrive after Close and push it out.
        await page.waitForTimeout(500);
        expect(await inReach(), message).toBe(true);
      }).toPass({ timeout: 10_000 });
      await button.click();
      await expect(button).toHaveCount(0);
    }
  }
});

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * At the narrowest sidebar the title of the Changes panel still names it, and
 * every option of the Render panel's switches can be read. The title was once
 * cut to part of one letter and the switches at the panel edge (#14747).
 */
import { expect, test } from '@playwright/test';
import type { ViewerState } from '../../apps/viewer/src/store';

declare global { var __ifc_lite_viewer_store__: { getState(): ViewerState }; }

test.use({ viewport: { width: 900, height: 800 } });

for (const locale of ['en', 'de', 'fr', 'it', 'ru']) {
  test(`the narrowest sidebar keeps titles and switches readable, ${locale} (#14747)`, async ({ page }) => {
    await page.addInitScript((language) => {
      localStorage.setItem('ifclite.extensions.privacy-disclosure.v2', 'e2e acknowledged');
      localStorage.setItem('ifc-lite:locale', language);
    }, locale);
    await page.goto('/?model=/samples/hello-wall.ifc');
    await page.waitForFunction(() => {
      const state = globalThis.__ifc_lite_viewer_store__?.getState();
      return Boolean(state && state.models.size > 0 && !state.loading);
    }, null, { timeout: 120_000 });
    // The store keeps the width inside the limits the resize handle has.
    await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().setSidebarWidthPct(0));

    await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().showWorkspacePanel('changes'));
    const title = page.locator('[data-panel-header] h2');
    await expect(title).toHaveCount(1);
    // An action that loads after the title takes room from it, so measure once it is there.
    await expect(page.locator('[data-panel-header]').locator('[data-panel-action], [data-panel-overflow]')).toHaveCount(1);
    await expect.poll(() => title.evaluate((el) => el.clientWidth / el.scrollWidth), 'share of the Changes title shown').toBeGreaterThan(0.7);

    await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().showWorkspacePanel('render'));
    // Names of the options with an end that is cut off, all read in one step: the panel still moves while it loads.
    const cutOff = () => page.locator('[data-detach-root] [role="radiogroup"] label').evaluateAll((options) => {
      if (options.length < 4) return ['the switches have not loaded'];
      return options.filter((el) => {
        // Bring the option up or down into view, but keep every sideways position: scrolling sideways would hide a cut-off option.
        const sideways: [Element, number][] = [];
        for (let parent = el.parentElement; parent; parent = parent.parentElement) sideways.push([parent, parent.scrollLeft]);
        el.scrollIntoView({ block: 'center' });
        for (const [parent, left] of sideways) parent.scrollLeft = left;
        const box = el.getBoundingClientRect();
        return ![box.left + 3, box.right - 3].every((x) => el.contains(document.elementFromPoint(x, box.y + box.height / 2)));
      }).map((el) => el.textContent);
    });
    await expect.poll(cutOff, { message: 'options cut off', timeout: 20_000 }).toEqual([]);
  });
}

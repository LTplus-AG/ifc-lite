/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The "Location & context" button in the model header of the Properties panel
 * stays inside the panel at every sidebar width, with its whole label
 * readable. It once ran past the panel edge in narrow windows (#14737).
 */
import { expect, test } from '@playwright/test';
import type { ViewerState } from '../../apps/viewer/src/store';

declare global { var __ifc_lite_viewer_store__: { getState(): ViewerState }; }

const LABELS = { en: 'Location & context', de: 'Standort & Umgebung' } as const;

for (const locale of ['en', 'de'] as const) {
  for (const width of [900, 1024]) {
    test.describe(`${locale}, ${width} px window`, () => {
      test.use({ viewport: { width, height: 800 } });

      test('the location button stays inside the Properties panel (#14737)', async ({ page }) => {
        await page.addInitScript((language) => {
          localStorage.setItem('ifclite.extensions.privacy-disclosure.v2', 'e2e acknowledged');
          localStorage.setItem('ifc-lite:locale', language);
        }, locale);
        await page.goto('/?model=/samples/building-architecture.ifc');
        await page.waitForFunction(() => {
          const state = globalThis.__ifc_lite_viewer_store__?.getState();
          return Boolean(state && state.models.size > 0 && !state.loading);
        }, null, { timeout: 120_000 });
        await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().showWorkspacePanel('properties'));

        const button = page.getByRole('button', { name: LABELS[locale], exact: true });
        for (const sidebar of ['default', 'narrowest'] as const) {
          // The store keeps the width inside the limits the resize handle has.
          if (sidebar === 'narrowest') await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().setSidebarWidthPct(0));
          await expect(async () => {
            const seen = await button.evaluate((el) => {
              const box = el.getBoundingClientRect();
              const y = box.y + box.height / 2;
              return {
                ends: [box.left + 3, box.right - 3].map((x) => el.contains(document.elementFromPoint(x, y))),
                labelCut: el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight,
              };
            });
            expect(seen, `at the ${sidebar} sidebar width`).toEqual({ ends: [true, true], labelCut: false });
          }).toPass({ timeout: 10_000 });
        }
      });
    });
  }
}

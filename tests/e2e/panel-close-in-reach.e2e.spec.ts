/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A docked panel can be closed with its own Close button at a common window
 * size and at its narrowest. In German the longer labels pushed the button
 * out of these four headers, where it was clipped. Found in the panel audit for #14517.
 */
import { expect, test } from '@playwright/test';
import { WORKSPACE_PANELS, type WorkspacePanelId } from '../../apps/viewer/src/lib/panels/registry';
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

/** Sidebar panels without a Close of their own; their rail icon closes them. A new panel is expected to have one. */
const NO_CLOSE: readonly WorkspacePanelId[] = [
  'properties', 'appearance', 'assistant', 'collab', 'idsStudio', 'influx', 'layers', 'semantic',
];

test.describe('narrowest sidebar', () => {
  test.use({ viewport: { width: 900, height: 800 } });
  for (const locale of ['en', 'de', 'fr', 'it', 'ru']) {
    test(`every sidebar panel keeps its Close button in reach, ${locale} (#14795)`, async ({ page }) => {
      await page.addInitScript((language) => {
        localStorage.setItem('ifclite.extensions.privacy-disclosure.v2', 'e2e acknowledged');
        localStorage.setItem('ifc-lite:locale', language);
      }, locale);
      await page.goto('/?model=/samples/hello-wall.ifc');
      await page.waitForFunction(() => {
        const state = globalThis.__ifc_lite_viewer_store__?.getState();
        return Boolean(state && state.models.size > 0 && !state.loading);
      }, null, { timeout: 120_000 });
      await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().setSidebarWidthPct(0));

      const problems: string[] = [];
      for (const { id } of WORKSPACE_PANELS.filter((panel) => panel.region === 'side')) {
        await page.evaluate((panel) => globalThis.__ifc_lite_viewer_store__.getState().showWorkspacePanel(panel), id);
        const read = () => page.evaluate((panel) => {
          if (globalThis.__ifc_lite_viewer_store__.getState().sidebarActivePanel !== panel) return 'did not open';
          const button = document.querySelector('[data-detach-root] button:has(svg.lucide-x)');
          if (!button) return 'has no Close';
          const box = button.getBoundingClientRect();
          const y = box.y + box.height / 2;
          return [box.left + 3, box.right - 3].every((x) => button.contains(document.elementFromPoint(x, y))) ? 'ok' : 'Close is cut off';
        }, id);
        const wanted = NO_CLOSE.includes(id) ? 'has no Close' : 'ok';
        // Two equal readings in a row: other header buttons can arrive after Close and push it out.
        let state = '';
        for (let i = 0; i < 20; i++) {
          const before = state;
          state = await read();
          if (state === wanted && before === wanted) break;
          await page.waitForTimeout(300);
        }
        if (state !== wanted) problems.push(`${id}: ${state}`);
      }
      expect(problems).toEqual([]);
    });
  }
});

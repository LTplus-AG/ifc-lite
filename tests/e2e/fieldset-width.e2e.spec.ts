/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A browser never makes a fieldset narrower than its content. In Placement the summary line with a
 * longer model name pushed Rotate and its pivot fields past the panel edge. Found for #14517.
 */
import { existsSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import type { ViewerState } from '../../apps/viewer/src/store';

declare global { var __ifc_lite_viewer_store__: { getState(): ViewerState }; }

const IFC = 'tests/models/ara3d/AC20-FZK-Haus.ifc';

test('a long line does not push a group of settings out of the Placement panel', async ({ page }) => {
  test.skip(!existsSync(IFC), 'AC20-FZK-Haus.ifc missing — run pnpm fixtures');
  await page.addInitScript(() => localStorage.setItem('ifclite.extensions.privacy-disclosure.v2', 'e2e acknowledged'));
  await page.goto('/');
  await page.locator('#file-input-open').setInputFiles(IFC);
  await page.waitForFunction(() => {
    const state = globalThis.__ifc_lite_viewer_store__?.getState();
    return Boolean(state && state.models.size > 0 && !state.loading);
  }, null, { timeout: 120_000 });
  await page.evaluate(() => {
    const state = globalThis.__ifc_lite_viewer_store__.getState();
    state.setSidebarWidthPct(0);
    state.showWorkspacePanel('placement');
    state.openReposition([[...state.models.keys()][0]]);
  });
  const panel = page.getByRole('tabpanel', { name: 'Local', exact: true });
  await expect(panel.getByRole('textbox', { name: /pivot y/i })).toBeVisible();
  await expect(panel.getByText('AC20-FZK-Haus.ifc: 0.000°', { exact: false })).toBeVisible();
  expect(await panel.evaluate((el) => {
    const edge = el.getBoundingClientRect().left + el.clientWidth;
    return [...el.querySelectorAll('fieldset')].filter((group) => group.getBoundingClientRect().right > edge + 1)
      .map((group) => group.querySelector('legend')?.textContent);
  }), 'groups that run past the panel').toEqual([]);
});

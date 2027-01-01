/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, type Locator, type Page } from '@playwright/test';

/** The shared panel header (#8802) that holds the heading `title`. */
export function panelHeader(page: Page, title: string): Locator {
  return page.locator('[data-panel-header]').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
}

/**
 * Runs a panel header action wherever the header put it: inline while it fits
 * among the two visible actions, otherwise a row in its "…" menu.
 *
 * Both helpers try again: while a panel loads, a stand-in title row is shown.
 * The panel's own row replaces it and closes an open menu.
 */
export async function clickPanelAction(page: Page, header: Locator, name: string): Promise<void> {
  const inline = header.getByRole('button', { name, exact: true });
  const item = page.getByRole('menu').getByRole('menuitem', { name, exact: true });
  await expect(async () => {
    if (!await item.isVisible()) {
      // The stand-in's menu, or none: everything behind an open menu is out of reach.
      if (await page.getByRole('menu').count() > 0) await page.keyboard.press('Escape');
      if (await inline.count() > 0) {
        await inline.click({ timeout: 2_000 });
        return;
      }
      await header.locator('[data-panel-overflow]').click({ timeout: 2_000 });
    }
    await item.click({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}

/** A window command of the (upper) docked side panel, from the end of its "…" menu. */
export async function clickPanelWindowCommand(page: Page, name: string): Promise<void> {
  const item = page.getByRole('menuitem', { name, exact: true });
  await expect(async () => {
    if (!await item.isVisible()) await page.locator('[data-panel-title-row] [data-panel-overflow]').first().click({ timeout: 2_000 });
    await item.click({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}

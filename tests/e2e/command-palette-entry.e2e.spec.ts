/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  // Palette entry does not need a GPU. Software WebGPU adapter discovery can
  // stall on CI hosts, so present the browser's unsupported-GPU path here.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'gpu', { configurable: true, value: undefined });
  });
});

test('#5862 the search box hands a function over to the command palette', async ({ page }) => {
  await page.goto('/');
  const search = page.getByRole('combobox', { name: 'Search parts and functions', exact: true });
  await search.fill('cost');
  // Software WebGPU keeps the viewer canvas repainting on CI; the row's
  // click handler is the behavior under test, independent of that animation.
  const list = page.locator('#search-inline-popover');
  await expect(list.getByRole('option', { name: 'Cost', exact: true })).toBeVisible();
  await list.getByRole('option', { name: /^Functions: .*cost/i }).click({ force: true });
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette).toBeVisible();
  await expect(palette.getByPlaceholder('What do you need?')).toHaveValue('cost');
  await expect(palette.getByRole('option', { name: 'Cost', exact: true })).toBeVisible();
});

for (const inputMode of ['click', 'keyboard'] as const) {
  test(`#16081 a named function runs directly from inline search by ${inputMode}`, async ({ page }) => {
    await page.goto('/');
    const field = page.getByRole('combobox', { name: 'Search parts and functions', exact: true });
    const list = page.locator('#search-inline-popover');
    await field.fill('theme');
    const theme = list.getByRole('option', { name: 'Theme', exact: true });
    await expect(theme).toBeVisible();
    const html = page.locator('html');
    const dark = await html.evaluate(el => el.classList.contains('dark'));
    if (inputMode === 'click') {
      await theme.click();
    } else {
      await field.press('ArrowDown');
      await expect(theme).toBeFocused();
      await theme.press('Enter');
    }
    await expect(list).toBeHidden();
    await expect(field).toHaveValue('');
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeHidden();
    if (dark) await expect(html).not.toHaveClass(/\bdark\b/);
    else await expect(html).toHaveClass(/\bdark\b/);
  });
}

test.describe('mobile command entry', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('#16081 tapping a named function on a phone keeps the full command list out of the way', async ({ page }) => {
    await page.goto('/');
    // Follow the phone's touch route. A shortcut sent at navigation can
    // arrive before the lazy mobile search field registers its handler.
    await page.getByRole('button', { name: 'More actions' }).tap();
    await page.getByRole('menuitem', { name: 'Commands…' }).tap();
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await palette.getByRole('combobox').fill('Quick search');
    await palette.getByRole('option', { name: 'Quick search', exact: true }).tap();
    await expect(palette).toBeHidden();
    const field = page.getByRole('combobox', { name: 'Search parts and functions', exact: true });
    await field.fill('theme');
    const pick = page.locator('#search-inline-popover').getByRole('option', { name: 'Theme', exact: true });
    await expect(pick).toBeInViewport({ ratio: 1 });
    const dark = await page.locator('html').evaluate(el => el.classList.contains('dark'));
    await pick.tap();
    await expect(palette).toBeHidden();
    await expect(page.locator('#search-inline-popover')).toBeHidden();
    await expect.poll(() => page.locator('html').evaluate(el => el.classList.contains('dark'))).toBe(!dark);
  });

  test('#5862 More actions opens the same command palette', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'More actions' }).click({ force: true });
    await page.getByRole('menuitem', { name: 'Commands…' }).click({ force: true });
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
  });
});

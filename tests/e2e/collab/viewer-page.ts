/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Page-level helpers for the collab relay e2e specs: point a context at the
 * relay, open the viewer, open the File tab. Nothing here is a product
 * surface added for the test.
 */

import type { BrowserContext, Page } from '@playwright/test';

/**
 * Point a fresh context at the relay before any app script runs: the collab
 * flag and the server URL both have a per-browser `localStorage` override
 * (`apps/viewer/src/lib/collab/config.ts`), so the ordinary viewer build —
 * served by the private preview `collab/preview.ts` starts for this spec —
 * becomes a collab-enabled viewer without a rebuild.
 */
export async function enableCollab(context: BrowserContext, wsUrl: string): Promise<void> {
  await context.addInitScript((url: string) => {
    try {
      localStorage.setItem('ifc-lite:collab:enabled', 'true');
      localStorage.setItem('ifc-lite:collab:server-url', url);
      // The default is the ribbon; the tab strip is session-local, so the
      // specs open File through openFileTab anyway. Pin it so a spec is not
      // sensitive to a persisted classic-strip preference on this profile.
      localStorage.removeItem('ifc-lite-toolbar-style');
    } catch {
      // Init scripts also run in about:blank / opaque-origin frames, where
      // storage is denied; the viewer's own document is what matters.
    }
  }, wsUrl);
}

/** Open the viewer at `url` and wait until the file input exists. */
export async function openViewer(context: BrowserContext, url: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(url);
  await page.waitForSelector('input[type="file"]', { state: 'attached', timeout: 60_000 });
  return page;
}

/** Click the ribbon's File tab before using its file controls. */
export async function openFileTab(page: Page): Promise<void> {
  const tab = page.getByRole('tab', { name: 'File' });
  if (await tab.count()) await tab.first().click();
}

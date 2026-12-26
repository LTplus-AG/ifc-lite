/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Page } from '@playwright/test';

/**
 * Switch request interception on before the page has any worker. Call it before the first
 * navigation in a test that routes requests later on.
 *
 * A page's first `route()` makes Playwright ask every open session, one per worker, to intercept,
 * and wait for each answer. A worker that is busy or just closing may not answer, and the call then
 * waits until the test times out: `assistant-report-claims` stood still for 198 s right after a
 * clash run. Later `route()` calls find interception on and ask nobody.
 */
export async function interceptFromStart(page: Page): Promise<void> {
  await page.route('**/api/chat', (route) => route.fallback());
}

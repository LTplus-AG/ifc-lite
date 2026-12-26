/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Page } from '@playwright/test';

/**
 * Switch request interception on before the first navigation, for a test that routes requests later on.
 *
 * A page's first `route()` switches interception on in every open session of the page and waits for
 * each answer. In CI run 51894160221 that wait lasted 198 s in `assistant-report-claims`, right after
 * a clash run; which session did not answer is not known, and workers alone did not reproduce it.
 * With interception already on, a later `route()` asks no session and has nothing to wait for.
 */
export async function interceptFromStart(page: Page): Promise<void> {
  await page.route('**/api/chat', (route) => route.fallback());
}

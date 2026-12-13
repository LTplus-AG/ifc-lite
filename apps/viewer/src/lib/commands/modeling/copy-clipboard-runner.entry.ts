/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Default (eager) entry for Node tests; Vite aliases this to `copy-clipboard-runner.lazy.ts`. */

import { copySelectionToClipboard } from './copy-clipboard.js';
import type { CopySelectionRunner } from './copy-clipboard-store.js';

export function getRegisteredCopySelection(): CopySelectionRunner | null {
  return copySelectionToClipboard;
}

export function loadCopySelection(): Promise<CopySelectionRunner> {
  return Promise.resolve(copySelectionToClipboard);
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Single lazy boot entrypoint for offline Service Worker registration and OPFS
 * snapshot cache pre-warming. Keeps both modules and their transitive chunks
 * out of `main`'s eager `__vite__mapDeps` table while preloading `opfsReopen`
 * in parallel with the OPFS worker manifest so first-click re-opens hit synchronously.
 */

import { isOpfsCacheEnabled } from '../hooks/opfsReopenBridge.js';
import { warmOpfsCache } from '../services/opfs-cache/opfs-store.js';
import { registerOfflineServiceWorker } from './offline-sw.js';
import { importOptionalChunk } from './chunk-version-skew.js';

export function startOfflineAndOpfsBoot(): void {
  if (isOpfsCacheEnabled()) {
    warmOpfsCache();
    void importOptionalChunk(() => import('../hooks/opfsReopen.js'), error => {
      console.warn('[OPFS Cache] Reopen prewarm unavailable:', error);
    });
  }
  registerOfflineServiceWorker();
}

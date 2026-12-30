/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { StoreApi } from 'zustand';
import type { ViewerState } from './index.js';
import { isAnnotationsStorageEvent } from './slices/annotationsSlice.persistence.js';

/**
 * Re-read the saved pins when another tab changes them (#15622). The store is
 * created once per page and holds this one listener for as long as the page
 * lives, whether or not a pin layer is mounted.
 */
export function registerAnnotationsStorageSync(store: Pick<StoreApi<ViewerState>, 'getState'>): void {
  // Tests may load the store without a DOM, or with a partial `window`.
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  window.addEventListener('storage', (event) => {
    if (isAnnotationsStorageEvent(event)) store.getState().syncAnnotationsFromStorage();
  });
}

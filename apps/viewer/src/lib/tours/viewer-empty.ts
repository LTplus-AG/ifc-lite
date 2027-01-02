/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ViewerState } from '@/store';

/**
 * Nothing loaded and nothing loading: the one definition of an empty viewer
 * that the tour's demo fallback, its "Skip (use demo)" label and the
 * panels' no-model state share (#6720). A legacy single-model store
 * (`ifcDataStore` without a `models` entry) counts as loaded, so the demo
 * never replaces it.
 */
export function isViewerEmpty(s: Pick<ViewerState, 'models' | 'ifcDataStore' | 'loading'>): boolean {
  return s.models.size === 0 && !s.ifcDataStore && !s.loading;
}

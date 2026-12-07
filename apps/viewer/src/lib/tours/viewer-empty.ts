/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure store selector for whether the viewer has no loaded model and no load
 * in flight. Kept out of `demo-kit.ts` so boot components do not pull sample
 * fetchers or `@ifc-lite/ids` into the entry bundle.
 */

import type { ViewerState } from '@/store';

export function isViewerEmpty(s: Pick<ViewerState, 'models' | 'ifcDataStore' | 'loading'>): boolean {
  return s.models.size === 0 && !s.ifcDataStore && !s.loading;
}

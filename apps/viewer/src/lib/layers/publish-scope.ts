/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ViewerState } from '@/store';

/**
 * Whether publishing a layer would close another model (#14632). The published
 * layer is stacked by loading the composition again, as the only model, so
 * every other open one would go, and its pending edits with it.
 */
export function publishClosesModels(state: Pick<ViewerState, 'models'>): boolean {
  return state.models.size > 1;
}

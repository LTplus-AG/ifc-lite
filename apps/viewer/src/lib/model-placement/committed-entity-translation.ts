/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ViewerState } from '@/store';
import { recordOpfsEntityTranslation } from '@/services/opfs-cache/opfs-analysis-backing';

/** The resident renderer consumes the delta once. Disk-backed meshes retain
 * the cumulative committed delta for future reads, including undo and redo. */
export function queueCommittedEntityTranslation(
  state: Pick<ViewerState, 'models' | 'setPendingMeshTranslations'>,
  modelId: string,
  globalId: number,
  delta: [number, number, number],
): void {
  const store = state.models.get(modelId)?.ifcDataStore;
  if (store) recordOpfsEntityTranslation(store, globalId, delta);
  state.setPendingMeshTranslations(new Map([[globalId, delta]]));
}

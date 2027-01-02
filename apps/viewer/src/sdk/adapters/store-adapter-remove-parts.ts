/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Viewer store-adapter handler for `bim.store.removeWithParts`. */

import type { StoreEditor } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { EntityRef, RemoveWithPartsOptions, RemoveWithPartsResult } from '@ifc-lite/sdk';
import { removeProductWithPartsWithHistory } from '@/store/slices/mutation-modelling-records';
import { getMutationViewForModel, normalizeMutationModelId } from './mutation-view.js';
import type { StoreApi } from './types.js';

export interface RemoveWithPartsViewerDeps {
  assertCanEdit(operation: string, modelId: string): void;
  resolveDataStore(modelId: string): IfcDataStore | null;
  getEditor(modelId: string): StoreEditor | null;
}

export function removeWithPartsInViewer(
  store: StoreApi,
  ref: EntityRef,
  options: RemoveWithPartsOptions | undefined,
  deps: RemoveWithPartsViewerDeps,
): RemoveWithPartsResult {
  const preview = typeof options === 'object' && options !== null && !Array.isArray(options) && options.preview === true;
  if (!preview) deps.assertCanEdit('removeWithParts', ref.modelId);
  const dataStore = deps.resolveDataStore(ref.modelId);
  if (!dataStore) {
    return { removed: [], kept: [], preview };
  }
  const existingView = getMutationViewForModel(store, ref.modelId);
  const setState = store.setState;
  if (!preview && !setState) {
    throw new Error('bim.store.removeWithParts: removal requires a writable viewer store');
  }
  const normalizedModelId = normalizeMutationModelId(store.getState(), ref.modelId);
  const outcome = removeProductWithPartsWithHistory(
    setState ? { ...store, setState } : null,
    dataStore,
    normalizedModelId,
    ref.expressId,
    existingView,
    () => deps.getEditor(ref.modelId),
    preview,
  );
  return {
    removed: outcome.removed.map((expressId) => ({ modelId: ref.modelId, expressId })),
    kept: outcome.kept.map(({ expressId, reason }) => ({ ref: { modelId: ref.modelId, expressId }, reason })),
    preview: outcome.preview,
  };
}

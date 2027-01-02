/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Viewer store-adapter handler for `bim.store.removeWithParts`. */

import { removeProductWithPartsInStore } from '@ifc-lite/create';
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
  isSharedRoomModel(modelId: string): boolean;
}

export function removeWithPartsInViewer(
  store: StoreApi,
  ref: EntityRef,
  options: RemoveWithPartsOptions | undefined,
  deps: RemoveWithPartsViewerDeps,
): RemoveWithPartsResult {
  const preview = typeof options === 'object' && options !== null && !Array.isArray(options) && options.preview === true;
  const dataStore = deps.resolveDataStore(ref.modelId);
  if (!dataStore) {
    if (!preview) deps.assertCanEdit('removeWithParts', ref.modelId);
    return { removed: [], kept: [], preview };
  }
  const existingView = getMutationViewForModel(store, ref.modelId);
  if (preview) {
    const plan = removeProductWithPartsInStore(dataStore, null, ref.expressId, { preview: true, view: existingView });
    return {
      removed: plan.removed.map((expressId) => ({ modelId: ref.modelId, expressId })),
      kept: plan.kept.map(({ expressId, reason }) => ({ ref: { modelId: ref.modelId, expressId }, reason })),
      preview: true,
    };
  }
  deps.assertCanEdit('removeWithParts', ref.modelId);
  // Pre-validate (spatial element, cycle, or unknown/already-deleted ref) before allocating a view or history entry.
  const precheck = removeProductWithPartsInStore(dataStore, null, ref.expressId, { preview: true, view: existingView });
  if (precheck.removed.length === 0) {
    return { removed: [], kept: [], preview: false };
  }
  const setState = store.setState;
  if (!setState) throw new Error('bim.store.removeWithParts: removal requires a writable viewer store');
  const editor = deps.getEditor(ref.modelId);
  if (!editor) return { removed: [], kept: [], preview: false };
  const view = editor.getMutationView();
  const shared = deps.isSharedRoomModel(ref.modelId);
  const overlayBefore = shared ? new Set(view.getNewEntities().map((entity) => entity.expressId)) : null;
  const normalizedModelId = normalizeMutationModelId(store.getState(), ref.modelId);
  const outcome = removeProductWithPartsWithHistory(
    { ...store, setState },
    { modelId: normalizedModelId, editor, dataStore, view },
    ref.expressId,
  );
  if (overlayBefore) {
    for (const id of outcome.deletedIds) {
      if (overlayBefore.has(id)) store.getState().mirrorEntityRemove(ref.modelId, id);
    }
  }
  return {
    removed: outcome.removed.map((expressId) => ({ modelId: ref.modelId, expressId })),
    kept: outcome.kept.map(({ expressId, reason }) => ({ ref: { modelId: ref.modelId, expressId }, reason })),
    preview: false,
  };
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Store adapter kept apart from read/export adapters (#6232 D5). */
import { unsupportedOperation } from './capabilities.js';
import type { RemoveWithPartsOptions, RemoveWithPartsResult, StoreBackendMethods } from '../index.js';
import type { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { unsupportedStoreAuthoring } from './headless-backend-store-stubs.js';
import { createHeadlessAlignBackend } from './align-backend.js';
import { resolvedGeometryOptions, type HeadlessBackendOptions } from './options.js';
import { createHeadlessRoomBackend } from './headless-backend-room.js';
import { createRecordedModellingBackend } from './headless-backend-modelling.js';
import { createRecordedRoofBackend } from './headless-backend-roof.js';
import { removeProductRecorded, removeProductWithPartsInStore, withWallAutojoinAppend } from '@ifc-lite/create';
import { createLeftBehindPartsTracker } from './left-behind-parts.js';

export function createHeadlessStoreAdapter(
  dataStore: IfcDataStore, modelId: string, get: () => StoreEditor, assertKnownModelId: (id: string) => void,
  getPeerScopes: () => import('@ifc-lite/create').ElementSplitOptions['globalIdScopes'],
  options: HeadlessBackendOptions,
  getView?: () => MutablePropertyView | null,
): StoreBackendMethods & { disposeRooms(): void } {
  const resolveModel = (requestedModelId?: string) => {
    if (requestedModelId !== undefined) assertKnownModelId(requestedModelId);
    const editor = get();
    return { modelId, store: dataStore, editor, mutationView: editor.getMutationView(), ownerHistoryId: null, globalIdScopes: getPeerScopes(), guidRandom: options.guidRandom };
  };
  const geometry = resolvedGeometryOptions(options);
  const leftBehind = createLeftBehindPartsTracker(dataStore);
  const roomBackend = createHeadlessRoomBackend(resolveModel, geometry.roomGeometry);
  return {
    addEntity: (modelId, def) => {
      // The ref carries `modelId`, and `bim.mutate.*` refuses one this
      // backend does not answer for: echoing the caller's id back would mint
      // a ref the next write rejects, entity already created (#3764).
      assertKnownModelId(modelId);
      const editor = get();
      return withWallAutojoinAppend(dataStore, editor.getMutationView(), def.type, () => {
        const ref = editor.addEntity(def.type, def.attributes as Parameters<StoreEditor['addEntity']>[1]);
        return { modelId, expressId: ref.expressId };
      });
    },
    removeEntity: (ref) => {
      const editor = get();
      const view = editor.getMutationView();
      const info = leftBehind.beforeRemove(view, ref.expressId);
      const removed = removeProductRecorded(dataStore, editor, ref.expressId);
      if (removed) leftBehind.afterRemove(view, ref.expressId, info);
      return removed;
    },
    removeWithParts: (ref, options?: RemoveWithPartsOptions): RemoveWithPartsResult => {
      assertKnownModelId(ref.modelId);
      const preview = typeof options === 'object' && options !== null && !Array.isArray(options) && options.preview === true;
      const view = getView ? getView() : get().getMutationView();
      const outcome = removeProductWithPartsInStore(
        dataStore,
        preview ? null : get,
        ref.expressId,
        { preview, view, recordCompound: !preview },
      );
      return {
        removed: outcome.removed.map((expressId) => ({ modelId: ref.modelId, expressId })),
        kept: outcome.kept.map(({ expressId, reason }) => ({
          ref: { modelId: ref.modelId, expressId },
          reason,
        })),
        preview: outcome.preview,
      };
    },
    setPositionalAttribute: (ref, index, value) => {
      get().setPositionalAttribute(ref.expressId, index, value as Parameters<StoreEditor['setPositionalAttribute']>[2]);
    },
    // Free door/window creation remains unsupported here. Hosted fills use
    // the canonical host-required API supplied by the recorded factory below.
    addDoor: unsupportedOperation('store.addDoor', 'addDoor not supported in MCP v0.1; use entity_create'),
    addWindow: unsupportedOperation('store.addWindow', 'addWindow not supported in MCP v0.1; use entity_create'),
    ...unsupportedStoreAuthoring(),
    ...createRecordedModellingBackend(resolveModel),
    ...createRecordedRoofBackend(resolveModel),
    ...roomBackend,
    disposeRooms: () => { leftBehind.flush(); roomBackend.disposeRooms(); },
    ...createHeadlessAlignBackend(resolveModel, geometry.alignGeometry),
  };
}

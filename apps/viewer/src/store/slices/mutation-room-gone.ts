/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * An element someone else deleted leaves what is selected, hidden, isolated and in the basket (#14792).
 *
 * The other elements keep their numbers through a rebuild of the model (`RoomEntityIds`), so their entries stay right.
 * That of a deleted one would hold on to nothing: an isolation of it alone hides the whole model, and an element that
 * comes back with an undo would come back hidden.
 */

import type { StoreApi } from 'zustand';
import { pathForEntity } from '@/lib/collab/entity-paths.js';
import type { ViewerState } from '../index.js';
import { composeTeardown } from '../teardown.js';
import { stringToEntityRef, type EntityRef } from '../types.js';
import type { OverlayLayer } from './overlaySlice.js';
import { pinboardTeardown } from './pinboardSlice.teardown.js';
import { selectionTeardown } from './selectionSlice.teardown.js';
import { visibilityTeardown } from './visibilitySlice.teardown.js';

const dropStaleIds = composeTeardown([selectionTeardown, visibilityTeardown, pinboardTeardown]);

/** To call once the rebuilt model is in place. */
export function forgetGoneElements(api: StoreApi<ViewerState>, modelId: string): void {
  api.setState((state) => {
    const store = state.models.get(modelId)?.ifcDataStore, view = state.getMutationView(modelId);
    if (!store) return {};
    const isGone = (ref: EntityRef | null | undefined): boolean => !!ref && ref.modelId === modelId
      && pathForEntity(store, ref.expressId) === null && !view?.getNewEntity(ref.expressId);
    // No model is called '': only the ids are dropped as those of a removed model are.
    const patch = dropStaleIds({ kind: 'model-removed', modelId: '', nextActiveModelId: state.activeModelId,
      isStale: (id) => isGone(state.resolveGlobalIdFromModels(id)) }, state);
    const keep = (refs: ReadonlySet<string>) => new Set([...refs].filter((ref) => !isGone(stringToEntityRef(ref))));
    if (isGone(state.selectedEntity)) patch.selectedEntity = null;
    if (isGone(state.activeStorey)) patch.activeStorey = null;
    if (state.selectedEntities.some(isGone)) patch.selectedEntities = state.selectedEntities.filter((ref) => !isGone(ref));
    for (const key of ['selectedEntitiesSet', 'pinboardEntities', 'hierarchyBasketSelection'] as const) {
      const kept = keep(state[key]);
      if (kept.size !== state[key].size) patch[key] = kept;
    }
    if (state.overlayLayers.size > 0) {
      let layers: Map<string, OverlayLayer> | null = null;
      const stale = (id: number) => isGone(state.resolveGlobalIdFromModels(id));
      for (const [id, layer] of state.overlayLayers) {
        const colors = layer.colorOverrides && [...layer.colorOverrides.keys()].some(stale)
          ? new Map([...layer.colorOverrides].filter(([gid]) => !stale(gid))) : layer.colorOverrides;
        const hidden = layer.hiddenIds && [...layer.hiddenIds].some(stale)
          ? new Set([...layer.hiddenIds].filter((gid) => !stale(gid))) : layer.hiddenIds;
        if (colors !== layer.colorOverrides || hidden !== layer.hiddenIds) {
          (layers ??= new Map(state.overlayLayers)).set(id, { ...layer, colorOverrides: colors, hiddenIds: hidden });
        }
      }
      if (layers) patch.overlayLayers = layers;
    }
    if (patch.selectedEntity === null || patch.selectedEntities || patch.selectedEntitiesSet) patch.selectionRevision = state.selectionRevision + 1;
    return patch;
  });
}

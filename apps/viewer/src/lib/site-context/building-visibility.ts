/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';

const hiddenBuildings = new Map<string, Set<number>>();
type State = ReturnType<typeof useViewerStore.getState>;

export function hiddenContextBuildingCount(state: State, modelId: string): number {
  if (!state.siteContextModels.has(modelId)) return 0;
  const owned = hiddenBuildings.get(modelId);
  return owned ? [...owned].filter(id => state.hiddenEntities.has(id)).length : 0;
}

const CONTEXT_BUILDING_TYPES = new Set(['IfcBuilding', 'IfcBuildingElementProxy']);

export function canHideContextBuilding(state: State, modelId: string, expressId: number): boolean {
  const info = state.siteContextModels.get(modelId);
  const typeName = state.models.get(modelId)?.ifcDataStore?.entities.getTypeName(expressId);
  return info?.kind === 'buildings' && !!info.worldwideAnchor
    && !state.hiddenEntities.has(toGlobalIdFromModels(state.models, modelId, expressId))
    && typeName !== undefined && CONTEXT_BUILDING_TYPES.has(typeName);
}

export function hideContextBuilding(modelId: string, expressId: number): void {
  const state = useViewerStore.getState();
  if (!canHideContextBuilding(state, modelId, expressId)) return;
  const dataStore = state.models.get(modelId)?.ifcDataStore;
  const globalId = toGlobalIdFromModels(state.models, modelId, expressId);

  let owned = hiddenBuildings.get(modelId);
  if (!owned) {
    const hidden = new Set<number>();
    hiddenBuildings.set(modelId, hidden);
    owned = hidden;
    const unsubscribe = useViewerStore.subscribe((next, previous) => {
      const currentModel = next.models.get(modelId);
      if (!currentModel || currentModel.ifcDataStore !== dataStore || !next.siteContextModels.has(modelId)) {
        hidden.clear();
      } else if (next.hiddenEntities !== previous.hiddenEntities) {
        // A normal Show or Reset relinquishes ownership of these hidden ids.
        for (const id of hidden) {
          if (!next.hiddenEntities.has(id)) hidden.delete(id);
        }
      }
      if (hidden.size === 0) {
        hiddenBuildings.delete(modelId);
        unsubscribe();
      }
    });
  }
  owned.add(globalId);
  state.hideEntity(globalId);
  state.clearEntitySelection();
}

export function restoreContextBuildings(modelId: string): void {
  const owned = hiddenBuildings.get(modelId);
  if (owned?.size) useViewerStore.getState().showEntities([...owned]);
}

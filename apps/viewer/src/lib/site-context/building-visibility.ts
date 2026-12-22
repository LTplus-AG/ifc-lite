/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { RelationshipType } from '@ifc-lite/data';
import { resolvePresentationIds } from '@/lib/presentation/resolvePresentationIds';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { collectAggregatedDescendants } from '@/utils/aggregation';

/** Per context model: each object hidden here, with the building it belongs to. */
const hiddenBuildings = new Map<string, Map<number, number>>();
type State = ReturnType<typeof useViewerStore.getState>;

export function hiddenContextBuildingCount(state: State, modelId: string): number {
  if (!state.siteContextModels.has(modelId)) return 0;
  const owned = hiddenBuildings.get(modelId);
  return owned ? new Set([...owned].filter(([id]) => state.hiddenEntities.has(id)).map(([, building]) => building)).size : 0;
}

const CONTEXT_BUILDING_TYPES = new Set(['IfcBuilding', 'IfcBuildingElementProxy']);

export function canHideContextBuilding(state: State, modelId: string, expressId: number): boolean {
  const info = state.siteContextModels.get(modelId);
  const typeName = state.models.get(modelId)?.ifcDataStore?.entities.getTypeName(expressId);
  return info?.kind === 'buildings' && !!info.worldwideAnchor
    && !state.hiddenEntities.has(toGlobalIdFromModels(state.models, modelId, expressId))
    && typeName !== undefined && CONTEXT_BUILDING_TYPES.has(typeName);
}

/** Map data can split one building into many parts: the building a part belongs to, or the object itself. */
function buildingOf(state: State, modelId: string, expressId: number): number {
  const store = state.models.get(modelId)?.ifcDataStore;
  let building = expressId;
  for (const seen = new Set([building]); ;) {
    const parent = store?.relationships.getRelated(building, RelationshipType.Aggregates, 'inverse')
      .find(id => !seen.has(id) && CONTEXT_BUILDING_TYPES.has(store.entities.getTypeName(id)));
    if (parent === undefined) return building;
    seen.add(parent);
    building = parent;
  }
}

/** Hides the whole building, whichever part of it was picked. */
export function hideContextBuilding(modelId: string, expressId: number): void {
  const state = useViewerStore.getState();
  if (!canHideContextBuilding(state, modelId, expressId)) return;
  const dataStore = state.models.get(modelId)?.ifcDataStore;
  const building = buildingOf(state, modelId, expressId);
  const parts = [building, ...collectAggregatedDescendants(dataStore?.relationships, building)]
    .map(id => toGlobalIdFromModels(state.models, modelId, id));
  // What is hidden already belongs to someone else, so restoring must not show it.
  const ids = resolvePresentationIds(state.cameraCallbacks?.resolveHighlightIds, parts)
    .filter(id => !state.hiddenEntities.has(id));

  let owned = hiddenBuildings.get(modelId);
  if (!owned) {
    const hidden = new Map<number, number>();
    hiddenBuildings.set(modelId, hidden);
    owned = hidden;
    const unsubscribe = useViewerStore.subscribe((next, previous) => {
      const currentModel = next.models.get(modelId);
      if (!currentModel || currentModel.ifcDataStore !== dataStore || !next.siteContextModels.has(modelId)) {
        hidden.clear();
      } else if (next.hiddenEntities !== previous.hiddenEntities) {
        // A normal Show or Reset relinquishes ownership of these hidden ids.
        for (const id of hidden.keys()) {
          if (!next.hiddenEntities.has(id)) hidden.delete(id);
        }
      }
      if (hidden.size === 0) {
        hiddenBuildings.delete(modelId);
        unsubscribe();
      }
    });
  }
  for (const id of ids) owned.set(id, building);
  state.hideEntities(ids);
  state.clearEntitySelection();
}

export function restoreContextBuildings(modelId: string): void {
  const owned = hiddenBuildings.get(modelId);
  if (owned?.size) useViewerStore.getState().showEntities([...owned.keys()]);
}

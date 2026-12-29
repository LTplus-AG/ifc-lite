/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isSpatialStructureTypeName } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { effectiveContextType } from '@/components/viewer/EntityContextMenu.effective-selection';
import { effectiveSpatialMembers } from '@/lib/effective-spatial-members';
import { getLegacySourceMutationView } from '@/sdk/adapters/model-compat';
import type { EntityRef, ViewerState } from '@/store';
import { collectSpatialSubtreeElementsWithIfcSpace, expandsToContents, spatialSubtreeRelationships } from '@/store/basketVisibleSet.refs';
import { toGlobalIdFromModels } from '@/store/globalId';
import { collectAggregatedDescendants } from '@/utils/aggregation';
import { entityOwnership, ownedAggregationRelationships } from '@/utils/entity-ownership';

type View = MutablePropertyView | null | undefined;

/** Containers kept per model: enough for one selection, so memory stays bounded. */
const MAX_CACHED_CONTAINERS = 8;
interface CachedContents { view: View; revision: number | undefined; byContainer: Map<number, readonly number[]> }
const contentsByStore = new WeakMap<IfcDataStore, CachedContents>();

function containerContents(store: IfcDataStore, view: View, containerId: number): readonly number[] {
  const revision = view?.getMutationRevision();
  let cached = contentsByStore.get(store);
  if (!cached || cached.view !== view || cached.revision !== revision) {
    contentsByStore.set(store, cached = { view, revision, byContainer: new Map() });
  }
  const known = cached.byContainer.get(containerId);
  if (known) return known;
  const relationships = spatialSubtreeRelationships(store, view);
  const ids = new Set([containerId]);
  // A partial source can keep a container out of the project tree; its direct members still count.
  const walked = new Set<number>();
  for (const member of effectiveSpatialMembers(store, view, containerId)) {
    ids.add(member);
    for (const part of collectAggregatedDescendants(relationships, member, walked)) ids.add(part);
  }
  const owns = entityOwnership(store, view);
  for (const id of collectSpatialSubtreeElementsWithIfcSpace(store.spatialHierarchy, containerId, relationships, true) ?? []) {
    // A dangling reference would alias another model's element once offset (#7890).
    if (owns(id)) ids.add(id);
  }
  const contents = [...ids];
  if (cached.byContainer.size >= MAX_CACHED_CONTAINERS) cached.byContainer.clear();
  cached.byContainer.set(containerId, contents);
  return contents;
}

/** The ids whose triangles an entity stands for, each once: itself, what it
 * contains when it is a spatial container, and otherwise its aggregated parts.
 * Only a container walks the spatial tree, once per selection and edit. */
function triangleOwnerIds(store: IfcDataStore | null | undefined, view: View, expressId: number): readonly number[] {
  if (!store) return [expressId];
  // Rooms contain things too, though isolation treats them as elements.
  if (isSpatialStructureTypeName(effectiveContextType(store, view ?? null, expressId)) || expandsToContents(store, view, expressId)) {
    return containerContents(store, view, expressId);
  }
  return [expressId, ...collectAggregatedDescendants(ownedAggregationRelationships(store, view), expressId)];
}

/** Triangles of the given entities and all they contain (#14563). Refs may
 * span models and overlap; an element counts once. `counts` is keyed by global
 * id and already holds every placement of an instanced element. */
export function contentsTriangleCount(
  state: Pick<ViewerState, 'models' | 'ifcDataStore' | 'mutationViews'>,
  refs: readonly EntityRef[],
  counts: ReadonlyMap<number, number>,
): number {
  const counted = new Set<number>();
  let total = 0;
  for (const { modelId, expressId } of refs) {
    const model = state.models.get(modelId);
    const store = model ? model.ifcDataStore : state.ifcDataStore;
    const view = model ? state.mutationViews.get(modelId) : getLegacySourceMutationView(state);
    for (const id of triangleOwnerIds(store, view, expressId)) {
      const globalId = toGlobalIdFromModels(state.models, modelId, id);
      const count = counts.get(globalId);
      if (!count || counted.has(globalId)) continue;
      counted.add(globalId);
      total += count;
    }
  }
  return total;
}

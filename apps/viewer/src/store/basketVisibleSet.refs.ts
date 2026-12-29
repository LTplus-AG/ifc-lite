/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  isSpaceLikeSpatialType,
  isSpaceLikeSpatialTypeName,
  isSpatialStructureTypeName,
  type SpatialNode,
  type SpatialHierarchy,
} from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { entityOwnership, ownedAggregationRelationships } from '../utils/entity-ownership.js';
import { getLegacySourceMutationView } from '../sdk/adapters/model-compat.js';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { EntityRef } from './types.js';
import { entityRefToString, stringToEntityRef } from './types.js';
import type { ViewerState } from './index.js';
import { toGlobalIdFromModels } from './globalId.js';
import { collectAggregatedDescendants, getAggregatedChildren, type AggregationRelationships } from '../utils/aggregation.js';
import { effectiveContextType } from '../components/viewer/EntityContextMenu.effective-selection.js';
import { effectiveSpatialMembers, effectiveSpatialMembersReader, originalType } from '../lib/effective-spatial-members.js';
import { effectiveSpatialChildren, sessionSpatialStructure } from '../lib/effective-spatial-children.js';

type ViewerStateSnapshot = ViewerState;

export function dedupeRefs(refs: EntityRef[]): EntityRef[] {
  const out: EntityRef[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    const key = entityRefToString(ref);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
  }
  return out;
}

function getDataStoreForModel(state: ViewerStateSnapshot, modelId: string): IfcDataStore | null {
  if (modelId === 'legacy') {
    return state.ifcDataStore;
  }
  return state.models.get(modelId)?.ifcDataStore ?? null;
}

export function getEntityTypeName(state: ViewerStateSnapshot, ref: EntityRef): string {
  const dataStore = getDataStoreForModel(state, ref.modelId);
  if (!dataStore) return '';
  return dataStore.entities.getTypeName(ref.expressId) || '';
}

function findSpatialNode(root: SpatialNode, expressId: number): SpatialNode | null {
  const stack: SpatialNode[] = [root];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current.expressId === expressId) {
      return current;
    }
    for (const child of current.children || []) {
      stack.push(child);
    }
  }
  return null;
}

interface SpatialSubtreeRelationships extends AggregationRelationships {
  membersOf?: (containerId: number) => number[];
  /** Spatial containers under one container this session, given its parsed ones. */
  childrenOf?: (containerId: number, parsed: readonly number[]) => number[];
  isLiveStorey?: (containerId: number) => boolean;
  /** A container the parsed tree lacks that has geometry of its own: a room, or a product retyped to a container. */
  hasOwnGeometry?: (containerId: number) => boolean;
  /** The entity has a Representation in the file: a Site's terrain, or an assembly saved as a Building (#14614). */
  hasRepresentation?: (expressId: number) => boolean;
  /** A container the session added to the parsed tree: created, retyped to one, or attached to the project. */
  isAddedContainer?: (containerId: number) => boolean;
}

/** Use the same model and edit session for containment and decomposition (#14246).
 * Without edits, keep the tree's own elements, including IFC4.3 facility parts
 * that have no byStorey/bySpace index. */
export function spatialSubtreeRelationships(
  store: IfcDataStore | null | undefined,
  view: MutablePropertyView | null | undefined,
): SpatialSubtreeRelationships | undefined {
  const owned = ownedAggregationRelationships(store, view);
  if (!store || !owned) return owned;
  const relationships = { ...owned, hasRepresentation: (id: number) => store.entities?.hasGeometry?.(id) ?? false };
  if (!view?.hasPendingChanges()) return relationships;
  const liveType = (id: number) => view.isDeleted(id) ? '' : effectiveContextType(store, view, id);
  let members: ((containerId: number) => number[]) | undefined;
  return {
    ...relationships,
    membersOf: id => (members ??= effectiveSpatialMembersReader(store, view))(id),
    childrenOf: effectiveSpatialChildren(store, view, relationships),
    isLiveStorey: id => liveType(id) === 'IfcBuildingStorey',
    hasOwnGeometry: id => isSpaceLikeSpatialTypeName(liveType(id)) || (liveType(id) !== '' && !isSpatialStructureTypeName(originalType(store, view, id))),
    isAddedContainer: id => isSpatialStructureTypeName(liveType(id)) && (
      Boolean(view.getNewEntity(id) || view.getEntityTypeMutation(id))
      // A container in the file but outside its project tree counts once the session attaches it (#14441).
      || [...sessionSpatialStructure(store, view).values()].some(children => children.includes(id))),
  };
}

/**
 * Whether isolation and the basket take an entity's contents rather than the
 * entity itself: it was parsed as a container or is one now, rooms excepted
 * (#14428). The panel keeps listing the contents of a retyped container.
 */
export function expandsToContents(store: IfcDataStore, view: MutablePropertyView | null | undefined, expressId: number): boolean {
  return [originalType(store, view, expressId), effectiveContextType(store, view ?? null, expressId)]
    .some(type => isSpatialStructureTypeName(type) && !isSpaceLikeSpatialTypeName(type));
}

/**
 * What isolation and the basket take for an entity that `expandsToContents`
 * rules out: the entity, and for a room also the elements it aggregates
 * directly, with their parts (#14614). They make up the room, as the parts of
 * an assembly retyped to one do; what it only contains, such as its furniture,
 * stays out.
 */
export function entityWithRoomParts(store: IfcDataStore, view: MutablePropertyView | null | undefined, expressId: number): number[] {
  const isRoom = [originalType(store, view, expressId), effectiveContextType(store, view ?? null, expressId)].some(isSpaceLikeSpatialTypeName);
  if (!isRoom) return [expressId];
  const relationships = ownedAggregationRelationships(store, view);
  const aggregated = new Set(getAggregatedChildren(relationships, expressId));
  // Of those, the members: an element something else contains belongs there.
  const parts = effectiveSpatialMembers(store, view, expressId).filter((id) => aggregated.has(id));
  const seen = new Set<number>(); // shared: the parts can be parts of each other
  return [...new Set([expressId, ...parts.flatMap((id) => [id, ...collectAggregatedDescendants(relationships, id, seen)])])];
}

export function expandRefToElements(state: ViewerStateSnapshot, ref: EntityRef): EntityRef[] {
  const dataStore = getDataStoreForModel(state, ref.modelId);
  if (!dataStore) return [ref];

  const view = ref.modelId === 'legacy' ? getLegacySourceMutationView(state) : state.mutationViews.get(ref.modelId);
  if (expandsToContents(dataStore, view, ref.expressId)) {
    const localIds = collectSpatialSubtreeElementsWithIfcSpace(
      dataStore.spatialHierarchy, ref.expressId, spatialSubtreeRelationships(dataStore, view),
    ) ?? [];
    const ids = localIds.includes(ref.expressId)
      ? localIds
      : [ref.expressId, ...localIds];
    return ids.map((expressId) => ({ modelId: ref.modelId, expressId }));
  }

  return entityWithRoomParts(dataStore, view, ref.expressId).map((expressId) => ({ modelId: ref.modelId, expressId }));
}

function toGlobalId(modelId: string, expressId: number, state: ViewerStateSnapshot): number {
  return toGlobalIdFromModels(state.models, modelId, expressId);
}

function globalIdToRef(state: ViewerStateSnapshot, globalId: number): EntityRef | null {
  const resolved = state.resolveGlobalIdFromModels(globalId);
  if (resolved) {
    return { modelId: resolved.modelId, expressId: resolved.expressId };
  }

  if (state.models.size > 0) return null;

  if (state.ifcDataStore) {
    return { modelId: 'legacy', expressId: globalId };
  }

  return null;
}

export function basketToGlobalIds(state: ViewerStateSnapshot): Set<number> {
  const ids = new Set<number>();
  for (const str of state.pinboardEntities) {
    const ref = stringToEntityRef(str);
    ids.add(toGlobalId(ref.modelId, ref.expressId, state));
  }
  return ids;
}

/** Solo supplies global ids. Accept an unqualified local selection only when
 * no model owns it globally, otherwise an offset-zero selection leaks (#14246). */
export function selectedStoreyLocalId(
  state: Pick<ViewerState, 'models' | 'resolveGlobalIdFromModels'>,
  modelId: string,
  storeyId: number,
): number | null {
  const owner = state.resolveGlobalIdFromModels(storeyId);
  if (owner) return owner.modelId === modelId ? owner.expressId : null;
  // @raw-entity-enumeration-ok parsed storey ids only translate a partial snapshot's global ids to local ones; membership comes from effective relationships
  const storeys = state.models.get(modelId)?.ifcDataStore?.spatialHierarchy?.byStorey;
  if (!storeys || storeys.has(storeyId)) return storeyId;
  // Partial model snapshots may expose the hierarchy before the id range.
  for (const localId of storeys.keys()) {
    if (toGlobalIdFromModels(state.models, modelId, localId) === storeyId) return localId;
  }
  return null;
}

export function getSelectedStoreyElementRefs(state: ViewerStateSnapshot): EntityRef[] {
  if (state.selectedStoreys.size === 0) return [];

  const refs: EntityRef[] = [];
  if (state.models.size > 0) {
    for (const [modelId, model] of state.models) {
      const modelStore = model.ifcDataStore;
      const hierarchy = modelStore?.spatialHierarchy;
      if (!modelStore || !hierarchy) continue;
      for (const storeyId of state.selectedStoreys) {
        const localStoreyId = selectedStoreyLocalId(state, modelId, storeyId);
        if (localStoreyId === null) continue;
        const storeyElementIds = storeyContents(modelStore, state.mutationViews.get(modelId), localStoreyId);
        for (const localId of storeyElementIds) {
          refs.push({ modelId, expressId: localId });
        }
      }
    }
  } else if (state.ifcDataStore?.spatialHierarchy) {
    for (const storeyId of state.selectedStoreys) {
      const storeyElementIds = storeyContents(state.ifcDataStore, state.getMutationView('legacy') ?? undefined, storeyId);
      for (const id of storeyElementIds) {
        refs.push({ modelId: 'legacy', expressId: id });
      }
    }
  }

  return dedupeRefs(refs);
}

/** Canonical selection resolver: model-local refs, `modelId === 'legacy'` = single-model store. */
export function getSelectionBaseRefs(state: ViewerStateSnapshot): EntityRef[] {
  const refs: EntityRef[] = [];

  if (state.selectedEntitiesSet.size > 0) {
    for (const str of state.selectedEntitiesSet) {
      refs.push(stringToEntityRef(str));
    }
    return refs;
  }

  if (state.selectedEntityIds.size > 0) {
    for (const globalId of state.selectedEntityIds) {
      const resolved = globalIdToRef(state, globalId);
      if (resolved) refs.push(resolved);
    }
    return refs;
  }

  if (state.selectedEntities.length > 0) {
    return [...state.selectedEntities];
  }

  if (state.selectedEntity) {
    return [state.selectedEntity];
  }

  if (state.selectedEntityId !== null) {
    const resolved = globalIdToRef(state, state.selectedEntityId);
    if (resolved) refs.push(resolved);
  }

  return refs;
}

export function getExpandedSelectionRefs(state: ViewerStateSnapshot): EntityRef[] {
  const baseRefs = getSelectionBaseRefs(state);
  if (baseRefs.length === 0) return [];
  return dedupeRefs(baseRefs.flatMap((ref) => expandRefToElements(state, ref)));
}

/**
 * Collect all element IDs for an IfcBuildingStorey, including elements
 * contained in descendant IfcSpace nodes and the space geometry itself.
 */
export function collectIfcBuildingStoreyElementsWithIfcSpace(
  hierarchy: SpatialHierarchy,
  storeyId: number,
  relationships?: SpatialSubtreeRelationships
): number[] | null {
  if (!hierarchy.byStorey.has(storeyId) && !relationships?.isLiveStorey?.(storeyId)) return null;
  return collectSpatialSubtreeElementsWithIfcSpace(hierarchy, storeyId, relationships);
}

/**
 * What a storey or room stands for in the eye, and a storey in the basket: the set its isolation
 * uses, with rooms, their contents and assembly parts (#14441). A storey that a
 * partial source keeps out of the project tree has only its direct members.
 */
export function storeyContents(store: IfcDataStore, view: MutablePropertyView | null | undefined, storeyId: number): number[] {
  const subtree = collectSpatialSubtreeElementsWithIfcSpace(store.spatialHierarchy, storeyId, spatialSubtreeRelationships(store, view));
  const contents = (subtree ?? []).filter(entityOwnership(store, view));
  // In an edited session the subtree already starts from the live direct members.
  return subtree && view?.hasPendingChanges() ? contents : [...new Set([...effectiveSpatialMembers(store, view, storeyId), ...contents])];
}

/** `withContainers` also lists every container of the subtree, the start included:
 *  a site's terrain is drawn under the site's own id (#14563). */
export function collectSpatialSubtreeElementsWithIfcSpace(
  hierarchy: SpatialHierarchy | undefined,
  expressId: number,
  relationships?: SpatialSubtreeRelationships,
  withContainers = false,
): number[] | null {
  if (!hierarchy?.project) return null;

  const startNode = findSpatialNode(hierarchy.project, expressId);
  if (!startNode && !relationships?.isAddedContainer?.(expressId)) return null;

  const combined: number[] = [];
  const seen = new Set<number>();
  const add = (id: number) => {
    if (seen.has(id)) return;
    seen.add(id);
    combined.push(id);
  };
  /** One set for the whole subtree: its members can be parts of each other. */
  const walked = new Set<number>();
  const addMembers = (containerId: number, parsed: number[]) => {
    for (const elementId of relationships?.membersOf?.(containerId) ?? parsed) {
      add(elementId);
      // A decomposing assembly (IfcElementAssembly, IfcStair-as-container, …)
      // keeps its parts off the spatial tree, so without this they have no
      // storey assignment and storey isolation would drop the stair flights /
      // railings / landing slabs / virtual clearance volumes (#1133).
      if (relationships) {
        for (const descId of collectAggregatedDescendants(relationships, elementId, walked)) {
          add(descId);
        }
      }
    }
  };

  // A container authored this session has no parsed node: its members and
  // children come from the overlay alone. `visited` ends an authored cycle.
  const visited = new Set<number>();
  const stack: Array<[id: number, node: SpatialNode | null]> = [[expressId, startNode]];
  while (stack.length > 0) {
    const [id, node] = stack.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    if (withContainers || (node ? isSpaceLikeSpatialType(node.type) || relationships?.hasRepresentation?.(id) : relationships?.hasOwnGeometry?.(id))) add(id);
    addMembers(id, node?.elements ?? []);
    const parsed = new Map((node?.children ?? []).map(child => [child.expressId, child]));
    for (const child of relationships?.childrenOf?.(id, [...parsed.keys()]) ?? parsed.keys()) {
      // A child without a parsed node here was authored or moved this session.
      stack.push([child, parsed.get(child) ?? findSpatialNode(hierarchy.project, child)]);
    }
  }

  return combined;
}

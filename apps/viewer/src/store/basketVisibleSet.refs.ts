/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  IfcTypeEnum,
  RelationshipType,
  isSpaceLikeSpatialTypeName,
  isSpatialStructureTypeName,
  type SpatialNode,
  type SpatialHierarchy,
} from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { ownedAggregationRelationships } from '../utils/entity-ownership.js';
import { getLegacySourceMutationView } from '../sdk/adapters/model-compat.js';
import { normalizeIfcTypeName, type IfcDataStore } from '@ifc-lite/parser';
import type { EntityRef } from './types.js';
import { entityRefToString, stringToEntityRef } from './types.js';
import type { ViewerState } from './index.js';
import { toGlobalIdFromModels } from './globalId.js';
import { collectAggregatedDescendants, type AggregationRelationships } from '../utils/aggregation.js';
import { effectiveSpatialMembers } from '../lib/effective-spatial-members.js';
import { effectiveContextType } from '../components/viewer/EntityContextMenu.effective-selection.js';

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
  childrenOf?: (containerId: number, parsed: number[]) => number[];
  isNewStorey?: (containerId: number) => boolean;
  isNewSpace?: (containerId: number) => boolean;
}

/** Use the same model and edit session for containment and decomposition (#14246).
 * Without edits, keep the tree's own elements, including IFC4.3 facility parts
 * that have no byStorey/bySpace index. */
export function spatialSubtreeRelationships(
  store: IfcDataStore | null | undefined,
  view: MutablePropertyView | null | undefined,
): SpatialSubtreeRelationships | undefined {
  const relationships = ownedAggregationRelationships(store, view);
  if (!store || !relationships || !view?.hasPendingChanges()) return relationships;
  const isNew = (id: number, type: string) => !view.isDeleted(id) && view.getNewEntity(id)?.type.toUpperCase() === type;
  const { Aggregates } = RelationshipType;
  return {
    ...relationships,
    membersOf: id => effectiveSpatialMembers(store, view, id),
    childrenOf: (id, parsed) => {
      if (view.isDeleted(id)) return [];
      const live = new Set(relationships.getRelated(id, Aggregates, 'forward')
        .filter(child => isSpatialStructureTypeName(effectiveContextType(store, view, child))));
      // A partial source can nest containers with no aggregation behind them.
      // Those stay until the session deletes them or aggregates them elsewhere.
      const source = new Set(store.relationships.forward.getEdges(id, Aggregates).map(edge => edge.target));
      const kept = parsed.filter(child => live.has(child) || (!source.has(child) && !view.isDeleted(child)
        && relationships.getRelated(child, Aggregates, 'inverse').length === 0));
      return [...new Set([...kept, ...live])];
    },
    isNewStorey: id => isNew(id, 'IFCBUILDINGSTOREY'),
    isNewSpace: id => isNew(id, 'IFCSPACE'),
  };
}

export function expandRefToElements(state: ViewerStateSnapshot, ref: EntityRef): EntityRef[] {
  const dataStore = getDataStoreForModel(state, ref.modelId);
  if (!dataStore) return [ref];

  const view = ref.modelId === 'legacy' ? getLegacySourceMutationView(state) : state.mutationViews.get(ref.modelId);
  const authoredType = view?.getNewEntity(ref.expressId)?.type;
  const entityType = authoredType ? normalizeIfcTypeName(authoredType) : dataStore.entities.getTypeName(ref.expressId) ?? '';
  if (isSpatialStructureTypeName(entityType) && !isSpaceLikeSpatialTypeName(entityType)) {
    const localIds = collectSpatialSubtreeElementsWithIfcSpace(
      dataStore.spatialHierarchy, ref.expressId, spatialSubtreeRelationships(dataStore, view),
    ) ?? [];
    const ids = localIds.includes(ref.expressId)
      ? localIds
      : [ref.expressId, ...localIds];
    return ids.map((expressId) => ({ modelId: ref.modelId, expressId }));
  }

  return [ref];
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
        const storeyElementIds = effectiveSpatialMembers(modelStore, state.mutationViews.get(modelId), localStoreyId);
        for (const localId of storeyElementIds) {
          refs.push({ modelId, expressId: localId });
        }
      }
    }
  } else if (state.ifcDataStore?.spatialHierarchy) {
    for (const storeyId of state.selectedStoreys) {
      const storeyElementIds = effectiveSpatialMembers(state.ifcDataStore, state.getMutationView('legacy') ?? undefined, storeyId);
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
  if (!hierarchy.byStorey.has(storeyId) && !relationships?.isNewStorey?.(storeyId)) return null;
  return collectSpatialSubtreeElementsWithIfcSpace(hierarchy, storeyId, relationships);
}

export function collectSpatialSubtreeElementsWithIfcSpace(
  hierarchy: SpatialHierarchy | undefined,
  expressId: number,
  relationships?: SpatialSubtreeRelationships
): number[] | null {
  if (!hierarchy?.project) return null;

  const startNode = findSpatialNode(hierarchy.project, expressId);
  if (!startNode && !relationships?.isNewStorey?.(expressId)) return null;

  const combined: number[] = [];
  const seen = new Set<number>();
  const add = (id: number) => {
    if (seen.has(id)) return;
    seen.add(id);
    combined.push(id);
  };
  const addMembers = (containerId: number, parsed: number[]) => {
    for (const elementId of relationships?.membersOf?.(containerId) ?? parsed) {
      add(elementId);
      // A decomposing assembly (IfcElementAssembly, IfcStair-as-container, …)
      // keeps its parts off the spatial tree, so without this they have no
      // storey assignment and storey isolation would drop the stair flights /
      // railings / landing slabs / virtual clearance volumes (#1133).
      if (relationships) {
        for (const descId of collectAggregatedDescendants(relationships, elementId)) {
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
    if (node ? node.type === IfcTypeEnum.IfcSpace : relationships?.isNewSpace?.(id)) add(id);
    addMembers(id, node?.elements ?? []);
    const parsed = new Map((node?.children ?? []).map(child => [child.expressId, child]));
    for (const child of relationships?.childrenOf?.(id, [...parsed.keys()]) ?? parsed.keys()) {
      // A child without a parsed node here was authored or moved this session.
      stack.push([child, parsed.get(child) ?? findSpatialNode(hierarchy.project, child)]);
    }
  }

  return combined;
}

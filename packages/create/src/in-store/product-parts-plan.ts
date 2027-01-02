/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Plan recursive removal of a whole and its decomposed parts (`IfcRelAggregates`
 * and `IfcRelNests`) against the live effective state (source + unsaved overlay).
 */

import { RelationshipType } from '@ifc-lite/data';
import { storeHasSourceEntity, type MutablePropertyView } from '@ifc-lite/mutations';
import {
  extractExactRelatedIds,
  getInheritanceChainAcrossSchemas,
  normalizeIfcTypeName,
  resolveEffectiveRelationshipOverlay,
  type EffectiveRelationshipOverlay,
  type IfcDataStore,
} from '@ifc-lite/parser';

const DECOMP_RELS = ['IfcRelAggregates', 'IfcRelNests'] as const;
/** Spatial elements hold contained elements and spatial structure beyond parts. */
const SPATIAL_BASES = ['IfcProject', 'IfcSpatialElement', 'IfcSpatialStructureElement'] as const;

export interface RemoveWithPartsPlan {
  readonly removed: number[];
  readonly removedSet: Set<number>;
  readonly kept: Array<{ expressId: number; reason: string }>;
  readonly decompRelIds: Set<number>;
}

const isDecompType = (type: string): boolean => type === 'IfcRelAggregates' || type === 'IfcRelNests';

function isAlive(store: IfcDataStore, view: MutablePropertyView | null | undefined, id: number): boolean {
  if (view?.isDeleted(id)) return false;
  if (storeHasSourceEntity(store, id)) return true;
  if ((view?.readNewEntity?.(id) ?? view?.getNewEntity(id)) != null) return true;
  if (store.sharedFile?.records.has(id)) return true;
  // Reconstructed IFCX stores keep base entities outside entityIndex.byId.
  return store.entityIndex.byId.size === 0 && store.getEntity?.(id) != null;
}

function effectiveTypeName(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
  id: number,
): string | null {
  const created = view?.readNewEntity?.(id) ?? view?.getNewEntity(id);
  const raw = view?.getEntityTypeMutation(id)?.newType
    ?? created?.type
    ?? (storeHasSourceEntity(store, id) ? store.entities.getTypeName(id) : undefined)
    ?? store.sharedFile?.records.get(id)?.type
    ?? (store.entityIndex.byId.size === 0 ? store.getEntity?.(id)?.type : undefined);
  return raw && raw !== 'Unknown' ? normalizeIfcTypeName(raw) : null;
}

function assertNotSpatial(type: string | null, id: number, rootId: number): void {
  if (!type) return;
  const chain = getInheritanceChainAcrossSchemas(type);
  if (!SPATIAL_BASES.some((base) => chain.includes(base))) return;
  if (id === rootId) {
    if (type === 'IfcBuildingStorey') {
      throw new Error(
        `bim.store.removeWithParts: cannot remove spatial element IfcBuildingStorey #${id}; use bim.store.deleteStorey instead.`,
      );
    }
    throw new Error(
      `bim.store.removeWithParts: cannot remove spatial element ${type} #${id}; spatial elements hold contained elements and spatial structure beyond parts — remove or rehome their contents explicitly or use bim.store.removeEntity.`,
    );
  }
  throw new Error(
    `bim.store.removeWithParts: cannot remove spatial element ${type} #${id} found under #${rootId}; remove or rehome spatial elements explicitly.`,
  );
}

function readRelOverlay(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
): EffectiveRelationshipOverlay | null {
  if (!view || !view.hasPendingChanges()) return null;
  return resolveEffectiveRelationshipOverlay(store, {
    createdEntities: () => view.readNewEntities?.() ?? view.getNewEntities(),
    mutatedEntityIds: () => view.getEffectiveChanges().flatMap(({ entityId }) => {
      if (view.isDeleted(entityId)) return [];
      const src = store.entities.getTypeName(entityId);
      const next = view.getEntityTypeMutation(entityId)?.newType;
      return src === 'Unknown' || src.toUpperCase().startsWith('IFCREL') || next?.toUpperCase().startsWith('IFCREL')
        ? [entityId]
        : [];
    }),
    namedAttributes: (id) => view.getAttributeMutationsForEntity(id).map(({ name, value }) => [name, value] as const),
    positionalAttributes: (id) => view.getPositionalMutationsForEntity(id) ?? [],
    entityType: (id) => view.getEntityTypeMutation(id)?.newType,
    isDeleted: (id) => view.isDeleted(id),
  });
}

/**
 * Resolve `rootId` and all live decomposed parts (`IfcRelAggregates` / `IfcRelNests`),
 * refusing spatial elements and cycles without writing anything. Parts that also belong
 * to a living whole outside the removed set stay along with everything below them.
 */
export function planRemoveWithParts(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
  rootId: number,
): RemoveWithPartsPlan {
  if (!isAlive(store, view, rootId)) {
    return { removed: [], removedSet: new Set(), kept: [], decompRelIds: new Set() };
  }
  assertNotSpatial(effectiveTypeName(store, view, rootId), rootId, rootId);

  const relOverlay = readRelOverlay(store, view);
  const isDeletedRel = (relId: number): boolean =>
    (view?.isDeleted(relId) ?? false) || (relOverlay?.supersededSourceIds.has(relId) ?? false);

  const overlayForward = new Map<number, number[]>();
  const overlayInverse = new Map<number, number[]>();
  const overlayDecompRels: Array<{ relationshipId: number; relating: readonly number[]; related: readonly number[] }> = [];
  for (const rel of relOverlay?.relationships ?? []) {
    if (!isDecompType(rel.relationshipType)) continue;
    overlayDecompRels.push(rel);
    for (const parent of rel.relating) {
      let list = overlayForward.get(parent);
      if (!list) { list = []; overlayForward.set(parent, list); }
      for (const child of rel.related) list.push(child);
    }
    for (const child of rel.related) {
      let list = overlayInverse.get(child);
      if (!list) { list = []; overlayInverse.set(child, list); }
      for (const parent of rel.relating) list.push(parent);
    }
  }

  const relatedIds = (id: number, direction: 'forward' | 'inverse'): number[] => {
    const seen = new Set<number>();
    if (store.relationships) {
      for (const relType of DECOMP_RELS) {
        for (const target of extractExactRelatedIds(store, id, relType, direction, isDeletedRel)) {
          if (isAlive(store, view, target)) seen.add(target);
        }
      }
    }
    const overlayMap = direction === 'forward' ? overlayForward : overlayInverse;
    for (const target of overlayMap.get(id) ?? []) {
      if (isAlive(store, view, target)) seen.add(target);
    }
    return [...seen];
  };

  // Iterative 3-color DFS (1 = on active path, 2 = completed) detects cycles without stack overflow
  // while permitting shared-part diamonds (DAGs) inside the same assembly.
  const visitState = new Map<number, 1 | 2>();
  const reachable: number[] = [];
  const childrenInSubtree = new Map<number, number[]>();
  const rootChildren = relatedIds(rootId, 'forward');
  visitState.set(rootId, 1);
  reachable.push(rootId);
  childrenInSubtree.set(rootId, rootChildren);
  const stack: Array<{ id: number; children: number[]; idx: number }> = [
    { id: rootId, children: rootChildren, idx: 0 },
  ];

  while (stack.length > 0) {
    const top = stack[stack.length - 1];
    if (top.idx >= top.children.length) {
      visitState.set(top.id, 2);
      stack.pop();
      continue;
    }
    const child = top.children[top.idx++];
    const state = visitState.get(child);
    if (state === 1) {
      throw new Error(`bim.store.removeWithParts: cycle detected in decomposition relations involving #${child}.`);
    }
    if (state === 2) continue;
    assertNotSpatial(effectiveTypeName(store, view, child), child, rootId);
    const grandChildren = relatedIds(child, 'forward');
    visitState.set(child, 1);
    reachable.push(child);
    childrenInSubtree.set(child, grandChildren);
    stack.push({ id: child, children: grandChildren, idx: 0 });
  }

  const reachableSet = new Set(reachable);
  const removedSet = new Set(reachable);
  const keptReasons = new Map<number, string>();
  const keptQueue: number[] = [];

  // Wave 1: any strict descendant with a living whole outside the reachable subtree stays.
  for (const id of reachable) {
    if (id === rootId) continue;
    const externalWholes = relatedIds(id, 'inverse').filter((parent) => !reachableSet.has(parent));
    if (externalWholes.length === 0) continue;
    removedSet.delete(id);
    const wholeRefs = externalWholes.map((whole) => `#${whole}`).join(', ');
    keptReasons.set(
      id,
      externalWholes.length === 1
        ? `Also a part of living whole ${wholeRefs}`
        : `Also a part of living wholes ${wholeRefs}`,
    );
    keptQueue.push(id);
  }

  // Wave 2: anything held by a kept part stays too (BFS fixpoint).
  for (let qi = 0; qi < keptQueue.length; qi++) {
    const keptParent = keptQueue[qi];
    for (const child of childrenInSubtree.get(keptParent) ?? []) {
      if (child === rootId || !removedSet.has(child)) continue;
      removedSet.delete(child);
      keptReasons.set(child, `Held by kept part #${keptParent}`);
      keptQueue.push(child);
    }
  }

  // Collect only decomposition relationships touching removed elements so cleanup stays O(degree).
  const decompRelIds = new Set<number>();
  if (store.relationships) {
    for (const id of removedSet) {
      for (const half of [store.relationships.forward, store.relationships.inverse]) {
        for (const relType of [RelationshipType.Aggregates, RelationshipType.Nests]) {
          for (const edge of half.getEdges(id, relType)) {
            if (edge.relationshipId > 0 && !isDeletedRel(edge.relationshipId)) {
              decompRelIds.add(edge.relationshipId);
            }
            for (const shadowed of edge.shadowedRelationshipIds ?? []) {
              if (shadowed > 0 && !isDeletedRel(shadowed)) decompRelIds.add(shadowed);
            }
          }
        }
      }
    }
  }
  for (const rel of overlayDecompRels) {
    if (rel.relating.some((id) => removedSet.has(id)) || rel.related.some((id) => removedSet.has(id))) {
      decompRelIds.add(rel.relationshipId);
    }
  }

  return {
    removed: reachable.filter((id) => removedSet.has(id)),
    removedSet,
    kept: reachable
      .filter((id) => keptReasons.has(id))
      .map((expressId) => ({ expressId, reason: keptReasons.get(expressId)! })),
    decompRelIds,
  };
}

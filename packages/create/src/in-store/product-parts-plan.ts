/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Unified planning for `removeWithParts`: resolves decomposition (`IfcRelAggregates`
 * / `IfcRelNests`) AND hosted-feature ownership against the live effective state
 * before any mutation happens.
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
import { readFeatureHostGraph, refs } from './hosted-features.js';
import { AnchorEntityReader } from './resolve-anchor.js';

const DECOMP_RELS = ['IfcRelAggregates', 'IfcRelNests'] as const;
/** Spatial elements hold contained elements and spatial structure beyond parts. */
const SPATIAL_BASES = ['IfcProject', 'IfcSpatialElement', 'IfcSpatialStructureElement'] as const;

export interface ResolvedDecompRel {
  readonly relating: readonly number[];
  readonly related: readonly number[];
}

export interface RemoveWithPartsPlan {
  readonly removed: number[];
  readonly removedSet: Set<number>;
  readonly kept: Array<{ expressId: number; reason: string }>;
  readonly hosted: { readonly features: number[]; readonly relationships: number[] };
  /** Effective endpoints of every decomposition relation touching removed entities/features. */
  readonly decompRels: Map<number, ResolvedDecompRel>;
}

const isDecompType = (type: string): boolean => type === 'IfcRelAggregates' || type === 'IfcRelNests';

/** Single membership predicate shared by preview and commit (matches `StoreEditor.removeEntity`). */
export function isLiveRemovableEntity(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
  id: number,
): boolean {
  if (view?.isDeleted(id)) return false;
  if ((view?.readNewEntity?.(id) ?? view?.getNewEntity(id)) != null) return true;
  return storeHasSourceEntity(store, id);
}

/** Refuse IFCX, tabular, or hydrated room stores lacking a STEP entity index in both preview and commit. */
function assertSupportedStore(store: IfcDataStore): void {
  const unsupported = store.sourceKind === 'tabular'
    || store.schemaVersion === 'IFC5'
    || (store.entityIndex.byId.size === 0
      && (store.entities.count > 0 || (store.sharedFile?.records.size ?? 0) > 0));
  if (unsupported) {
    throw new Error(
      'bim.store.removeWithParts: not supported for IFCX, tabular, or hydrated room models without a STEP entity index; use bim.store.removeEntity instead.',
    );
  }
}

function effectiveTypeName(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
  id: number,
): string | null {
  const created = view?.readNewEntity?.(id) ?? view?.getNewEntity(id);
  const raw = view?.getEntityTypeMutation(id)?.newType
    ?? created?.type
    ?? (storeHasSourceEntity(store, id) ? store.entities.getTypeName(id) : undefined);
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
    mutatedEntityIds: () => {
      const editedIds = view.getEditedEntityIds?.() ?? new Set(view.getEffectiveChanges().map((c) => c.entityId));
      const relIds: number[] = [];
      for (const entityId of editedIds) {
        if (view.isDeleted(entityId)) continue;
        const src = store.entities.getTypeName(entityId);
        const next = view.getEntityTypeMutation(entityId)?.newType;
        if (src === 'Unknown' || src.toUpperCase().startsWith('IFCREL') || next?.toUpperCase().startsWith('IFCREL')) {
          relIds.push(entityId);
        }
      }
      return relIds;
    },
    namedAttributes: (id) => view.getAttributeMutationsForEntity(id).map(({ name, value }) => [name, value] as const),
    positionalAttributes: (id) => view.getPositionalMutationsForEntity(id) ?? [],
    entityType: (id) => view.getEntityTypeMutation(id)?.newType,
    isDeleted: (id) => view.isDeleted(id),
  });
}

/**
 * Resolve `rootId`, all live decomposed parts (`IfcRelAggregates` / `IfcRelNests`),
 * and all hosted features/relationships in one read-only pass before any mutation.
 */
export function planRemoveWithParts(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
  rootId: number,
): RemoveWithPartsPlan {
  assertSupportedStore(store);
  if (!isLiveRemovableEntity(store, view, rootId)) {
    return {
      removed: [],
      removedSet: new Set(),
      kept: [],
      hosted: { features: [], relationships: [] },
      decompRels: new Map(),
    };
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
          if (isLiveRemovableEntity(store, view, target)) seen.add(target);
        }
      }
    }
    const overlayMap = direction === 'forward' ? overlayForward : overlayInverse;
    for (const target of overlayMap.get(id) ?? []) {
      if (isLiveRemovableEntity(store, view, target)) seen.add(target);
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

  const reader = new AnchorEntityReader(store, view);
  const featureGraph = readFeatureHostGraph(reader);

  const reachableSet = new Set(reachable);
  const removedSet = new Set(reachable);
  const keptReasons = new Map<number, string>();
  const keptQueue: number[] = [];

  // Wave 1: any strict descendant owned by a living whole or living host outside the reachable subtree stays.
  for (const id of reachable) {
    if (id === rootId) continue;
    const externalWholes = relatedIds(id, 'inverse').filter((parent) => !reachableSet.has(parent));
    if (externalWholes.length > 0) {
      removedSet.delete(id);
      const wholeRefs = externalWholes.map((whole) => `#${whole}`).join(', ');
      keptReasons.set(
        id,
        externalWholes.length === 1
          ? `Also a part of living whole ${wholeRefs}`
          : `Also a part of living wholes ${wholeRefs}`,
      );
      keptQueue.push(id);
      continue;
    }
    const externalHosts = (featureGraph.hostsOfFeature.get(id) ?? [])
      .filter((host) => !reachableSet.has(host) && isLiveRemovableEntity(store, view, host));
    if (externalHosts.length > 0) {
      removedSet.delete(id);
      const hostRefs = externalHosts.map((host) => `#${host}`).join(', ');
      keptReasons.set(
        id,
        externalHosts.length === 1
          ? `Hosted by living element ${hostRefs}`
          : `Hosted by living elements ${hostRefs}`,
      );
      keptQueue.push(id);
    }
  }

  // Wave 2: anything held (decomposed or hosted) by a kept element stays too.
  for (let qi = 0; qi < keptQueue.length; qi++) {
    const keptParent = keptQueue[qi];
    for (const child of childrenInSubtree.get(keptParent) ?? []) {
      if (child === rootId || !removedSet.has(child)) continue;
      removedSet.delete(child);
      keptReasons.set(child, `Held by kept part #${keptParent}`);
      keptQueue.push(child);
    }
    for (const feature of featureGraph.featuresOfHost.get(keptParent) ?? []) {
      if (feature === rootId || !removedSet.has(feature)) continue;
      removedSet.delete(feature);
      keptReasons.set(feature, `Hosted by kept element #${keptParent}`);
      keptQueue.push(feature);
    }
  }

  const removed = reachable.filter((id) => removedSet.has(id));
  const hosted = featureGraph.resolveHosted(removed);

  // Contradiction check: a feature cannot stay without a living host.
  for (const featureId of hosted.features) {
    if (keptReasons.has(featureId)) {
      throw new Error(
        `bim.store.removeWithParts: cannot keep shared part #${featureId} because its host is being removed and a hosted feature cannot stay without a host.`,
      );
    }
    const externalWhole = relatedIds(featureId, 'inverse').find((parent) => !removedSet.has(parent));
    if (externalWhole !== undefined) {
      throw new Error(
        `bim.store.removeWithParts: cannot remove host of feature #${featureId} because #${featureId} is still a part of living whole #${externalWhole} and cannot stay without a host.`,
      );
    }
  }

  // Resolve effective endpoints of every decomposition relation touching removed elements/features.
  // Overlay/edited relations keep the exact endpoints resolved above (preserving named list vs quoted positional string).
  const decompRels = new Map<number, ResolvedDecompRel>();
  const allDoomed = new Set<number>([...removedSet, ...hosted.features]);
  for (const rel of overlayDecompRels) {
    if (rel.relating.some((id) => allDoomed.has(id)) || rel.related.some((id) => allDoomed.has(id))) {
      decompRels.set(rel.relationshipId, { relating: rel.relating, related: rel.related });
    }
  }
  if (store.relationships) {
    for (const id of allDoomed) {
      for (const half of [store.relationships.forward, store.relationships.inverse]) {
        for (const relType of [RelationshipType.Aggregates, RelationshipType.Nests]) {
          for (const edge of half.getEdges(id, relType)) {
            const relIds = edge.shadowedRelationshipIds
              ? [edge.relationshipId, ...edge.shadowedRelationshipIds]
              : [edge.relationshipId];
            for (const relId of relIds) {
              if (relId <= 0 || isDeletedRel(relId) || decompRels.has(relId)) continue;
              const entity = reader.entity(relId);
              if (!entity) continue;
              decompRels.set(relId, {
                relating: refs(entity.attributes[4]),
                related: refs(entity.attributes[5]),
              });
            }
          }
        }
      }
    }
  }

  return {
    removed,
    removedSet,
    kept: reachable
      .filter((id) => keptReasons.has(id))
      .map((expressId) => ({ expressId, reason: keptReasons.get(expressId)! })),
    hosted,
    decompRels,
  };
}

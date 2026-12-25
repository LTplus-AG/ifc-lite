/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Fast paths for headless query enumeration, counting, and storey resolution.
 *
 * Keeps exact membership, ordering, pagination errors, and mutation semantics
 * identical to the reference walks while avoiding scanning non-product STEP
 * records, building EntityNodes outside the requested window, or scanning
 * unrelated relationship types during storey lookup.
 */

import {
  RelationshipType,
  relationshipTypeName,
  resolvedTypeName,
  sourceEntityClasses,
  type Edge,
} from '@ifc-lite/data';
import {
  expandTypes,
  isQueryableObjectType,
  normalizeIfcTypeName,
  type IfcDataStore,
} from '@ifc-lite/parser';
import {
  iterateEffectiveEntityIds,
  type EffectiveEntityId,
  type MutablePropertyView,
} from '@ifc-lite/mutations';
import type { EntityData, EntityRef, QueryDescriptor } from '../index.js';
import type { PendingOverlay } from './overlay.js';

const PRODUCT_TYPE_CACHE = new Map<string, boolean>();
const PRODUCT_TYPE_CACHE_LIMIT = 4096;

/** Memoized wrapper around `isQueryableObjectType` (schema classes are static). */
export function isProductTypeCached(type: string): boolean {
  const key = type.toUpperCase();
  const cached = PRODUCT_TYPE_CACHE.get(key);
  if (cached !== undefined) return cached;
  const result = isQueryableObjectType(key);
  if (PRODUCT_TYPE_CACHE.size >= PRODUCT_TYPE_CACHE_LIMIT) PRODUCT_TYPE_CACHE.clear();
  PRODUCT_TYPE_CACHE.set(key, result);
  return result;
}

export interface PaginationWindow {
  skipOffset: number;
  maxLimit: number;
}

/** Validate `offset` and `limit` identically to `Array.prototype.slice` + `PaginationError`. */
export function validatePagination(
  descriptor: QueryDescriptor,
  PaginationError: new (message: string) => Error,
): PaginationWindow {
  let skipOffset = 0;
  let maxLimit = Infinity;
  if (descriptor.offset != null) {
    if (!Number.isFinite(descriptor.offset) || descriptor.offset < 0) {
      throw new PaginationError(`Invalid offset: ${descriptor.offset} (must be a non-negative finite number)`);
    }
    skipOffset = Math.trunc(descriptor.offset);
  }
  if (descriptor.limit != null) {
    if (!Number.isFinite(descriptor.limit) || descriptor.limit < 0) {
      throw new PaginationError(`Invalid limit: ${descriptor.limit} (must be a non-negative finite number)`);
    }
    maxLimit = Math.trunc(descriptor.limit);
  }
  return { skipOffset, maxLimit };
}

function hasNonProductSourceRetypedToProduct(
  store: IfcDataStore,
  view: MutablePropertyView,
  retypes: ReadonlyMap<number, { readonly newType: string }>,
): boolean {
  for (const [id, mutation] of retypes) {
    if (view.isDeleted(id) || !isProductTypeCached(mutation.newType)) continue;
    const isCreated = view.hasNewEntity ? view.hasNewEntity(id) : view.getNewEntity(id) != null;
    if (isCreated) continue;
    // @raw-entity-enumeration-ok point lookup of original source class for sparse retype check
    const sourceType = (store.entityIndex.byId.get(id) ?? store.deferredEntityIndex?.get(id))?.type;
    if (sourceType && !isProductTypeCached(sourceType)) return true;
  }
  return false;
}

function* filterProducts(iter: IterableIterator<EffectiveEntityId>): IterableIterator<EffectiveEntityId> {
  for (const item of iter) {
    if (isProductTypeCached(item.type)) yield item;
  }
}

/**
 * Iterate effective candidate entities matching `requested` types (or all
 * queryable object types when `requested` is `null`), preserving exact
 * `iterateEffectiveEntityIds` order and membership.
 */
export function iterateQueryCandidates(
  store: IfcDataStore,
  view: MutablePropertyView | null,
  requested: readonly string[] | null,
): IterableIterator<EffectiveEntityId> {
  if (requested !== null) {
    if (requested.length === 0) return [][Symbol.iterator]();
    return iterateEffectiveEntityIds(store, view, requested);
  }
  // Tabular/IFCX stores have an empty STEP `byType` map and enumerate in table
  // row order; keep the direct iterator so row order is preserved identically.
  // @raw-entity-enumeration-ok size check distinguishes STEP type-bucket stores from tabular stores
  if (store.entityIndex.byType.size === 0) {
    return filterProducts(iterateEffectiveEntityIds(store, view, undefined));
  }
  const retypes = view?.getTypeMutations?.();
  if (view && retypes && retypes.size > 0 && hasNonProductSourceRetypedToProduct(store, view, retypes)) {
    // A non-product source record retyped into a product class must appear at
    // its original source-bucket position, matching the unfiltered scan order.
    return filterProducts(iterateEffectiveEntityIds(store, view, undefined));
  }
  const productTypes: string[] = [];
  const seenTypes = new Set<string>();
  const addType = (rawType: string): void => {
    const upper = rawType.toUpperCase();
    if (!seenTypes.has(upper) && isProductTypeCached(upper)) {
      seenTypes.add(upper);
      productTypes.push(upper);
    }
  };
  for (const type of sourceEntityClasses(store)) addType(type);
  if (retypes) {
    for (const mutation of retypes.values()) addType(mutation.newType);
  }
  if (view) {
    for (const created of view.readNewEntityKinds?.() ?? view.getNewEntities()) {
      const effective = retypes?.get(created.expressId)?.newType ?? created.type;
      addType(effective);
    }
  }
  if (productTypes.length === 0) return [][Symbol.iterator]();
  return iterateEffectiveEntityIds(store, view, productTypes);
}

/**
 * Fast `QueryBackendMethods.count`: skips EntityNode allocation when no
 * property filters are present, while honouring pagination validation and bounds.
 */
export function countQueryEntities(
  store: IfcDataStore,
  view: MutablePropertyView | null,
  descriptor: QueryDescriptor,
  PaginationError: new (message: string) => Error,
  filteredCount: () => number,
): number {
  if (descriptor.filters && descriptor.filters.length > 0) {
    return filteredCount();
  }
  const { skipOffset, maxLimit } = validatePagination(descriptor, PaginationError);
  if (maxLimit === 0) return 0;

  const requested = descriptor.types && descriptor.types.length > 0
    ? expandTypes(descriptor.types, store.schemaVersion)
    : null;
  const stopAt = maxLimit === Infinity ? Infinity : skipOffset + maxLimit;
  let total = 0;
  for (const _ of iterateQueryCandidates(store, view, requested)) {
    total++;
    if (total >= stopAt) break;
  }
  return Math.min(Math.max(0, total - skipOffset), maxLimit);
}

function fastEntityType(store: IfcDataStore, expressId: number): string | null {
  // @raw-entity-enumeration-ok point existence check for one entity during storey walk, matching entityData()
  const rawRef = store.entityIndex.byId.get(expressId);
  if (!rawRef) return null;
  const fromTable = store.entities.getTypeName(expressId);
  const type = fromTable !== 'Unknown' ? fromTable : normalizeIfcTypeName(rawRef.type);
  return !type || type === 'Unknown' ? null : type;
}

function edgeMatchesRelType(
  store: IfcDataStore,
  edge: Edge,
  expectedRelType: string,
  aliasCounts?: Map<string, number>,
): boolean {
  const relIds = edge.shadowedRelationshipIds
    ? [edge.relationshipId, ...edge.shadowedRelationshipIds]
    : [edge.relationshipId];
  const fallbackType = relationshipTypeName(edge.type);
  for (let i = 0; i < relIds.length; i++) {
    const relationshipId = relIds[i];
    if (aliasCounts) {
      const aliasKey = `${edge.target}:${edge.type}:${relationshipId}`;
      const remaining = aliasCounts.get(aliasKey) ?? 0;
      if (remaining > 0) {
        aliasCounts.set(aliasKey, remaining - 1);
        continue;
      }
    }
    const declaredType = store.schemaVersion === 'IFC5'
      ? undefined
      : resolvedTypeName(store.entities, relationshipId);
    if ((declaredType ?? fallbackType) === expectedRelType) return true;
  }
  return false;
}

function firstInverseTarget(
  store: IfcDataStore,
  entityId: number,
  relEnum: RelationshipType,
  expectedRelType: string,
  aliasCounts?: Map<string, number>,
): number | undefined {
  const edges = store.relationships?.inverse.getEdges(entityId, relEnum);
  if (!edges || edges.length === 0) return undefined;
  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i];
    if (edgeMatchesRelType(store, edge, expectedRelType, aliasCounts)) {
      return edge.target;
    }
  }
  return undefined;
}

function firstInverseDecompositionTarget(store: IfcDataStore, entityId: number): number | undefined {
  const inverse = store.relationships?.inverse;
  if (!inverse) return undefined;
  const aggEdges = inverse.getEdges(entityId, RelationshipType.Aggregates);
  const nestEdges = inverse.getEdges(entityId, RelationshipType.Nests);
  if (aggEdges.length > 0) {
    let aliasCounts: Map<string, number> | undefined;
    if (nestEdges.length > 0) {
      aliasCounts = new Map<string, number>();
      for (let i = 0; i < nestEdges.length; i++) {
        const edge = nestEdges[i];
        const relIds = edge.shadowedRelationshipIds
          ? [edge.relationshipId, ...edge.shadowedRelationshipIds]
          : [edge.relationshipId];
        for (let j = 0; j < relIds.length; j++) {
          const key = `${edge.target}:${RelationshipType.Aggregates}:${relIds[j]}`;
          aliasCounts.set(key, (aliasCounts.get(key) ?? 0) + 1);
        }
      }
    }
    for (let i = 0; i < aggEdges.length; i++) {
      const edge = aggEdges[i];
      if (edgeMatchesRelType(store, edge, 'IfcRelAggregates', aliasCounts)) {
        return edge.target;
      }
    }
  }
  if (nestEdges.length > 0) {
    for (let i = 0; i < nestEdges.length; i++) {
      const edge = nestEdges[i];
      if (edgeMatchesRelType(store, edge, 'IfcRelNests')) {
        return edge.target;
      }
    }
  }
  return undefined;
}

function resolveStoreyWithOverlay(
  ref: EntityRef,
  entityData: (ref: EntityRef) => EntityData | null,
  related: (ref: EntityRef, relType: string, direction: 'forward' | 'inverse') => EntityRef[],
): EntityData | null {
  let current = entityData(ref);
  const visited = new Set<string>();
  while (current) {
    const key = `${current.ref.modelId}:${current.ref.expressId}`;
    if (visited.has(key)) break;
    visited.add(key);
    if (current.type === 'IfcBuildingStorey') return current;
    const containedRefs = related(current.ref, 'IfcRelContainedInSpatialStructure', 'inverse');
    let next = containedRefs.length > 0 ? entityData(containedRefs[0]) : null;
    if (!next) {
      const aggRefs = related(current.ref, 'IfcRelAggregates', 'inverse');
      if (aggRefs.length > 0) {
        next = entityData(aggRefs[0]);
      } else {
        const nestRefs = related(current.ref, 'IfcRelNests', 'inverse');
        if (nestRefs.length > 0) next = entityData(nestRefs[0]);
      }
    }
    current = next;
  }
  return null;
}

export type CachedStoreyFields = Omit<EntityData, 'ref'>;

/**
 * Resolve the containing `IfcBuildingStorey` using the exact same upward walk
 * (`containedIn ?? decomposedBy`) as `QueryNamespace.storey`, avoiding full
 * relationship-graph scans and repeated EntityNode construction when unedited.
 */
export function resolveStoreyFast(
  store: IfcDataStore,
  ref: EntityRef,
  pending: PendingOverlay | null,
  entityData: (ref: EntityRef) => EntityData | null,
  related: (ref: EntityRef, relType: string, direction: 'forward' | 'inverse') => EntityRef[],
  storeyCache: Map<number, CachedStoreyFields>,
): EntityData | null {
  if (pending) {
    return resolveStoreyWithOverlay(ref, entityData, related);
  }
  let currentId = ref.expressId;
  let currentType = fastEntityType(store, currentId);
  if (!currentType) return null;

  let visited: Set<number> | null = null;
  let hops = 0;
  const firstId = currentId;

  while (true) {
    if (currentType === 'IfcBuildingStorey') {
      let cached = storeyCache.get(currentId);
      if (!cached) {
        const full = entityData({ modelId: ref.modelId, expressId: currentId });
        if (!full) return null;
        cached = {
          globalId: full.globalId,
          name: full.name,
          type: full.type,
          description: full.description,
          objectType: full.objectType,
        };
        storeyCache.set(currentId, cached);
      }
      return { ref: { modelId: ref.modelId, expressId: currentId }, ...cached };
    }

    let nextId: number | undefined;
    let nextType: string | null = null;
    const containedTarget = firstInverseTarget(
      store,
      currentId,
      RelationshipType.ContainsElements,
      'IfcRelContainedInSpatialStructure',
    );
    if (containedTarget !== undefined) {
      nextType = fastEntityType(store, containedTarget);
      if (nextType) nextId = containedTarget;
    }
    if (nextId === undefined) {
      const decomposedTarget = firstInverseDecompositionTarget(store, currentId);
      if (decomposedTarget !== undefined) {
        nextType = fastEntityType(store, decomposedTarget);
        if (nextType) nextId = decomposedTarget;
      }
    }
    if (nextId === undefined || !nextType) return null;

    hops++;
    if (hops === 1) {
      if (nextId === firstId) return null;
    } else {
      if (!visited) {
        visited = new Set<number>([firstId, currentId]);
      }
      if (visited.has(nextId)) return null;
      visited.add(nextId);
    }
    currentId = nextId;
    currentType = nextType;
  }
}

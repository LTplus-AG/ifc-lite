/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Enumeration for headless queries: which elements a query looks at, in the
 * same order as the full walk, without visiting records that are not objects.
 */

import { sourceEntityClasses } from '@ifc-lite/data';
import { isQueryableObjectType, type IfcDataStore } from '@ifc-lite/parser';
import {
  iterateEffectiveEntityIds,
  type EffectiveEntityId,
  type MutablePropertyView,
} from '@ifc-lite/mutations';
import type { QueryDescriptor } from '../index.js';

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

function* filterProducts(iter: IterableIterator<EffectiveEntityId>): IterableIterator<EffectiveEntityId> {
  for (const item of iter) {
    if (isProductTypeCached(item.type)) yield item;
  }
}

/**
 * Iterate effective candidate entities matching `requested` types (or all
 * queryable object types when `requested` is `null`), in the order and with
 * the membership of `iterateEffectiveEntityIds`.
 */
export function iterateQueryCandidates(
  store: IfcDataStore,
  view: MutablePropertyView | null,
  requested: readonly string[] | null,
): IterableIterator<EffectiveEntityId> {
  if (requested !== null) return iterateEffectiveEntityIds(store, view, requested);
  // Walk everything where the classes alone do not say which records count and
  // where: a store that is not STEP has no class buckets, and a retyped record
  // keeps the place of its original class.
  // @raw-entity-enumeration-ok size check distinguishes STEP type-bucket stores from tabular stores
  if (store.entityIndex.byType.size === 0 || (view?.getTypeMutations?.().size ?? 0) > 0) {
    return filterProducts(iterateEffectiveEntityIds(store, view, undefined));
  }
  const productTypes = new Set<string>();
  const addType = (type: string): void => {
    if (isProductTypeCached(type)) productTypes.add(type.toUpperCase());
  };
  for (const type of sourceEntityClasses(store)) addType(type);
  if (view) {
    for (const created of view.readNewEntityKinds?.() ?? view.getNewEntities()) addType(created.type);
  }
  if (productTypes.size === 0) return [][Symbol.iterator]();
  return iterateEffectiveEntityIds(store, view, [...productTypes]);
}

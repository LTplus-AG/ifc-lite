/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-validation-run caching wrapper for {@link IFCDataAccessor}.
 */

import type { IFCDataAccessor, PartOfRelation } from '../types.js';
import { BoundedCache } from '../bounded-cache.js';

/** Memoize a single-argument accessor lookup keyed by express ID. */
function memoById<T>(fn: (expressId: number) => T): (expressId: number) => T {
  const cache = new Map<number, T>();
  return (expressId: number): T => {
    if (cache.has(expressId)) return cache.get(expressId) as T;
    const value = fn(expressId);
    cache.set(expressId, value);
    return value;
  };
}

/** Memoize a two-argument accessor lookup keyed by express ID + name. */
function memoByIdAndKey<T>(
  fn: (expressId: number, key: string) => T
): (expressId: number, key: string) => T {
  const cache = new BoundedCache<string, T>();
  return (expressId: number, key: string): T => {
    const cacheKey = `${expressId}\u0000${key}`;
    if (cache.has(cacheKey)) return cache.get(cacheKey) as T;
    const value = fn(expressId, key);
    cache.set(cacheKey, value);
    return value;
  };
}

/**
 * Wrap an accessor so per-entity lookups are computed once for one validation
 * run. Compound entity/name lookup caches are bounded (#4057); evicted
 * compound lookups are recomputed. Per-entity caches remain proportional to
 * the model population so repeated specification scans do not re-parse it.
 *
 * The validator re-checks the same entities once per specification, and
 * real-world IDS documents carry hundreds of specifications over the
 * same entity population. Most accessor implementations re-extract
 * property sets from the raw source buffer on every call, which made
 * validation O(specifications × entities × source-parses) — tens of
 * minutes of CPU for documents that validate in seconds once cached.
 */
export function createCachedAccessor(accessor: IFCDataAccessor): IFCDataAccessor {
  let allEntityIds: number[] | undefined;
  const entitiesByType = new Map<string, number[]>();

  const cached: IFCDataAccessor = {
    getEntityType: memoById((id) => accessor.getEntityType(id)),
    getEntityName: memoById((id) => accessor.getEntityName(id)),
    getGlobalId: memoById((id) => accessor.getGlobalId(id)),
    getDescription: memoById((id) => accessor.getDescription(id)),
    getObjectType: memoById((id) => accessor.getObjectType(id)),
    getPropertySets: memoById((id) => accessor.getPropertySets(id)),
    getClassifications: memoById((id) => accessor.getClassifications(id)),
    getMaterials: memoById((id) => accessor.getMaterials(id)),
    getAttribute: memoByIdAndKey((id, name) => accessor.getAttribute(id, name)),
    getParent: memoByIdAndKey((id, rel) =>
      accessor.getParent(id, rel as PartOfRelation)
    ) as IFCDataAccessor['getParent'],
    getPropertyValue: (id, psetName, propName) =>
      accessor.getPropertyValue(id, psetName, propName),
    getEntitiesByType(typeName: string): number[] {
      let ids = entitiesByType.get(typeName);
      if (!ids) {
        ids = accessor.getEntitiesByType(typeName);
        entitiesByType.set(typeName, ids);
      }
      return ids;
    },
    getAllEntityIds(): number[] {
      if (!allEntityIds) allEntityIds = accessor.getAllEntityIds();
      return allEntityIds;
    },
  };

  // Optional methods: only surface them when the underlying accessor
  // does — facet checkers feature-detect these.
  if (accessor.getPredefinedTypeRaw) {
    cached.getPredefinedTypeRaw = memoById(accessor.getPredefinedTypeRaw.bind(accessor));
  }
  if (accessor.getAttributeNames) {
    cached.getAttributeNames = memoById((id) => accessor.getAttributeNames!(id));
  }
  if (accessor.isEntityReferenceAttribute) {
    const isReference = accessor.isEntityReferenceAttribute.bind(accessor);
    cached.isEntityReferenceAttribute = memoByIdAndKey(isReference);
  }
  if (accessor.getAttributeXsdTypes) {
    cached.getAttributeXsdTypes = memoByIdAndKey(accessor.getAttributeXsdTypes.bind(accessor));
  }
  if (accessor.getAncestors) {
    cached.getAncestors = memoByIdAndKey((id, rel) =>
      accessor.getAncestors!(id, rel as PartOfRelation)
    ) as IFCDataAccessor['getAncestors'];
  }
  if (accessor.getSchemaVersion) {
    // Model-wide, not per-entity — compute once and hand back the
    // same value forever for this accessor's lifetime.
    const schemaVersion = accessor.getSchemaVersion();
    cached.getSchemaVersion = () => schemaVersion;
  }
  if (accessor.getTypeEntityType) {
    cached.getTypeEntityType = memoById((id) => accessor.getTypeEntityType!(id));
  }
  if (accessor.getEntitiesWithProperties) {
    let result: number[] | undefined;
    let computed = false;
    cached.getEntitiesWithProperties = () => {
      if (!computed) {
        computed = true;
        result = accessor.getEntitiesWithProperties!();
      }
      return result;
    };
  }
  if (accessor.getEntitiesWithClassifications) {
    let result: number[] | undefined;
    let computed = false;
    cached.getEntitiesWithClassifications = () => {
      if (!computed) {
        computed = true;
        result = accessor.getEntitiesWithClassifications!();
      }
      return result;
    };
  }
  if (accessor.getEntitiesWithMaterials) {
    let result: number[] | undefined;
    let computed = false;
    cached.getEntitiesWithMaterials = () => {
      if (!computed) {
        computed = true;
        result = accessor.getEntitiesWithMaterials!();
      }
      return result;
    };
  }
  if (accessor.getEntitiesWithPartOf) {
    const partOfCache = new Map<string, number[] | undefined>();
    cached.getEntitiesWithPartOf = (relation: PartOfRelation, anyRelation?: boolean) => {
      const key = anyRelation ? '*' : relation;
      if (partOfCache.has(key)) return partOfCache.get(key);
      const value = accessor.getEntitiesWithPartOf!(relation, anyRelation);
      partOfCache.set(key, value);
      return value;
    };
  }

  return cached;
}

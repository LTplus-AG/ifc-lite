/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { RelationshipType, type PropertySet, type QuantitySet } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import { extractPropertiesOnDemand, extractQuantitiesOnDemand, extractPsetsFromIds } from './columnar-parser.js';
import { readOccurrenceQuantities } from './current-occurrence-quantities.js';
import { EntityExtractor } from './entity-extractor.js';
import { BufferEntitySource } from './entity-source.js';

/**
 * An assembled store before its lazy accessor methods are attached — every
 * data field of an {@link IfcDataStore} except the four accessors.
 */
export type IfcStoreData = Omit<
  IfcDataStore,
  'getEntity' | 'getEntitiesByType' | 'getProperties' | 'getQuantities'
>;

/** True when `prop` is a lazy getter that has not materialized its whole-model map yet. */
function isUnmaterializedLazyMap(store: IfcDataStore, prop: 'onDemandPropertyMap' | 'onDemandQuantityMap'): boolean {
  return typeof Object.getOwnPropertyDescriptor(store, prop)?.get === 'function';
}

const typeRankCache = new WeakMap<object, Map<string, Map<number, number>>>();

/** Order multi-set direct lookups to match `rebuildOnDemandMaps` (`byType` order) before and after lazy materialization. */
function orderByType(store: IfcDataStore, targetType: 'IFCPROPERTYSET' | 'IFCELEMENTQUANTITY', ids: number[]): number[] {
  if (ids.length <= 1) return ids;
  // @raw-entity-enumeration-ok mirrors rebuildOnDemandMaps byType ordering when an entity has multiple property/quantity sets
  const list = store.entityIndex?.byType?.get(targetType);
  if (!list || list.length === 0) return ids;
  let byKind = typeRankCache.get(store.entityIndex);
  if (!byKind) { byKind = new Map(); typeRankCache.set(store.entityIndex, byKind); }
  let rank = byKind.get(targetType);
  if (!rank) {
    rank = new Map<number, number>();
    for (let i = 0; i < list.length; i++) rank.set(list[i], i);
    byKind.set(targetType, rank);
  }
  return ids.sort((a, b) => (rank.get(a) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b) ?? Number.MAX_SAFE_INTEGER));
}

/** Direct lookup of property/quantity set ids without building the whole-model map (O(degree) for single-set entities; multi-set ordering lazily caches `byType` ranks once per store). */
function directDefinedSetIds(store: IfcDataStore, expressId: number, targetType: 'IFCPROPERTYSET' | 'IFCELEMENTQUANTITY'): number[] | null {
  const inverse = store.relationships?.inverse;
  // @raw-entity-enumeration-ok point lookup of parsed source pset/qset STEP type matching onDemandPropertyMap
  const byId = store.entityIndex?.byId;
  if (!inverse || !byId) return null;
  const targets = inverse.getTargets(expressId, RelationshipType.DefinesByProperties);
  if (!targets || targets.length === 0) return [];
  const ids: number[] = [];
  for (let i = 0; i < targets.length; i++) {
    const id = targets[i];
    if (byId.get(id)?.type.toUpperCase() === targetType && !ids.includes(id)) ids.push(id);
  }
  return orderByType(store, targetType, ids);
}

/**
 * Attach the lazy `getEntity` / `getEntitiesByType` / `getProperties` /
 * `getQuantities` accessors to an assembled store, in place, and return it.
 *
 * These accessors lazily read entity/property/quantity data from the store's
 * `source` buffer (via the on-demand maps + byte index) rather than from
 * pre-materialised tables, so every store-construction path must attach them.
 * There are three such paths — the fresh columnar parse, the worker→main
 * transport reconstruction, and the on-disk cache restore — and this helper is
 * the single home for the wiring so they can never drift apart. (A cache
 * restore that skipped this shipped a store missing `getEntity`, which crashed
 * the Properties panel via `EntityNode.allAttributes`.)
 *
 * Requires `source`, `entityIndex`, and the on-demand maps to already be
 * populated on `store`.
 */
export function attachDataStoreAccessors(
  store: IfcStoreData,
  options?: { directLazyLookup?: boolean },
): IfcDataStore {
  const full = store as IfcDataStore;
  const directLazyLookup = options?.directLazyLookup === true;
  const entitySource = new BufferEntitySource(full.source, full.entityIndex);

  full.getEntity = (expressId) => entitySource.getEntity(expressId);
  full.getEntitiesByType = (typeName) => entitySource.getEntitiesByType(typeName);
  full.getProperties = (expressId) => {
    if (directLazyLookup && full.source.length > 0 && isUnmaterializedLazyMap(full, 'onDemandPropertyMap')) {
      const ids = directDefinedSetIds(full, expressId, 'IFCPROPERTYSET');
      if (ids !== null) {
        if (ids.length > 0) return extractPsetsFromIds(full, new EntityExtractor(full.source), ids) as PropertySet[];
        return full.properties.count > 0 ? full.properties.getForEntity(expressId) : [];
      }
    }
    if (full.onDemandPropertyMap && full.onDemandPropertyMap.size > 0) {
      // extractPropertiesOnDemand returns a richer pset shape (extra type/value
      // metadata); narrow to the PropertySet[] the store contract exposes.
      return extractPropertiesOnDemand(full, expressId) as PropertySet[];
    }
    return full.properties.getForEntity(expressId);
  };
  full.getQuantities = (expressId) => {
    if (directLazyLookup && full.source.length > 0 && isUnmaterializedLazyMap(full, 'onDemandQuantityMap')) {
      const ids = directDefinedSetIds(full, expressId, 'IFCELEMENTQUANTITY');
      if (ids !== null) {
        if (ids.length > 0) return readOccurrenceQuantities(full, ids) as QuantitySet[];
        return full.quantities.count > 0 ? full.quantities.getForEntity(expressId) : [];
      }
    }
    if (full.onDemandQuantityMap && full.onDemandQuantityMap.size > 0) {
      return extractQuantitiesOnDemand(full, expressId);
    }
    return full.quantities.getForEntity(expressId);
  };

  return full;
}

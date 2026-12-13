/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { RelationshipType } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';

const typeRankCache = new WeakMap<object, Map<string, Map<number, number>>>();

/** Order multi-set direct lookups to match `rebuildOnDemandMaps` (`byType` order) before and after lazy materialization. */
export function orderByType(store: IfcDataStore, targetType: 'IFCPROPERTYSET' | 'IFCELEMENTQUANTITY', ids: number[]): number[] {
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
export function directDefinedSetIds(store: IfcDataStore, expressId: number, targetType: 'IFCPROPERTYSET' | 'IFCELEMENTQUANTITY'): number[] | null {
  const inverse = store.relationships?.inverse;
  // @raw-entity-enumeration-ok point lookup of parsed source pset/qset STEP type matching onDemandPropertyMap
  const byId = store.entityIndex?.byId;
  if (!inverse || !byId) return null;
  const targets = inverse.getTargets(expressId, RelationshipType.DefinesByProperties);
  if (!targets || targets.length === 0) return [];
  const ids: number[] = [];
  for (let i = 0; i < targets.length; i++) {
    const id = targets[i];
    if ((byId.get(id) ?? store.deferredEntityIndex?.get(id))?.type.toUpperCase() === targetType && !ids.includes(id)) ids.push(id);
  }
  return orderByType(store, targetType, ids);
}

export function relatedQuantitySetIds(store: IfcDataStore, id: number): readonly number[] {
  return (store.onDemandQuantityMap ? store.onDemandQuantityMap.get(id)
    : directDefinedSetIds(store, id, 'IFCELEMENTQUANTITY')) ?? [];
}

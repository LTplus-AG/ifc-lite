/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { RelationshipType } from '@ifc-lite/data';
import { getReference } from './attribute-helpers.js';
import type { IfcDataStore } from './columnar-parser.js';
import { getEntityRefFromStore } from './columnar-parser-root-attributes.js';
import { effectiveMetadataRecord, type MetadataReadView } from './effective-metadata-record.js';
import { propertyDefinitionRefsOfValue } from './property-definition-refs.js';

const strictRef = (value: unknown): number | null => {
  const id = typeof value === 'number' ? value
    : typeof value === 'string' && /^#\d+$/.test(value) ? getReference(value) : undefined;
  return id !== undefined && Number.isSafeInteger(id) && id > 0 ? id : null;
};

/**
 * True when `ownerId` has a live inverse `DefinesByProperties` target with no
 * readable definition record (for example a dangling `#999` inside a set-valued
 * `RelatingPropertyDefinition` that `propertyDefinitionsInModel` drops).
 */
export function hasDanglingDefinedTarget(store: IfcDataStore, ownerId: number, view?: MetadataReadView): boolean {
  const inverse = store.relationships?.inverse;
  if (!inverse) return false;
  if (!view) {
    return (inverse.getTargets(ownerId, RelationshipType.DefinesByProperties) ?? [])
      .some(target => !getEntityRefFromStore(store, target));
  }
  if (typeof inverse.getEdges !== 'function') {
    return (inverse.getTargets(ownerId, RelationshipType.DefinesByProperties) ?? [])
      .some(target => !view.isDeleted(target) && !effectiveMetadataRecord(store, target, view));
  }
  const retypes = view.getTypeMutations?.();
  return inverse.getEdges(ownerId, RelationshipType.DefinesByProperties).some(edge => {
    if (view.isDeleted(edge.target) || effectiveMetadataRecord(store, edge.target, view)) return false;
    const relIds = [edge.relationshipId, ...(edge.shadowedRelationshipIds ?? [])];
    return relIds.some(relId => {
      if (view.isDeleted(relId)) return false;
      const edited = retypes?.has(relId)
        || view.getPositionalMutationsForEntity(relId) !== null
        || view.getAttributeMutationsForEntity(relId).length > 0;
      if (!edited) return true;
      const record = effectiveMetadataRecord(store, relId, view);
      return !!record
        && record.type.toUpperCase() === 'IFCRELDEFINESBYPROPERTIES'
        && Array.isArray(record.attributes[4])
        && record.attributes[4].some(member => strictRef(member) === ownerId)
        && propertyDefinitionRefsOfValue(record.attributes[5], strictRef).includes(edge.target);
    });
  });
}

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

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { RelationshipType } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import { getEntityRefFromStore } from './columnar-parser-root-attributes.js';
import { strictRef } from './current-type-relationships.js';
import { effectiveMetadataRecord, type MetadataReadView } from './effective-metadata-record.js';
import { propertyDefinitionRefsOfValue } from './property-definition-refs.js';
import { selectionRelationshipEditIds } from './selection-relationship-edits.js';

const danglingEditCaches = new WeakMap<IfcDataStore, WeakMap<MetadataReadView, {
  revision: number;
  source: IfcDataStore['source'];
  owners: Set<number>;
}>>();

function isDanglingTarget(store: IfcDataStore, target: number, view: MetadataReadView): boolean {
  if (view.isDeleted(target)) return false;
  if (getEntityRefFromStore(store, target)) return false;
  return !effectiveMetadataRecord(store, target, view);
}

function relationHasDanglingTarget(store: IfcDataStore, relId: number, ownerId: number, view: MetadataReadView): boolean {
  const record = effectiveMetadataRecord(store, relId, view);
  return !!record
    && record.type.toUpperCase() === 'IFCRELDEFINESBYPROPERTIES'
    && Array.isArray(record.attributes[4])
    && record.attributes[4].some(member => strictRef(member) === ownerId)
    && propertyDefinitionRefsOfValue(record.attributes[5], strictRef).some(target => isDanglingTarget(store, target, view));
}

function editedDanglingOwners(store: IfcDataStore, view: MetadataReadView): ReadonlySet<number> {
  let byStore = danglingEditCaches.get(store);
  if (!byStore) { byStore = new WeakMap(); danglingEditCaches.set(store, byStore); }
  const revision = view.getMutationRevision();
  const cached = byStore.get(view);
  if (cached && cached.revision === revision && cached.source === store.source) return cached.owners;

  const owners = new Set<number>();
  const retypes = view.getTypeMutations?.();
  const candidates = new Set(selectionRelationshipEditIds(store, view));
  // Skip other edited relationship classes before decoding their records.
  for (const relId of candidates) {
    const type = retypes?.get(relId)?.newType ?? getEntityRefFromStore(store, relId)?.type;
    if (type && type.toUpperCase() !== 'IFCRELDEFINESBYPROPERTIES') candidates.delete(relId);
  }
  for (const row of view.getNewEntities?.() ?? []) {
    const type = retypes?.get(row.expressId)?.newType ?? row.type;
    if (type.toUpperCase() === 'IFCRELDEFINESBYPROPERTIES') candidates.add(row.expressId);
  }
  for (const relId of candidates) {
    if (view.isDeleted(relId)) continue;
    const record = effectiveMetadataRecord(store, relId, view);
    if (!record || record.type.toUpperCase() !== 'IFCRELDEFINESBYPROPERTIES' || !Array.isArray(record.attributes[4])) continue;
    if (!propertyDefinitionRefsOfValue(record.attributes[5], strictRef).some(target => isDanglingTarget(store, target, view))) continue;
    for (const member of record.attributes[4]) {
      const ownerId = strictRef(member);
      if (ownerId !== null) owners.add(ownerId);
    }
  }
  byStore.set(view, { revision, source: store.source, owners });
  return owners;
}

/**
 * True when `ownerId` has a live inverse `DefinesByProperties` target with no
 * readable definition record (for example a dangling `#999` inside a set-valued
 * `RelatingPropertyDefinition` that `propertyDefinitionsInModel` drops).
 * On an inverse graph without `getEdges` the relationship behind a source target
 * is unknown, so a dangling source target stays true even after the view deletes
 * or edits its relationship.
 */
export function hasDanglingDefinedTarget(store: IfcDataStore, ownerId: number, view?: MetadataReadView): boolean {
  const inverse = store.relationships?.inverse;
  if (!view) {
    return (inverse?.getTargets(ownerId, RelationshipType.DefinesByProperties) ?? [])
      .some(target => !getEntityRefFromStore(store, target));
  }
  if (editedDanglingOwners(store, view).has(ownerId)) return true;
  if (typeof inverse?.getEdges !== 'function') {
    return (inverse?.getTargets(ownerId, RelationshipType.DefinesByProperties) ?? [])
      .some(target => isDanglingTarget(store, target, view));
  }
  const canListEdits = Boolean(view.getAttributeOverrideEntityIds || view.getEffectiveChanges);
  const retypes = view.getTypeMutations?.();
  return inverse.getEdges(ownerId, RelationshipType.DefinesByProperties).some(edge => {
    const dangling = isDanglingTarget(store, edge.target, view);
    if (!dangling && canListEdits) return false;
    const relIds = [edge.relationshipId, ...(edge.shadowedRelationshipIds ?? [])];
    return relIds.some(relId => {
      if (view.isDeleted(relId)) return false;
      const edited = Boolean(retypes?.has(relId)
        || view.getPositionalMutationsForEntity(relId) !== null
        || view.getAttributeMutationsForEntity(relId).length > 0);
      if (!edited) return dangling;
      return relationHasDanglingTarget(store, relId, ownerId, view);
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

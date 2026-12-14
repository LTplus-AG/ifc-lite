/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { RelationshipType } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import { getEntityRefFromStore } from './columnar-parser-root-attributes.js';
import { strictRef } from './attribute-helpers.js';
import { effectiveMetadataRecord, entityTypeMutation, hasDefinitionTargetEdit, viewNewEntity, type MetadataReadView } from './effective-metadata-record.js';
import { readSourcePropertyDefinitionValue } from './property-definition-refs.js';
import { selectionRelationshipEditIds } from './selection-relationship-edits.js';
import { legacyMissingRelationships } from './selection-relationship-ids.js';
import {
  CurrentQuantityRefusal,
  MAX_RELATION_REFERENCES,
  MAX_RELATIONSHIPS,
  resolveCurrentTypeRelationships,
  type CurrentTypeRelationships,
} from './current-type-relationships.js';

const danglingEditCaches = new WeakMap<IfcDataStore, WeakMap<MetadataReadView, {
  revision: number;
  source: IfcDataStore['source'];
  owners: Set<number>;
}>>();

function isDanglingTarget(store: IfcDataStore, target: number, view: MetadataReadView): boolean {
  if (target <= 0) return true;
  if (view.isDeleted(target)) return false;
  if (getEntityRefFromStore(store, target)) return false;
  return !effectiveMetadataRecord(store, target, view);
}

function canListEdits(view: MetadataReadView): boolean {
  return Boolean(view.getAttributeOverrideEntityIds || view.getEffectiveChanges);
}

type TypeMutationMap = ReadonlyMap<number, { readonly newType: string }>;

function hoistedTypeMutations(view?: MetadataReadView): TypeMutationMap | undefined {
  return view && !view.getEntityTypeMutation ? view.getTypeMutations?.() : undefined;
}

function isRelationEdited(view: MetadataReadView, relId: number, retypes?: TypeMutationMap): boolean {
  return Boolean(entityTypeMutation(view, relId, retypes) !== undefined
    || view.getPositionalMutationsForEntity(relId) !== null
    || view.getAttributeMutationsForEntity(relId).length > 0);
}

function sourcePropertyDefinitionValue(store: IfcDataStore, relId: number) {
  const ref = getEntityRefFromStore(store, relId);
  if (!ref || !store.source?.length) return null;
  return readSourcePropertyDefinitionValue(store.source, ref);
}

function sourceRelationHasDanglingTarget(store: IfcDataStore, relId: number, view?: MetadataReadView): boolean {
  if (!store.source?.length) return false;
  const relating = sourcePropertyDefinitionValue(store, relId);
  if (!relating) return true;
  return relating.ids.some(target => view ? isDanglingTarget(store, target, view) : (target <= 0 || !getEntityRefFromStore(store, target)));
}

function unindexedRowDangles(
  store: IfcDataStore, relId: number, ownerId: number, knownSubject: boolean,
  view: MetadataReadView | undefined, retypes: TypeMutationMap | undefined, listEdits: boolean,
): boolean {
  try {
    if (view) {
      if (view.isDeleted(relId)) return false;
      if (isRelationEdited(view, relId, retypes)) return !listEdits && relationHasDanglingTarget(store, relId, ownerId, view, retypes);
    }
    if (!store.source?.length) return false;
    if (!knownSubject) {
      const entity = store.getEntity(relId);
      if (!entity) return true;
      if (!Array.isArray(entity.attributes[4]) || !entity.attributes[4].some(member => strictRef(member) === ownerId)) return false;
    }
    return sourceRelationHasDanglingTarget(store, relId, view);
  } catch {
    // swallow-ok: one undecodable unindexed relationship row makes ownership unknowable for all owners, so report dangling conservatively
    return true;
  }
}

function hasUnindexedDanglingTarget(store: IfcDataStore, ownerId: number, view?: MetadataReadView): boolean {
  const listEdits = view ? canListEdits(view) : false;
  if (!store.source?.length && (!view || listEdits)) return false;
  const index = store.selectionRelationshipIndex;
  const candidates: Array<readonly [number, boolean]> = [];
  if (index) {
    for (const id of index.exceptionalSubjects.get(ownerId) ?? []) candidates.push([id, true]);
    for (const id of index.retryTypeRows) candidates.push([id, false]);
  } else {
    for (const id of legacyMissingRelationships(store).get('IFCRELDEFINESBYPROPERTIES') ?? []) candidates.push([id, false]);
  }
  if (candidates.length === 0) return false;
  const retypes = hoistedTypeMutations(view);
  const seen = new Set<number>();
  for (const [relId, knownSubject] of candidates) {
    if (seen.has(relId)) continue;
    seen.add(relId);
    const ref = getEntityRefFromStore(store, relId);
    if (!ref || (view ? entityTypeMutation(view, relId, retypes) ?? ref.type : ref.type).toUpperCase() !== 'IFCRELDEFINESBYPROPERTIES') continue;
    if (unindexedRowDangles(store, relId, ownerId, knownSubject, view, retypes, listEdits)) return true;
  }
  return false;
}

const DEFINITION_SET_KEYWORD = 'IFCPROPERTYSETDEFINITIONSET';

function hasInvalidDefinedTarget(store: IfcDataStore, value: unknown, view: MetadataReadView): boolean {
  const single = strictRef(value);
  if (single !== null) return isDanglingTarget(store, single, view);
  if (!Array.isArray(value)) return true;
  const wrapped = value.length === 2
    && typeof value[0] === 'string'
    && value[0].toUpperCase() === DEFINITION_SET_KEYWORD
    && Array.isArray(value[1]);
  const members: unknown[] = wrapped ? value[1] : value;
  if (members.length === 0) return true;
  for (const member of members) {
    const target = strictRef(member);
    if (target === null || isDanglingTarget(store, target, view)) return true;
  }
  return false;
}

function effectiveRelationHasInvalidTarget(
  store: IfcDataStore,
  relId: number,
  targetValue: unknown,
  view: MetadataReadView,
  retypes?: TypeMutationMap,
): boolean {
  if (hasDefinitionTargetEdit(store, relId, view, retypes)) return hasInvalidDefinedTarget(store, targetValue, view);
  return sourceRelationHasDanglingTarget(store, relId, view);
}

function relationHasDanglingTarget(store: IfcDataStore, relId: number, ownerId: number, view: MetadataReadView, retypes?: TypeMutationMap): boolean {
  const record = effectiveMetadataRecord(store, relId, view);
  return !!record
    && record.type.toUpperCase() === 'IFCRELDEFINESBYPROPERTIES'
    && Array.isArray(record.attributes[4])
    && record.attributes[4].some(member => strictRef(member) === ownerId)
    && effectiveRelationHasInvalidTarget(store, relId, record.attributes[5], view, retypes);
}

function editedDanglingOwners(store: IfcDataStore, view: MetadataReadView): ReadonlySet<number> {
  let byStore = danglingEditCaches.get(store);
  if (!byStore) { byStore = new WeakMap(); danglingEditCaches.set(store, byStore); }
  const revision = view.getMutationRevision();
  const cached = byStore.get(view);
  if (cached && cached.revision === revision && cached.source === store.source) return cached.owners;

  const owners = new Set<number>();
  const retypes = hoistedTypeMutations(view);
  const candidates = new Set(selectionRelationshipEditIds(store, view));
  // Skip other edited relationship classes before decoding their records.
  for (const relId of candidates) {
    const type = entityTypeMutation(view, relId, retypes)
      ?? viewNewEntity(view, relId)?.type
      ?? getEntityRefFromStore(store, relId)?.type;
    if (type && type.toUpperCase() !== 'IFCRELDEFINESBYPROPERTIES') candidates.delete(relId);
  }
  for (const row of view.getNewEntities?.() ?? []) {
    const type = entityTypeMutation(view, row.expressId, retypes) ?? row.type;
    if (type.toUpperCase() === 'IFCRELDEFINESBYPROPERTIES') candidates.add(row.expressId);
  }
  for (const relId of candidates) {
    if (view.isDeleted(relId)) continue;
    const record = effectiveMetadataRecord(store, relId, view);
    if (!record || record.type.toUpperCase() !== 'IFCRELDEFINESBYPROPERTIES' || !Array.isArray(record.attributes[4])) continue;
    if (!effectiveRelationHasInvalidTarget(store, relId, record.attributes[5], view, retypes)) continue;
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
      .some(target => target <= 0 || !getEntityRefFromStore(store, target))
      || hasUnindexedDanglingTarget(store, ownerId);
  }
  if (editedDanglingOwners(store, view).has(ownerId)) return true;
  if (typeof inverse?.getEdges !== 'function') {
    return (inverse?.getTargets(ownerId, RelationshipType.DefinesByProperties) ?? [])
      .some(target => isDanglingTarget(store, target, view))
      || hasUnindexedDanglingTarget(store, ownerId, view);
  }
  const listEdits = canListEdits(view);
  const retypes = hoistedTypeMutations(view);
  return inverse.getEdges(ownerId, RelationshipType.DefinesByProperties).some(edge => {
    const dangling = isDanglingTarget(store, edge.target, view);
    if (!dangling && listEdits) return false;
    const relIds = [edge.relationshipId, ...(edge.shadowedRelationshipIds ?? [])];
    return relIds.some(relId => {
      if (view.isDeleted(relId)) return false;
      const edited = isRelationEdited(view, relId, retypes);
      if (!edited) return dangling;
      return relationHasDanglingTarget(store, relId, ownerId, view, retypes);
    });
  }) || hasUnindexedDanglingTarget(store, ownerId, view);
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

const EMPTY_TOMBSTONES: ReadonlySet<number> = new Set();
const SOURCE_ONLY_VIEW: MetadataReadView = {
  isDeleted: () => false,
  getNewEntities: () => [],
  getNewEntity: () => null,
  getPositionalMutationsForEntity: () => null,
  getAttributeMutationsForEntity: () => [],
  getMutationRevision: () => 0,
  getAttributeOverrideEntityIds: () => [],
  getTombstones: () => EMPTY_TOMBSTONES,
};

const sourceRelationshipCaches = new WeakMap<IfcDataStore, {
  source: IfcDataStore['source'];
  relationships: CurrentTypeRelationships | null;
}>();

const SOURCE_LOOKUP_FAILURE = 'Source relationship lookup failed';

function wrapSourceLookup(
  raw: (id: number) => readonly number[],
  failed: Set<number>,
): (id: number) => readonly number[] {
  return (id: number) => {
    if (failed.has(id)) throw new CurrentQuantityRefusal(SOURCE_LOOKUP_FAILURE);
    try {
      return raw(id);
    } catch (error) {
      if (error instanceof CurrentQuantityRefusal) throw error;
      failed.add(id);
      console.warn('[material-volumes] Source relationship lookup failed', error);
      throw new CurrentQuantityRefusal(SOURCE_LOOKUP_FAILURE);
    }
  };
}

function resolveSourceTypeRelationships(store: IfcDataStore): CurrentTypeRelationships | null {
  const cached = sourceRelationshipCaches.get(store);
  if (cached && cached.source === store.source) return cached.relationships;
  try {
    const raw = resolveCurrentTypeRelationships(store, SOURCE_ONLY_VIEW);
    const relationships: CurrentTypeRelationships = {
      typesOf: wrapSourceLookup(raw.typesOf, new Set()),
      definitionsOf: wrapSourceLookup(raw.definitionsOf, new Set()),
    };
    sourceRelationshipCaches.set(store, { source: store.source, relationships });
    return relationships;
  } catch (error) {
    sourceRelationshipCaches.set(store, { source: store.source, relationships: null });
    if (!(error instanceof CurrentQuantityRefusal)) {
      console.warn('[material-volumes] Source relationship read failed', error);
    }
    return null;
  }
}

function hasSourceRelationshipRefusal(store: IfcDataStore): boolean {
  if (!store.source?.length) return false;
  const index = store.selectionRelationshipIndex;
  if (index) {
    if (index.typeRefusals.size > 0 || index.typeRows > MAX_RELATIONSHIPS || index.typeReferences > MAX_RELATION_REFERENCES) return true;
    return index.retryTypeRows.length > 0 && resolveSourceTypeRelationships(store) === null;
  }
  return resolveSourceTypeRelationships(store) === null;
}

function ownerNeedsSourceRelationshipRead(
  store: IfcDataStore,
  ownerId: number,
  missingKey: 'IFCRELDEFINESBYTYPE' | 'IFCRELDEFINESBYPROPERTIES',
): boolean {
  const index = store.selectionRelationshipIndex;
  if (index) {
    return index.retryTypeRows.length > 0
      || (index.exceptionalSubjects.get(ownerId)?.length ?? 0) > 0
      || (missingKey === 'IFCRELDEFINESBYPROPERTIES' && index.typeExceptionalReferences.size > 0)
      || (missingKey === 'IFCRELDEFINESBYPROPERTIES' && Boolean(store.relationshipsPending) && (index.typeDefinitions.get(ownerId)?.length ?? 0) > 0);
  }
  return true;
}

function readSourceRelationTargets(
  store: IfcDataStore,
  ownerId: number,
  kind: 'typesOf' | 'definitionsOf',
): readonly number[] | null {
  const relationships = resolveSourceTypeRelationships(store);
  if (!relationships) return null;
  try {
    return relationships[kind](ownerId);
  } catch (error) {
    if (error instanceof CurrentQuantityRefusal) return null;
    throw error;
  }
}

export function sourceQuantityInventoryDiffers(store: IfcDataStore, ownerId: number, listed: readonly number[]): boolean {
  if (!store.source?.length) return false;
  if (hasSourceRelationshipRefusal(store)) return true;
  if (!ownerNeedsSourceRelationshipRead(store, ownerId, 'IFCRELDEFINESBYPROPERTIES')) return false;
  const current = readSourceRelationTargets(store, ownerId, 'definitionsOf');
  if (!current) return true;
  const saved = new Set(listed);
  const attached = new Set(current);
  const isQuantityOrUnreadable = (id: number) => {
    const ref = getEntityRefFromStore(store, id);
    return !ref || ref.type.toUpperCase() === 'IFCELEMENTQUANTITY';
  };
  return current.some(id => !saved.has(id) && isQuantityOrUnreadable(id))
    || listed.some(id => !attached.has(id) && isQuantityOrUnreadable(id));
}

export function sourceTypeIdForElement(store: IfcDataStore, entityId: number): { typeId: number | undefined; refused: boolean } {
  const direct = () => store.relationships?.getRelated(entityId, RelationshipType.DefinesByType, 'inverse')[0];
  if (!store.source?.length) return { typeId: direct(), refused: false };
  if (hasSourceRelationshipRefusal(store)) return { typeId: undefined, refused: true };
  if (!ownerNeedsSourceRelationshipRead(store, entityId, 'IFCRELDEFINESBYTYPE')) return { typeId: direct(), refused: false };
  const types = readSourceRelationTargets(store, entityId, 'typesOf');
  return types ? { typeId: types[0], refused: false } : { typeId: undefined, refused: true };
}

export function sourceRelatedQuantitySetIds(
  store: IfcDataStore,
  ownerId: number,
  onMissingMember?: () => void,
): readonly number[] {
  if (!store.source?.length) return relatedQuantitySetIds(store, ownerId);
  if (hasSourceRelationshipRefusal(store)) {
    onMissingMember?.();
    return [];
  }
  if (!ownerNeedsSourceRelationshipRead(store, ownerId, 'IFCRELDEFINESBYPROPERTIES')) {
    return relatedQuantitySetIds(store, ownerId);
  }
  const targets = readSourceRelationTargets(store, ownerId, 'definitionsOf');
  if (!targets) {
    onMissingMember?.();
    return [];
  }
  return targets;
}

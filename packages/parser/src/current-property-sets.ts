/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { PropertyValueType, RelationshipType, type PropertySet } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import type { EntityRef } from './types.js';
import { EntityExtractor } from './entity-extractor.js';
import { hasViewAttributeValue, viewNewEntity, type MetadataReadView } from './effective-metadata-record.js';
import { extractPsetsFromIds, extractSourceTypeProperties, type TypePropertyInfo } from './on-demand-extractors.js';
import { propertyDefinitionRefsOfValue, readSourcePropertyDefinitionValue } from './property-definition-refs.js';
import { namesMember } from './relation-members.js';
import { inversePropertyRelationships, propertyRecord, propertyReference, type PropertyReadView } from './current-property-record.js';
import { appendSetsFromSecondSource, setIdentityKey } from './property-set-merge.js';
import { getEntityRefFromStore } from './columnar-parser-root-attributes.js';
import { getInheritanceChain, normalizeIfcTypeName } from './ifc-schema.js';
import { PREDEFINED_PROPERTY_SET_CLASSES, isReadingPredefinedSetNames, readPredefinedPropertySets, type PredefinedPropertySetRef } from './predefined-property-set.js';
import { resolveCurrentTypeIdForProperties } from './current-type-relationships.js';

const MAX_PROPERTY_REFERENCES = 262_144;
type Sets = TypePropertyInfo['properties'];

function relations(store: IfcDataStore, view: PropertyReadView, subject: number, type: string, edge: RelationshipType): number[] {
  const candidates = new Set(inversePropertyRelationships(store, subject, edge));
  const created = view.getNewEntitiesReferencing?.(subject) ?? view.getNewEntities();
  let retypes: ReadonlyMap<number, { readonly newType: string }> | undefined;
  for (const row of created) {
    const retype = view.getEntityTypeMutation ? view.getEntityTypeMutation(row.expressId) : (retypes ??= view.getTypeMutations?.())?.get(row.expressId);
    if ((retype?.newType ?? row.type).toUpperCase() === type) candidates.add(row.expressId);
  }
  for (const id of view.getAttributeOverrideEntityIds?.([type], subject) ?? []) candidates.add(id);
  // Source relationship order is the source map's order; it decides which
  // same-named set claims an ordinary property edit. Authored ids follow it.
  return [...candidates].sort((a, b) => {
    const left = getEntityRefFromStore(store, a)?.byteOffset ?? Infinity;
    const right = getEntityRefFromStore(store, b)?.byteOffset ?? Infinity;
    return left === right ? a - b : left - right;
  }).filter(id => {
    const row = propertyRecord(store, id, view);
    return row?.type.toUpperCase() === type && namesMember(view, id, row, subject);
  });
}

function definitions(store: IfcDataStore, id: number, view: PropertyReadView): { own: number[]; related: number[]; type: boolean; by: Map<number, number[]> } {
  const record = propertyRecord(store, id, view);
  const by = new Map<number, number[]>(); // Set -> the relations that attach it, and the type itself for its own list.
  if (!record) return { own: [], related: [], type: false, by };
  const type = getInheritanceChain(record.type).includes('IfcTypeObject');
  const count = referenceCounter();
  const refs = (value: unknown) => propertyDefinitionRefsOfValue(value, member => {
    count();
    return propertyReference(member);
  });
  const ownSourceRef = type && !hasViewAttributeValue(view, id, 5, 'HasPropertySets')
    ? getEntityRefFromStore(store, id) : undefined;
  const own = !type ? [] : ownSourceRef && store.source.length
    ? typeOwnPropertySetIds(new EntityExtractor(store.source), ownSourceRef, count)
    : refs(record.attributes[5]);
  const note = (sets: number[], source: number) => {
    for (const set of sets) {
      const sources = by.get(set);
      if (sources) sources.push(source);
      else by.set(set, [source]);
    }
  };
  note(own, id);
  const related: number[] = [];
  for (const rel of relations(store, view, id, 'IFCRELDEFINESBYPROPERTIES', RelationshipType.DefinesByProperties)) {
    const sets = refs(propertyRecord(store, rel, view)?.attributes[5]);
    note(sets, rel);
    related.push(...sets);
  }
  return { own, related, type, by };
}

const typeClassByStore = new WeakMap<IfcDataStore, Map<string, boolean>>();
const MAX_CACHED_TYPE_CLASSES = 1024;

/** Store-scoped, bounded check for whether `expressId` is an `IfcTypeObject` across IFC schemas. */
export function isTypeObjectEntity(store: IfcDataStore, expressId: number): boolean {
  const stepType = getEntityRefFromStore(store, expressId)?.type;
  if (!stepType) return false;
  let cache = typeClassByStore.get(store);
  if (!cache) typeClassByStore.set(store, (cache = new Map()));
  let known = cache.get(stepType);
  if (known === undefined) {
    known = getInheritanceChain(normalizeIfcTypeName(stepType)).includes('IfcTypeObject');
    if (cache.size < MAX_CACHED_TYPE_CLASSES) cache.set(stepType, known);
  }
  return known;
}

function referenceCounter(): () => void {
  let references = 0;
  return () => {
    if (++references > MAX_PROPERTY_REFERENCES) throw new RangeError('Property definition references exceed the read limit');
  };
}

/** Only mutation views budget own and related references together. Source reads
 * scan the complete raw STEP list, excluding quoted numbers and typed payloads (#15341). */
export function typeOwnPropertySetIds(extractor: EntityExtractor, ref: EntityRef, count?: () => void): number[] {
  return extractor.referencesInList(ref, 5).filter(target => {
    count?.();
    return target > 0;
  });
}

/** Ordered unique `IfcRelDefinesByProperties` targets on `typeId` (source order, without materializing lazy maps). */
export function typeRelatedPropertyIds(store: IfcDataStore, typeId: number): number[] {
  const fromRel = store.relationships?.getRelated(typeId, RelationshipType.DefinesByProperties, 'inverse') ?? [];
  const lazyMap = typeof Object.getOwnPropertyDescriptor(store, 'onDemandPropertyMap')?.get === 'function';
  const fromMap = lazyMap && store.relationships ? [] : (store.onDemandPropertyMap?.get(typeId) ?? []);
  if (fromRel.length === 0) return fromMap.length <= 1 ? fromMap : [...new Set(fromMap)];
  const seen = new Set<number>();
  const ids: number[] = [];
  for (const id of fromRel) if (!seen.has(id)) { seen.add(id); ids.push(id); }
  for (const id of fromMap) if (!seen.has(id)) { seen.add(id); ids.push(id); }
  return ids;
}

/** Seed immutable STEP endpoints on edited attaching relations for `later-set-attachments.ts` when a view has no `attributeSource`. */
function attachSourceEndpoints(
  store: IfcDataStore, extractor: EntityExtractor, view: MetadataReadView,
  ownerId: number, setId: number, sources: number[],
): void {
  if (!store.source.length || 'sourceEndpoints' in sources) return;
  let endpoints: Map<number, { type: string; ownerId: number; owner: boolean; set: boolean }> | undefined;
  for (const rel of sources) {
    if (rel === ownerId || endpoints?.has(rel) || viewNewEntity(view, rel)) continue;
    if (!hasViewAttributeValue(view, rel, 4, 'RelatedObjects')
      && !hasViewAttributeValue(view, rel, 5, 'RelatingPropertyDefinition')
      && !view.getEntityTypeMutation?.(rel)) continue;
    const ref = getEntityRefFromStore(store, rel);
    if (!ref || ref.byteOffset < 0 || ref.byteLength <= 0 || ref.byteOffset + ref.byteLength > store.source.length) continue;
    const type = (ref.type || extractor.extractEntity(ref)?.type || '').toUpperCase();
    const owner = extractor.referencesInList(ref, 4).includes(ownerId);
    const set = readSourcePropertyDefinitionValue(store.source, ref)?.ids.includes(setId) === true;
    (endpoints ??= new Map()).set(rel, { type, ownerId, owner, set });
  }
  if (endpoints) Object.defineProperty(sources, 'sourceEndpoints', { value: endpoints });
}

/** Preserve source-only extraction; opt-in views read current raw records. With `asked`, ordinary sets
 * whose current name it refuses may be missing: every other set is read and ordered as without it. */
export function readPropertySets(store: IfcDataStore, id: number, view?: MetadataReadView, occurrenceId = id, asked?: (setName: string) => boolean): Sets {
  if (!view) {
    if (!store.source.length) return store.properties.getForEntity(id);
    if (isTypeObjectEntity(store, id)) {
      const own = extractSourceTypeProperties(store, id, true, asked);
      if (own.length > 0 || store.sourceKind !== 'tabular') return own;
      return store.properties.getForEntity(id);
    }
    if (!store.onDemandPropertyMap) return store.properties.getForEntity(id);
    const ids = store.onDemandPropertyMap.get(id);
    if (!ids || ids.length === 0) return store.sourceKind === 'tabular' ? store.properties.getForEntity(id) : [];
    return extractPsetsFromIds(store, new EntityExtractor(store.source), ids, undefined, true, asked);
  }
  const defs = definitions(store, occurrenceId, view);
  // Types carry predefined lining/panel sets through HasPropertySets or
  // IfcRelDefinesByProperties. Occurrences keep the source path's
  // IfcPropertySet-only scope for display reads, while the predefined-name
  // guard still sees occurrence-attached records so edits cannot export a
  // duplicate ordinary set beside them.
  const keepPredefinedRelated = defs.type || isReadingPredefinedSetNames();
  const related = new Set(keepPredefinedRelated ? defs.related : defs.related.filter(set => {
    const className = propertyRecord(store, set, view)?.type.toUpperCase();
    return !className || !PREDEFINED_PROPERTY_SET_CLASSES.has(className);
  }));
  if (id !== occurrenceId) {
    // An alias inherits the immutable source baseline, not sets assigned to
    // the original after the copy was made. Its own live relations come first.
    for (const source of store.onDemandPropertyMap?.get(id) ?? []) related.add(source);
    if (keepPredefinedRelated) {
      for (const source of store.relationships?.getRelated(id, RelationshipType.DefinesByProperties, 'inverse') ?? []) {
        const className = getEntityRefFromStore(store, source)?.type.toUpperCase();
        if (className && PREDEFINED_PROPERTY_SET_CLASSES.has(className)) related.add(source);
      }
    }
  }
  const extractor = new EntityExtractor(store.source);
  const ownIds = new Set(defs.own);
  const result = defs.type ? extractPsetsFromIds(store, extractor, [...ownIds], view, true, asked)
    : extractPsetsFromIds(store, extractor, [...related], view, true, asked);
  if (defs.type) appendSetsFromSecondSource(result, ownIds, new Set(result.map(setIdentityKey)), [...related],
    ids => extractPsetsFromIds(store, extractor, ids, view, true, asked));
  // For `later-sets.ts` of `@ifc-lite/mutations`: a set of a deleted name shows when it was attached later (#15377).
  for (const set of result) {
    if (!('expressId' in set) || typeof set.expressId !== 'number') continue;
    const sources = defs.by.get(set.expressId);
    if (sources && !('attachedBy' in set)) {
      attachSourceEndpoints(store, extractor, view, occurrenceId, set.expressId, sources);
      Object.defineProperty(set, 'attachedBy', { value: sources });
    }
  }
  if (store.sourceKind === 'tabular' || !store.source.length) {
    // A table-backed model has no source record to resolve. Preserve its
    // saved definitions alongside raw authored sets; a current raw definition
    // with that saved identity takes precedence.
    const current = new Set(result.map(setIdentityKey));
    return [...store.properties.getForEntity(id).filter(set => !current.has(setIdentityKey(set))), ...result];
  }
  return result;
}

function baseSets(sets: Sets): PropertySet[] {
  return sets.map(set => {
    const out = { ...set, globalId: set.globalId ?? '', properties: set.properties.map(prop => ({ ...prop, type: prop.type as PropertyValueType })) };
    if ('expressId' in set) Object.defineProperty(out, 'expressId', { value: set.expressId });
    if ('attachedBy' in set) Object.defineProperty(out, 'attachedBy', { value: set.attachedBy });
    return out;
  });
}

/** Current assignment, raw HasPropertySets, and ordinary property edits share one read. */
export function readTypeProperties(store: IfcDataStore, id: number, view: PropertyReadView): TypePropertyInfo | null {
  if (view.isDeleted(id)) return null;
  // Same row order as live type quantities. When those refuse the model, the
  // element's own type rows still answer here.
  const typeId = resolveCurrentTypeIdForProperties(store, id, view);
  if (typeId === null) return null;
  const type = propertyRecord(store, typeId, view);
  if (!type || !getInheritanceChain(type.type).includes('IfcTypeObject')) return null;
  const properties = view.getForEntity
    ? view.getForEntity(typeId, baseId => baseSets(readPropertySets(store, baseId, view, typeId)))
    : readPropertySets(store, typeId, view);
  if (properties.length === 0) return null;
  return { typeId, typeName: typeof type.attributes[2] === 'string' ? type.attributes[2] : type.type.toUpperCase(), properties };
}

/**
 * The names of the predefined property sets (`IfcDoorLiningProperties` and its
 * kin) `entityId` carries via `HasPropertySets` or `IfcRelDefinesByProperties`,
 * including one with no valued attribute, which {@link readPropertySets}
 * leaves out like an empty `IfcPropertySet`. For an edit guard that must see
 * the record, not its values.
 */
export function extractPredefinedPropertySetNames(
  store: IfcDataStore,
  entityId: number, view: MetadataReadView, occurrenceId = entityId,
): string[] {
  return extractPredefinedPropertySetRefs(store, entityId, view, occurrenceId).map(set => set.name);
}

/** As {@link extractPredefinedPropertySetNames}, with the GlobalId and the record number
 * of each set, which tell it from an ordinary set of the same name. */
export function extractPredefinedPropertySetRefs(
  store: IfcDataStore,
  entityId: number, view: MetadataReadView, occurrenceId = entityId,
): PredefinedPropertySetRef[] {
  return readPredefinedPropertySets(() => readPropertySets(store, entityId, view, occurrenceId));
}

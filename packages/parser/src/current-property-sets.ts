/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { isListingSetRecords, PropertyValueType, RelationshipType, type PropertySet } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import { EntityExtractor } from './entity-extractor.js';
import { SOURCE_ONLY_VIEW, type MetadataReadView } from './effective-metadata-record.js';
import { extractPsetsFromIds, type TypePropertyInfo } from './on-demand-extractors.js';
import type { ExtractedProperty } from './property-value-parser.js';
import type { CollectedQuantity } from './quantity-collect.js';
import { propertyDefinitionRefsOfValue } from './property-definition-refs.js';
import { namesMember } from './relation-members.js';
import { inversePropertyRelationships, propertyRecord, propertyReference, type PropertyReadView } from './current-property-record.js';
import { appendSetsFromSecondSource, setIdentityKey } from './property-set-merge.js';
import { getEntityRefFromStore } from './columnar-parser-root-attributes.js';
import { getInheritanceChain } from './ifc-schema.js';
import { PREDEFINED_PROPERTY_SET_CLASSES, isReadingPredefinedSetNames, readPredefinedPropertySetNames } from './predefined-property-set.js';
import { resolveCurrentTypeIdForProperties } from './current-type-relationships.js';

const MAX_PROPERTY_REFERENCES = 262_144;
type Sets = TypePropertyInfo['properties'];

function relations(store: IfcDataStore, view: PropertyReadView, subject: number, type: string, edge: RelationshipType): number[] {
  const candidates = new Set(inversePropertyRelationships(store, subject, edge));
  const created = view.getNewEntitiesReferencing?.(subject) ?? view.getNewEntities();
  const retypes = view.getTypeMutations?.();
  for (const row of created) if ((retypes?.get(row.expressId)?.newType ?? row.type).toUpperCase() === type) candidates.add(row.expressId);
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

function definitions(store: IfcDataStore, id: number, view: PropertyReadView): { own: number[]; related: number[]; type: boolean } {
  const record = propertyRecord(store, id, view);
  if (!record) return { own: [], related: [], type: false };
  const type = getInheritanceChain(record.type).includes('IfcTypeObject');
  let references = 0;
  const refs = (value: unknown) => propertyDefinitionRefsOfValue(value, member => {
    if (++references > MAX_PROPERTY_REFERENCES) throw new RangeError('Property definition references exceed the read limit');
    return propertyReference(member);
  });
  const own = type ? refs(record.attributes[5]) : [];
  const related: number[] = [];
  for (const rel of relations(store, view, id, 'IFCRELDEFINESBYPROPERTIES', RelationshipType.DefinesByProperties)) {
    related.push(...refs(propertyRecord(store, rel, view)?.attributes[5]));
  }
  return { own, related, type };
}

/**
 * What the readers give inside `listSetRecords` (#15076): every set record of
 * `id` of the class `type`, without values, under the name `view` gives it.
 * Those of the file, those related now and a type's own, also a set the
 * readers leave out because they have no value to show for it.
 */
export function setRecords(store: IfcDataStore, type: 'IFCPROPERTYSET' | 'IFCELEMENTQUANTITY', id: number, view?: MetadataReadView, occurrenceId = id) {
  const ofFile = type === 'IFCPROPERTYSET' ? store.onDemandPropertyMap : store.onDemandQuantityMap;
  const { own, related } = definitions(store, occurrenceId, view ?? SOURCE_ONLY_VIEW);
  return [...new Set([...own, ...ofFile?.get(id) ?? [], ...related])].flatMap(setId => {
    const record = propertyRecord(store, setId, view);
    if (record?.type.toUpperCase() !== type) return [];
    const [globalId, , name] = record.attributes;
    const set: { name: string; globalId?: string; properties: ExtractedProperty[]; quantities: CollectedQuantity[] } = {
      name: typeof name === 'string' ? name : '', globalId: typeof globalId === 'string' ? globalId : undefined, properties: [], quantities: [],
    };
    return [Object.defineProperty(set, 'expressId', { value: setId })];
  });
}

/** Preserve source-only extraction; opt-in views read current raw records. */
export function readPropertySets(store: IfcDataStore, id: number, view?: MetadataReadView, occurrenceId = id): Sets {
  if (isListingSetRecords() && store.source.length) return setRecords(store, 'IFCPROPERTYSET', id, view, occurrenceId);
  if (!view) {
    if (!store.onDemandPropertyMap || !store.source.length) return store.properties.getForEntity(id);
    return extractPsetsFromIds(store, new EntityExtractor(store.source), store.onDemandPropertyMap.get(id) ?? []);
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
  const result = defs.type ? extractPsetsFromIds(store, extractor, [...ownIds], view)
    : extractPsetsFromIds(store, extractor, [...related], view);
  if (defs.type) appendSetsFromSecondSource(result, ownIds, new Set(result.map(setIdentityKey)), [...related],
    ids => extractPsetsFromIds(store, extractor, ids, view));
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
  return readPredefinedPropertySetNames(() => readPropertySets(store, entityId, view, occurrenceId));
}

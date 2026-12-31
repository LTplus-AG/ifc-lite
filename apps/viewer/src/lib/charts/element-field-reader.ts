/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Reads one IFC field per element for the charts (#4833) — an attribute, a
 * property, or a relation-borne family (see `element-field-families`) —
 * over the model's parse plus its mutation overlay. Occurrence values win;
 * a property the occurrence lacks falls back to its defining type
 * (IfcRelDefinesByType); an explicit null or a deleted property stays missing
 * and suppresses that fallback. Everything is cached per element/type, so a
 * dataset pass over thousands of elements parses each pset once.
 */
import type { CellValue, ElementFieldBinding, NormalizedElementFieldValue } from '@ifc-lite/charts';
import { normalizeElementFieldValue } from '@ifc-lite/charts';
import type { IfcDataStore } from '@ifc-lite/parser';
import { getAttributeNamesForSchema, getRawNamedAttributes, normalizeIfcTypeName, resolveEffectiveEntityRecord } from '@ifc-lite/parser';
import { PropertyValueType, RelationshipType, recordSchemaOf, roundedPropertyValue, type Property, type PropertySet } from '@ifc-lite/data';
import { namedEditsAfterClassChange, type MutablePropertyView } from '@ifc-lite/mutations';
import { findPropertyInSets, legacyQuantitySetName } from '@ifc-lite/query';
import { MAX_NAMED_SET_READ_NAMES } from '@ifc-lite/lists';
import { isTypeObjectClass } from '@ifc-lite/rules';
import { createListDataProvider } from '@/lib/lists/adapter';
import { createNamedSourceSetReader } from '../named-source-sets.js';
import { createElementAttributeSchema } from './element-field-schema';
import { createElementFamilyReader } from './element-field-families';
import {
  catalogFromObservations, emptyObservation, emptyObservations, observeAttribute, observeProperty, propertyObservationKey,
  type ElementFieldCatalog, type ElementFieldObservations,
} from './element-field-discovery';

export type { ElementFieldCatalog, ElementFieldOption } from './element-field-discovery';

/** Attributes the columnar entity table resolves itself — always text, so always scalar. */
const TABLE_ATTRIBUTES = ['GlobalId', 'Name', 'Description', 'ObjectType', 'Tag', 'PredefinedType'] as const;

function tableAttributeValue(store: IfcDataStore, expressId: number, name: string): unknown {
  switch (name) {
    case 'GlobalId': return store.entities.getGlobalId(expressId);
    case 'Name': return store.entities.getName(expressId);
    case 'Description': return store.entities.getDescription(expressId);
    case 'ObjectType': return store.entities.getObjectType(expressId);
    case 'Tag': return store.entities.getTag?.(expressId);
    case 'PredefinedType': return store.entities.getPredefinedType?.(expressId);
    default: return undefined;
  }
}

/** A read with the provenance the dataset needs to convert it: the property's explicit unit and declared measure. */
export type ResolvedElementFieldValue = NormalizedElementFieldValue & { unit?: string; unitSiScale?: number; unitSiOffset?: number; dataType?: string };

export interface ElementFieldReader {
  read(expressId: number, binding: ElementFieldBinding): CellValue;
  readResolved(expressId: number, binding: ElementFieldBinding): ResolvedElementFieldValue;
  /** Call for the fields of one dataset row in order, marking its final field. */
  readRowField(expressId: number, binding: ElementFieldBinding, last: boolean): ResolvedElementFieldValue;
  /** Resolve and convert a live chart row in one synchronous read. */
  readRow<T>(expressId: number, bindings: readonly ElementFieldBinding[],
    convert: (value: ResolvedElementFieldValue, binding: ElementFieldBinding) => T): T[];
  /** The value shapes these elements expose, mergeable across chunks and models. */
  observe(expressIds: readonly number[]): ElementFieldObservations;
  /** `catalogFromObservations(observe(ids))` — one model's catalog. */
  discover(expressIds: readonly number[]): ElementFieldCatalog;
}

const UNSUPPORTED: ResolvedElementFieldValue = { value: null, status: 'unsupported' };

function limitNamedReads<T>(read: (id: number, name: string) => T[] | undefined, names: Set<string>) {
  if (names.size > MAX_NAMED_SET_READ_NAMES) return undefined;
  return (id: number, name: string): T[] | undefined => {
    if (names.size <= MAX_NAMED_SET_READ_NAMES) names.add(name);
    return names.size <= MAX_NAMED_SET_READ_NAMES ? read(id, name) : undefined;
  };
}

/** Cached model-local reader. Recreate it when the store or mutation revision changes. */
export function createElementFieldReader(
  store: IfcDataStore,
  mutationView?: MutablePropertyView,
  fields: readonly ElementFieldBinding[] = [],
): ElementFieldReader {
  const provider = createListDataProvider(store, '', undefined, mutationView);
  // Live quantities supply values; unchanged explicit units come from the
  // native source provider, before numeric overlays discard that metadata (#7210).
  const sourceProvider = mutationView ? createListDataProvider(store) : provider;
  const schema = createElementAttributeSchema(store);
  const named = createNamedSourceSetReader(store, mutationView);
  const propertyNames = new Set<string>();
  const quantityNames = new Set<string>();
  for (const field of fields) {
    if (field.kind === 'property') propertyNames.add(field.psetName);
    if (field.kind === 'quantity') quantityNames.add(field.qsetName);
  }
  const readProperties = named && limitNamedReads(
    (id, name) => isTypeObjectClass(typeFor(id)) || (mutationView && name.startsWith('/')) ? undefined : named.propertySets?.(id, name),
    propertyNames,
  );
  const quantityQueries = new Map<string, string | ((setName: string) => boolean)>();
  const readQuantities = !mutationView && named ? limitNamedReads((id, name) => {
    if (isTypeObjectClass(typeFor(id))) return undefined;
    let query = quantityQueries.get(name);
    if (query === undefined) {
      const legacy = legacyQuantitySetName(name);
      query = legacy === undefined ? name : (candidate: string) => candidate === name || candidate === legacy;
      quantityQueries.set(name, query);
    }
    return named.quantitySets?.(id, query);
  }, quantityNames) : undefined;
  const families = createElementFamilyReader(provider, (id) => definingTypeId(id), sourceProvider, mutationView, readQuantities);
  const attributes = new Map<number, Map<string, unknown>>();
  const occurrenceSets = new Map<number, PropertySet[]>();
  const typeSets = new Map<number, PropertySet[]>();
  const typeIds = new Map<number, number>();
  const recordSchema = recordSchemaOf(store), registeredVersion = recordSchema === 'IFC5' ? undefined : recordSchema;

  const isScalar = (typeName: string, attributeName: string): boolean =>
    (TABLE_ATTRIBUTES as readonly string[]).includes(attributeName) || schema.isScalarAttribute(typeName, attributeName);

  const typeFor = (id: number): string => {
    const edited = mutationView?.getEntityTypeMutation(id)?.newType ?? mutationView?.getNewEntity(id)?.type;
    return edited ? normalizeIfcTypeName(edited) : store.entities.getTypeName(id);
  };

  const definingTypeId = (id: number): number => {
    const cached = typeIds.get(id);
    if (cached !== undefined) return cached;
    const typeId = store.relationships?.getRelated(id, RelationshipType.DefinesByType, 'inverse')[0] ?? -1;
    typeIds.set(id, typeId);
    return typeId;
  };

  const attrsFor = (id: number): Map<string, unknown> => {
    let cached = attributes.get(id);
    if (cached) return cached;
    cached = new Map<string, unknown>();
    const created = mutationView?.getNewEntity(id);
    if (created) {
      const record = resolveEffectiveEntityRecord(created, {
        retype: mutationView?.getEntityTypeMutation(id)?.newType,
        predefinedType: mutationView?.getEntityTypeMutation(id)?.predefinedType,
        named: (mutationView?.getAttributeMutationsForEntity(id) ?? []).map(({ name, value }) => [name, value] as const),
        positional: mutationView?.getPositionalMutationsForEntity(id) ?? [],
      }, recordSchema);
      for (let index = 0; index < record.names.length; index++) cached.set(record.names[index], record.attributes[index]);
    } else {
      const entity = store.getEntity(id);
      if (entity) for (const { name, raw } of getRawNamedAttributes(entity, registeredVersion)) cached.set(name, raw);
      for (const name of TABLE_ATTRIBUTES) {
        const value = tableAttributeValue(store, id, name);
        if (value !== undefined && value !== '') cached.set(name, value);
      }
      if (mutationView) {
        const named = namedEditsAfterClassChange(mutationView.getAttributeMutationsForEntity(id), mutationView.getEntityTypeMutation?.(id), recordSchema);
        for (const { name, value } of named) cached.set(name, value);
      }
      const names = getAttributeNamesForSchema(typeFor(id), recordSchema);
      for (const [index, value] of mutationView?.getPositionalMutationsForEntity(id) ?? []) {
        const name = names[index];
        if (name) cached.set(name, value);
      }
    }
    attributes.set(id, cached);
    return cached;
  };

  const attributeFor = (id: number, name: string): unknown => {
    const cached = attributes.get(id);
    if (cached) return cached.get(name);
    // A populated column wins over the raw STEP slot in attrsFor. Only
    // creation or attribute edits on this entity can change that precedence.
    const tableValue = tableAttributeValue(store, id, name);
    if (tableValue !== undefined && tableValue !== '' && typeof store.getEntity === 'function'
      && !mutationView?.getNewEntity(id)
      && !mutationView?.getEntityTypeMutation?.(id)?.predefinedType
      && !mutationView?.getAttributeMutationsForEntity(id).length
      && !mutationView?.getPositionalMutationsForEntity(id)?.size) return tableValue;
    return attrsFor(id).get(name);
  };

  const setsFor = (id: number): PropertySet[] => {
    let cached = occurrenceSets.get(id);
    if (!cached) {
      cached = mutationView?.getForEntity(id) ?? provider.getPropertySets(id);
      occurrenceSets.set(id, cached);
    }
    return cached;
  };

  const typeSetsFor = (id: number): PropertySet[] => {
    const typeId = definingTypeId(id);
    if (typeId < 0) return [];
    let cached = typeSets.get(typeId);
    if (!cached) {
      // The overlay's extractor reads occurrence-related sets; a type's own
      // HasPropertySets need the provider's type extractor. An edit on the
      // type object still wins by set name (review find).
      const base = provider.getTypePropertySets?.(id) ?? [];
      const overlay = mutationView?.hasChanges(typeId) ? mutationView.getForEntity(typeId) : [];
      const overlayNames = new Set(overlay.map((set) => set.name));
      const visibleBase = mutationView
        ? base.filter((set) => !mutationView.isPropertySetDeleted(typeId, set.name))
        : base;
      cached = overlay.length > 0
        ? [...overlay, ...visibleBase.filter((set) => !overlayNames.has(set.name))]
        : visibleBase;
      typeSets.set(typeId, cached);
    }
    return cached;
  };

  const propertyFor = (id: number, psetName: string, propertyName: string, readNamed = readProperties): Property | undefined => {
    const mutation = mutationView?.getPropertyMutation(id, psetName, propertyName);
    if (mutation?.operation === 'DELETE') {
      return { name: propertyName, type: PropertyValueType.String, value: null };
    }
    const occurrence = findPropertyInSets(occurrenceSets.get(id) ?? readNamed?.(id, psetName) ?? setsFor(id), psetName, propertyName);
    // A present null/empty occurrence is authoritative and suppresses type fallback.
    if (occurrence) return occurrence;
    const typeId = definingTypeId(id);
    const typeMutation = typeId < 0 ? undefined : mutationView?.getPropertyMutation(typeId, psetName, propertyName);
    if (typeMutation?.operation === 'DELETE') return { name: propertyName, type: PropertyValueType.String, value: null };
    return findPropertyInSets(typeSetsFor(id), psetName, propertyName);
  };

  const readResolved = (id: number, binding: ElementFieldBinding, readNamed = readProperties): ResolvedElementFieldValue => {
    if (binding.kind === 'attribute') {
      const typeName = typeFor(id);
      const raw = attributeFor(id, binding.attributeName);
      // A reference or collection attribute is never a value, whatever its slot holds (#4833).
      if (raw !== undefined && !isScalar(typeName, binding.attributeName)) return UNSUPPORTED;
      const dataType = binding.dataType ?? schema.attributeType(typeName, binding.attributeName);
      return { ...normalizeElementFieldValue(raw, binding.valueKind), ...(dataType ? { dataType } : {}) };
    }
    if (binding.kind !== 'property') return families.read(id, binding);
    const property = propertyFor(id, binding.psetName, binding.propertyName, readNamed);
    const provenance = {
      ...(property?.unit ? { unit: property.unit } : {}),
      ...(property?.unitSiScale !== undefined ? { unitSiScale: property.unitSiScale } : {}),
      ...(property?.unitSiOffset !== undefined ? { unitSiOffset: property.unitSiOffset } : {}),
      ...(property?.dataType ? { dataType: property.dataType } : {}),
    };
    if (property?.values) {
      // Enumerated / list / bounded / table: a shape, not a scalar. Its joined
      // display string is a category (unit-qualified like any other category);
      // it is never a number or a boolean.
      if (binding.valueKind !== 'category') return UNSUPPORTED;
      return { ...normalizeElementFieldValue(typeof property.value === 'string' ? property.value : null, 'category'), ...provenance };
    }
    const value = property && binding.valueKind === 'number' ? roundedPropertyValue(property) : property?.value;
    return { ...normalizeElementFieldValue(value, binding.valueKind), ...provenance };
  };

  const observe = (expressIds: readonly number[]): ElementFieldObservations => {
    const observations = emptyObservations();
    const seenTypes = new Set<string>();
    const ingest = (sets: readonly PropertySet[], suppressed?: (psetName: string, propertyName: string, key: string) => boolean): void => {
      for (const set of sets) for (const property of set.properties) {
        if (!set.name || !property.name) continue;
        const key = propertyObservationKey(set.name, property.name);
        if (suppressed?.(set.name, property.name, key)) continue;
        let entry = observations.properties.get(key);
        if (!entry) {
          entry = { psetName: set.name, propertyName: property.name, kind: emptyObservation() };
          observations.properties.set(key, entry);
        }
        observeProperty(entry.kind, property);
      }
    };
    for (const id of expressIds) {
      const typeName = typeFor(id);
      if (!seenTypes.has(typeName)) {
        seenTypes.add(typeName);
        for (const name of schema.attributeNames(typeName)) {
          if (isScalar(typeName, name) && !observations.attributes.has(name)) observations.attributes.set(name, emptyObservation());
        }
      }
      for (const [name, raw] of attrsFor(id)) {
        if (!isScalar(typeName, name)) continue;
        let kind = observations.attributes.get(name);
        if (!kind) { kind = emptyObservation(); observations.attributes.set(name, kind); }
        observeAttribute(kind, raw, schema.attributeType(typeName, name));
      }
      const occurrence = setsFor(id);
      ingest(occurrence);
      // A type property the occurrence overrides never reaches `read`, so its
      // shape must not shape the field either (a label on the type under a
      // number on every occurrence is a number) — review find.
      const overridden = new Set<string>();
      for (const set of occurrence) for (const property of set.properties) if (set.name && property.name) overridden.add(propertyObservationKey(set.name, property.name));
      // A property deleted on the occurrence suppresses type fallback in
      // `propertyFor`, so it must suppress the type's shape here too (#4833 review).
      ingest(typeSetsFor(id), (psetName, propertyName, key) =>
        overridden.has(key) || mutationView?.getPropertyMutation(id, psetName, propertyName)?.operation === 'DELETE');
      families.observe(id, observations);
    }
    return observations;
  };

  return {
    read: (id, binding) => readResolved(id, binding).value,
    readResolved,
    readRowField: (id, binding, last) => {
      named?.forElement(id);
      try {
        return readResolved(id, binding);
      } finally {
        if (last) named?.forElement();
      }
    },
    readRow: (id, bindings, convert) => {
      // Share occurrence sets inside this synchronous call. The live view can
      // change its backing records before the next row or standalone read.
      const sets = new Map<string, ReturnType<NonNullable<typeof readProperties>>>();
      const readOnce = (expressId: number, name: string) => {
        if (!sets.has(name)) sets.set(name, readProperties?.(expressId, name));
        return sets.get(name);
      };
      return bindings.map(binding => convert(readResolved(id, binding, readOnce), binding));
    },
    observe,
    discover: (expressIds) => catalogFromObservations(observe(expressIds)),
  };
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  getAttributeNamesAcrossSchemas,
  getSchemaRegistryForVersion,
  resolveEntityNameAlias,
  type IfcDataStore,
  type SchemaRegistry,
  type SchemaVersionWithRegistry,
} from '@ifc-lite/parser';

/** One answer per schema and class: undoing or publishing an element asks for each of its records (#14700), and
 * finding a class goes through the whole schema. */
function perClass<T>(find: (store: IfcDataStore, type: string) => T): (store: IfcDataStore, type: string) => T {
  const found = new Map<string, T>();
  return (store, type) => {
    const key = `${store.schemaVersion}:${type}`;
    let answer = found.get(key);
    if (answer === undefined) found.set(key, answer = find(store, type));
    return answer;
  };
}

/** Resolve positional attributes against the model's actual IFC schema. */
export const attributeNamesForStore = perClass((store, type): readonly string[] => {
  if (store.schemaVersion === 'IFC5') return getAttributeNamesAcrossSchemas(type);
  const registry = getSchemaRegistryForVersion(store.schemaVersion as SchemaVersionWithRegistry);
  const upper = type.toUpperCase();
  const entity = Object.values(registry.entities).find(candidate => candidate.name.toUpperCase() === upper);
  return entity?.allAttributes?.map(attribute => attribute.name) ?? getAttributeNamesAcrossSchemas(type);
});

const REGISTRY_VERSIONS: readonly SchemaVersionWithRegistry[] = ['IFC4X3', 'IFC4', 'IFC2X3'];

function referenceType(registry: SchemaRegistry, type: string, seen = new Set<string>()): boolean {
  if (registry.entities[type]) return true;
  if (seen.has(type)) return false;
  seen.add(type);
  const members = registry.selects[type];
  return Boolean(members?.length) && members.some(member => referenceType(registry, member, new Set(seen)));
}

const AGGREGATE_ELEMENT = /^(?:SET|LIST|ARRAY|BAG)\b.*\bOF\s+(?:UNIQUE\s+)?(\w+)$/i;

function entityOnlyType(registry: SchemaRegistry, type: string, seen = new Set<string>()): boolean {
  if (registry.entities[type]) return true;
  if (seen.has(type)) return false;
  seen.add(type);
  const members = registry.selects[type];
  if (members?.length) return members.every(member => entityOnlyType(registry, member, new Set(seen)));
  const underlying = registry.types[type]?.trim();
  if (!underlying) return false;
  const agg = AGGREGATE_ELEMENT.exec(underlying);
  return entityOnlyType(registry, agg ? agg[1] : underlying, new Set(seen));
}

function referenceSlots(
  registry: SchemaRegistry,
  type: string,
  names: readonly string[],
  check: (registry: SchemaRegistry, declaredType: string) => boolean = referenceType,
): boolean[] | null {
  // Same alias resolution as `getAttributeNamesAcrossSchemas`, so a folded
  // leaf (IfcSolidStratum → IfcGeotechnicalStratum) keeps its reference slots.
  const candidates = new Set([type.toUpperCase(), resolveEntityNameAlias(type).toUpperCase()]);
  const entity = Object.values(registry.entities).find(candidate => candidates.has(candidate.name.toUpperCase()));
  if (!entity) return null;
  const byName = new Map(entity.allAttributes?.map(attribute => [attribute.name, attribute.type]) ?? []);
  return names.map(name => {
    const declaredType = byName.get(name);
    return declaredType ? check(registry, declaredType) : false;
  });
}

/** Slots whose EXPRESS declaration admits an entity-reference branch. A class the
 * store's own schema does not declare (an IFC5 store, or a cross-schema alias such
 * as IFC4X3 `IfcSolidStratum` in an IFC4 file) takes its attribute names from every
 * bundled schema, so its reference metadata must come from the same schemas —
 * never an all-false row that would serialize `#123` as plain data. */
export const referenceAttributeSlotsForStore = perClass((store, type): readonly boolean[] => {
  const names = attributeNamesForStore(store, type);
  const own = store.schemaVersion === 'IFC5'
    ? null
    : referenceSlots(getSchemaRegistryForVersion(store.schemaVersion as SchemaVersionWithRegistry), type, names);
  if (own) return own;
  const perRegistry = REGISTRY_VERSIONS
    .map(version => referenceSlots(getSchemaRegistryForVersion(version), type, names))
    .filter((slots): slots is boolean[] => slots !== null);
  return names.map((_, index) => perRegistry.some(slots => slots[index]));
});

/** Slots whose EXPRESS type can only hold entity references (never scalar measures). */
export const entityOnlyReferenceSlotsForStore = perClass((store, type): readonly boolean[] => {
  const names = attributeNamesForStore(store, type);
  const own = store.schemaVersion === 'IFC5'
    ? null
    : referenceSlots(getSchemaRegistryForVersion(store.schemaVersion as SchemaVersionWithRegistry), type, names, entityOnlyType);
  if (own) return own;
  const perRegistry = REGISTRY_VERSIONS
    .map(version => referenceSlots(getSchemaRegistryForVersion(version), type, names, entityOnlyType))
    .filter((slots): slots is boolean[] => slots !== null);
  return names.map((_, index) => perRegistry.length > 0 && perRegistry.every(slots => slots[index]));
});

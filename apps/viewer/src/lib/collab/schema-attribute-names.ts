/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolveSchemaEntityAttributeNames, stepString } from '@ifc-lite/data';
import { serializeStepValue } from '@ifc-lite/export';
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
  if (store.schemaVersion === 'IFC5') return resolveSchemaEntityAttributeNames(type, 'IFC5') ?? [];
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

function referenceSlots(registry: SchemaRegistry, type: string, names: readonly string[]): boolean[] | null {
  // Same alias resolution as `getAttributeNamesAcrossSchemas`, so a folded
  // leaf (IfcSolidStratum → IfcGeotechnicalStratum) keeps its reference slots.
  const candidates = new Set([type.toUpperCase(), resolveEntityNameAlias(type).toUpperCase()]);
  const entity = Object.values(registry.entities).find(candidate => candidates.has(candidate.name.toUpperCase()));
  if (!entity) return null;
  const byName = new Map(entity.allAttributes?.map(attribute => [attribute.name, attribute.type]) ?? []);
  return names.map(name => {
    const declaredType = byName.get(name);
    return declaredType ? referenceType(registry, declaredType) : false;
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

/** Slots that hold one number, by the EXPRESS declaration in any bundled schema. */
export const numberAttributeSlotsForStore = perClass((store, type): readonly boolean[] => {
  const names = attributeNamesForStore(store, type), upper = resolveEntityNameAlias(type).toUpperCase();
  const isNumber = ({ types }: SchemaRegistry, declared: string | undefined): boolean => {
    for (let at = declared, steps = 0; at !== undefined && steps < 8; at = types[at], steps++) {
      if (/^(REAL|INTEGER|NUMBER)$/i.test(at)) return true;
    }
    return false;
  };
  const found = REGISTRY_VERSIONS.map(version => {
    const registry = getSchemaRegistryForVersion(version);
    const entity = Object.values(registry.entities).find(candidate => candidate.name.toUpperCase() === upper);
    return names.map(name => {
      const attribute = entity?.allAttributes?.find(candidate => candidate.name === name);
      return !!attribute && !attribute.isArray && !attribute.isList && !attribute.isSet && isNumber(registry, attribute.type);
    });
  });
  return names.map((_, index) => found.some(slots => slots[index]));
});

/** The declaration supplying a slot's shape must come from the file's own
 * schema first, even if a newer schema also has this class. */
const declaredSlots = perClass((store, type) => {
  const names = attributeNamesForStore(store, type), upper = resolveEntityNameAlias(type).toUpperCase();
  const own = store.schemaVersion === 'IFC2X3' || store.schemaVersion === 'IFC4' || store.schemaVersion === 'IFC4X3'
    ? store.schemaVersion : null;
  const versions = own ? [own, ...REGISTRY_VERSIONS.filter(v => v !== own)] : REGISTRY_VERSIONS;
  for (const version of versions) {
    const registry = getSchemaRegistryForVersion(version);
    const entity = Object.values(registry.entities).find(candidate => candidate.name.toUpperCase() === upper);
    if (!entity) continue;
    return names.map(name => {
      const attribute = entity.allAttributes?.find(candidate => candidate.name === name);
      return attribute && { attribute, registry };
    });
  }
  return [];
});

/** A string in a list slot must go through the named writer, even if it looks numeric. */
export const listAttributeSlotsForStore = perClass((store, type) =>
  declaredSlots(store, type).map(slot => {
    if (!slot) return;
    const { attribute, registry } = slot;
    if (attribute.isArray || attribute.isList || attribute.isSet || /^(LIST|ARRAY|SET)\b/.test(registry.types[attribute.type] ?? '')) {
      return attribute;
    }
  }));

/** Slots that hold one STRING (IfcLabel, IfcText, IfcIdentifier, …), by the EXPRESS declaration. */
export const stringAttributeSlotsForStore = perClass((store, type): readonly boolean[] => {
  const isString = ({ types }: SchemaRegistry, declared: string | undefined): boolean => {
    for (let at = declared, steps = 0; at !== undefined && steps < 8; at = types[at], steps++) {
      if (/^STRING\b/i.test(at)) return true;
    }
    return false;
  };
  return declaredSlots(store, type).map(slot => {
    if (!slot) return false;
    const { attribute, registry } = slot;
    return !attribute.isArray && !attribute.isList && !attribute.isSet && isString(registry, attribute.type);
  });
});

/** Wrap a plain STEP-token-like string for a declared STRING slot so positional export quotes it (#14568). */
export function roomSlotAttributeValue(
  store: IfcDataStore,
  type: string,
  index: number,
  value: unknown,
  canonicalKey = true,
): unknown {
  // Older viewers sent a cleared attribute as an unprefixed plain key with bare '$'.
  if (!canonicalKey && value === '$') return null;
  if (typeof value !== 'string' || !stringAttributeSlotsForStore(store, type)[index]) return value;
  return serializeStepValue(value).startsWith("'") ? value : stepString(value);
}

export const ifcClassUri = (code: string): string => `https://identifier.buildingsmart.org/uri/buildingsmart/ifc/5/class/${code}`;

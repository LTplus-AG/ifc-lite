/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { stepString } from '@ifc-lite/data';
import { serializeStepValue } from '@ifc-lite/export';
import {
  getAttributeNamesAcrossSchemas,
  getSchemaRegistryForVersion,
  resolveEntityNameAlias,
  type IfcDataStore,
  type SchemaRegistry,
  type SchemaVersionWithRegistry,
} from '@ifc-lite/parser';

/** Resolve positional attributes against the model's actual IFC schema. */
export function attributeNamesForStore(store: IfcDataStore, type: string): string[] {
  if (store.schemaVersion === 'IFC5') return getAttributeNamesAcrossSchemas(type);
  const registry = getSchemaRegistryForVersion(store.schemaVersion as SchemaVersionWithRegistry);
  const upper = type.toUpperCase();
  const entity = Object.values(registry.entities).find(candidate => candidate.name.toUpperCase() === upper);
  return entity?.allAttributes?.map(attribute => attribute.name) ?? getAttributeNamesAcrossSchemas(type);
}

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
export function referenceAttributeSlotsForStore(store: IfcDataStore, type: string): boolean[] {
  const names = attributeNamesForStore(store, type);
  const own = store.schemaVersion === 'IFC5'
    ? null
    : referenceSlots(getSchemaRegistryForVersion(store.schemaVersion as SchemaVersionWithRegistry), type, names);
  if (own) return own;
  const perRegistry = REGISTRY_VERSIONS
    .map(version => referenceSlots(getSchemaRegistryForVersion(version), type, names))
    .filter((slots): slots is boolean[] => slots !== null);
  return names.map((_, index) => perRegistry.some(slots => slots[index]));
}

function declaresText(registry: SchemaRegistry, type: string, name: string): boolean {
  const candidates = new Set([type.toUpperCase(), resolveEntityNameAlias(type).toUpperCase()]);
  const entity = Object.values(registry.entities).find(candidate => candidates.has(candidate.name.toUpperCase()));
  let declared = entity?.allAttributes?.find(attribute => attribute.name === name)?.type;
  for (let hops = 0; hops < 8 && declared && registry.types[declared]; hops += 1) declared = registry.types[declared];
  return Boolean(declared?.toUpperCase().startsWith('STRING'));
}

/** Text from a room for a positional slot. On an attribute the schema declares as text, a
 * value the STEP writer would take for a token (`#12`, `.A.`, `*`, `$`) is marked as text
 * (#14669): a room filled from an IFCX file, or a renamed element, holds it as a plain string. */
export function roomTextForSlot(store: IfcDataStore, type: string, name: string, value: unknown): unknown {
  if (typeof value !== 'string' || serializeStepValue(value).startsWith("'")) return value;
  const versions = store.schemaVersion === 'IFC5' ? REGISTRY_VERSIONS : [store.schemaVersion as SchemaVersionWithRegistry];
  return versions.some(version => declaresText(getSchemaRegistryForVersion(version), type, name)) ? stepString(value) : value;
}

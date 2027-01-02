/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lay out an entity's STEP attributes from the bundled schema registry of the
 * target schema, by EXPRESS attribute name. The type-object and material
 * builders use it because their layouts differ between IFC2X3, IFC4 and
 * IFC4X3 (`IfcMaterial.Category`, `IfcMaterialLayer.Priority`,
 * `IfcMaterialLayerSetUsage.ReferenceExtent`, `IfcDoorType` only from IFC4 on,
 * ...). Reading the layout from the registry keeps every schema right at once,
 * instead of hand-maintaining one attribute order per schema per class.
 *
 * Values: a string on an ENUMERATION attribute is validated against that
 * enumeration and written as `.VALUE.`; a number on a REAL-based attribute is
 * written as a STEP REAL; a boolean on a BOOLEAN/LOGICAL attribute becomes
 * `.T.`/`.F.`; `undefined`/`null` become `$`, which is refused for a mandatory
 * attribute unless it is an enumeration, which defaults to `NOTDEFINED` when
 * the enumeration has that value.
 */

import { IFC_ENTITY_NAMES, type IfcAttributeValue } from '@ifc-lite/data';
import { stepText } from './_emit-helpers.js';
import { getSchemaRegistryForVersion, getCanonicalEntityName, type SchemaRegistry, type SchemaEntityNameSnapshot } from '@ifc-lite/parser';
import type { SpatialAnchorSchema } from './anchor.js';

type Schema = Exclude<SpatialAnchorSchema, 'IFC5'>;

const AUTHORING_SCHEMAS: readonly string[] = ['IFC2X3', 'IFC4', 'IFC4X3'];

/**
 * The registry for an authoring schema (default IFC4). Refuses IFC5 / IFCX and
 * anything else that is not IFC2X3, IFC4 or IFC4X3: the in-store builders write
 * STEP entities, which those models do not have.
 */
export function schemaRegistry(schema: SpatialAnchorSchema | undefined, op: string): SchemaRegistry {
  const version: string = schema ?? 'IFC4';
  if (!AUTHORING_SCHEMAS.includes(version)) {
    throw new Error(`${op}: authoring ${version} models is not supported; use IFC2X3, IFC4 or IFC4X3`);
  }
  return getSchemaRegistryForVersion(version as Schema);
}

/** The schema's canonical spelling of `type`, or null when the class does not exist in it. */
export function canonicalEntity(registry: SchemaRegistry, type: string, snapshot?: SchemaEntityNameSnapshot): string | null {
  return getCanonicalEntityName(registry, type, snapshot) ?? null;
}

/**
 * Whether `type` is an `expected` in the schema: the class itself or one of its
 * subtypes, or (transitively) a member of the `expected` SELECT.
 */
export function conformsTo(registry: SchemaRegistry, type: string, expected: string, snapshot?: SchemaEntityNameSnapshot): boolean {
  const name = canonicalEntity(registry, type, snapshot);
  if (!name) return false;
  const definition = registry.entities[name];
  if (!definition) return false;
  const chain = definition.inheritanceChain ?? [name];
  const matches = (target: string, depth: number): boolean =>
    chain.includes(target) || (depth < 8 && (registry.selects[target] ?? []).some((member) => matches(member, depth + 1)));
  return matches(expected, 0);
}

/** Follow defined types down to the underlying primitive (`IfcLengthMeasure` -> `REAL`). */
export function expressPrimitive(registry: SchemaRegistry, type: string): string {
  let current = type;
  for (let hops = 0; hops < 8 && registry.types[current]; hops++) current = registry.types[current];
  return current.toUpperCase();
}

// A builder takes decoded text, including a literal '$'. Raw STEP edits use
// a different convention, where a bare '$' deliberately clears the slot.
function encodeText(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(item => typeof item === 'string' ? stepText(item) : item);
  return typeof value === 'string' ? stepText(value) : value;
}

/** Protect text before walking or rewriting references in a decoded copy.
 * The EXPRESS declaration decides the kind, including subtype-specific
 * fields such as IfcDoor.UserDefinedOperationType (#14669). */
export function copiedAttributes(type: string, values: readonly unknown[], schema?: string): IfcAttributeValue[] {
  const registry = getSchemaRegistryForVersion(schema === 'IFC2X3' || schema === 'IFC4X3' ? schema : 'IFC4');
  const canonical = IFC_ENTITY_NAMES[type.toUpperCase()] ?? canonicalEntity(registry, type);
  const attrs = canonical ? registry.entities[canonical]?.allAttributes : undefined;
  return values.map((value, index) => {
    const attr = attrs?.[index];
    return attr && /^STRING\b/.test(expressPrimitive(registry, attr.type)) ? encodeText(value) : value;
  }) as IfcAttributeValue[];
}

export function schemaAttributes(
  registry: SchemaRegistry,
  type: string,
  values: Readonly<Record<string, unknown>>,
  op: string,
): unknown[] {
  const entity = registry.entities[type];
  if (!entity) throw new Error(`${op}: ${type} does not exist in ${registry.name}`);
  const known = new Set((entity.allAttributes ?? []).map((a) => a.name));
  for (const name of Object.keys(values)) {
    if (values[name] !== undefined && !known.has(name)) {
      throw new Error(`${op}: ${type} has no attribute ${name} in ${registry.name}`);
    }
  }
  return (entity.allAttributes ?? []).map((attribute) => {
    const value = values[attribute.name];
    const enumValues = registry.enums[attribute.type];
    if (enumValues) {
      const token = value ?? (attribute.optional || !enumValues.includes('NOTDEFINED') ? null : 'NOTDEFINED');
      if (token === null) {
        if (!attribute.optional) throw new Error(`${op}: ${type}.${attribute.name} is mandatory`);
        return null;
      }
      if (typeof token !== 'string' || !enumValues.includes(token)) {
        throw new Error(`${op}: ${type}.${attribute.name} must be one of ${enumValues.join(', ')}; got ${String(token)}`);
      }
      return `.${token}.`;
    }
    if (value === undefined || value === null) {
      if (!attribute.optional) throw new Error(`${op}: ${type}.${attribute.name} is mandatory`);
      return null;
    }
    const primitive = expressPrimitive(registry, attribute.type);
    if (typeof value === 'boolean') {
      if (primitive !== 'BOOLEAN' && primitive !== 'LOGICAL') throw new Error(`${op}: ${type}.${attribute.name} is not a boolean`);
      return value ? '.T.' : '.F.';
    }
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw new Error(`${op}: ${type}.${attribute.name} must be finite`);
      return primitive === 'REAL' || primitive === 'NUMBER' ? { real: value } : value;
    }
    return /^STRING\b/.test(primitive) ? encodeText(value) : value;
  });
}

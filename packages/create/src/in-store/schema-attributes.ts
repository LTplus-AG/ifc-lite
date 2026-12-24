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
 * `.T.`/`.F.`; a text on a STRING-based attribute stays text when it looks like a
 * STEP token (#14669); `undefined`/`null` become `$`, which is refused for a mandatory
 * attribute unless it is an enumeration, which defaults to `NOTDEFINED` when
 * the enumeration has that value.
 */

import { getSchemaRegistryForVersion, getCanonicalEntityName, type SchemaRegistry, type SchemaEntityNameSnapshot } from '@ifc-lite/parser';
import type { IfcAttributeValue, MutablePropertyView } from '@ifc-lite/mutations';
import type { SpatialAnchorSchema } from './anchor.js';
import { stepText } from './_emit-helpers.js';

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
    return typeof value === 'string' && primitive.startsWith('STRING') ? stepText(value) : value;
  });
}

/**
 * The attributes of a record read from the model, for a new record of `type`: a
 * reader gives text as it is, and text that looks like a STEP token is marked, so
 * the copy is saved with it (#14669). Only slots the schema declares as text change.
 */
export function recordAttributes(type: string, attributes: readonly unknown[], schema: string | undefined): IfcAttributeValue[] {
  const registry = getSchemaRegistryForVersion(schema === 'IFC2X3' ? schema : schema === 'IFC4X3' || schema === 'IFC5' ? 'IFC4X3' : 'IFC4');
  const slots = registry.entities[canonicalEntity(registry, type) ?? '']?.allAttributes ?? [];
  const text = (value: unknown): IfcAttributeValue => Array.isArray(value) ? value.map(text)
    : typeof value === 'string' ? stepText(value) : value as IfcAttributeValue;
  return attributes.map((value, i) => slots[i] && expressPrimitive(registry, slots[i].type).startsWith('STRING')
    ? text(value) : value as IfcAttributeValue);
}

/**
 * `attributes` as a reader gave them for `id`, with a slot the session left empty as
 * a bare `$` token given as null: read back it looks like the text `$`, which is
 * marked in the session (#14669). A retyped record has other slots and stays as read.
 */
export function withUnsetSlots(view: MutablePropertyView, id: number, attributes: readonly unknown[]): unknown[] {
  if (view.getEntityTypeMutation(id)) return [...attributes];
  const created = view.getNewEntity(id)?.attributes, edited = view.getPositionalMutationsForEntity(id);
  return attributes.map((value, i) => value === '$' && (edited?.has(i) ? edited.get(i) : created?.[i]) === '$' ? null : value);
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcAttributeValue } from '@ifc-lite/data';
import { carryIntegerDigits, carrySourceKind } from './decoded-step-kind.js';
import { getSchemaRegistryForVersion, type SchemaVersionWithRegistry } from './generated/schema-registry-by-version.js';
import { normalizeIfcTypeName, resolveAttributeNamesForSchema } from './ifc-schema.js';
import { getCanonicalEntityName, type SchemaEntityNameSnapshot } from './schema-entity-name.js';
import { schemaFromIdentifier } from './schema-family.js';

/** Check a row up front and each aggregate before allocating its copy. The
 * returned check throws to refuse the row, or returns false to read that
 * aggregate as an empty list without scanning it. */
export type MaterializationGuard = (attributes: readonly unknown[]) => (array: readonly unknown[]) => boolean;

/** The pending edits a read model must fold into one entity record. */
export interface EntityRecordEdits {
  /** Class a queued `setEntityType` gives the entity, when present. */
  retype?: string;
  /** Optional `PredefinedType` carried by a queued `setEntityType` (#14891, #14993). */
  predefinedType?: string | null;
  named: Iterable<readonly [string, unknown]>;
  positional: Iterable<readonly [number, IfcAttributeValue | unknown]>;
}

export interface EffectiveEntityRecord {
  /** `IfcWall` spelling of the effective class. */
  type: string;
  attributes: unknown[];
  /** Attribute names of the effective class, positionally aligned with `attributes`. */
  names: string[];
}

/**
 * Re-lay authored attributes out by NAME into the target class's layout, as
 * `retypeArgTokens` does on export: a slot the target class does not share
 * is unset, never the value that happened to sit at the same index. Without
 * a resolvable source layout export keeps the list verbatim (keyword-only
 * swap), and so does this.
 */
export function retypedAttributes(
  sourceType: string,
  attributes: readonly unknown[],
  effectiveType: string,
  targetNames: readonly string[],
  schemaVersion: string | undefined,
  snapshot?: SchemaEntityNameSnapshot,
): unknown[] {
  if (effectiveType.toUpperCase() === sourceType.toUpperCase()) return [...attributes];
  const sourceNames = resolveAttributeNamesForSchema(sourceType, schemaVersion, snapshot);
  if (sourceNames === undefined) return [...attributes];
  const byName = new Map(sourceNames.map((name, index) => [name, attributes[index]]));
  return targetNames.map((name) => byName.get(name) ?? null);
}

function lookupSchemaPredefinedTypes(
  schema: SchemaVersionWithRegistry,
  type: string,
  snapshot?: SchemaEntityNameSnapshot,
): readonly string[] | undefined {
  const registry = getSchemaRegistryForVersion(schema);
  const canonical = getCanonicalEntityName(registry, type, snapshot);
  if (canonical === undefined) return undefined;
  const attr = registry.entities[canonical]?.allAttributes?.find((a) => a.name === 'PredefinedType');
  if (attr === undefined || !Object.hasOwn(registry.enums, attr.type)) return [];
  return registry.enums[attr.type];
}

function lookupPredefinedTypes(
  schemaVersion: string | undefined,
  type: string,
  snapshot?: SchemaEntityNameSnapshot,
): readonly string[] | undefined {
  const detected = schemaVersion === undefined ? undefined : schemaFromIdentifier(schemaVersion);
  const schema: SchemaVersionWithRegistry = detected === 'IFC2X3' ? 'IFC2X3'
    : detected === 'IFC4X3' || detected === 'IFC5' ? 'IFC4X3' : 'IFC4';
  return lookupSchemaPredefinedTypes(schema, type, snapshot)
    ?? (schema === 'IFC4' ? undefined : lookupSchemaPredefinedTypes('IFC4', type, snapshot));
}

function enumSymbol(token: string): string | null {
  const trimmed = token.trim();
  return trimmed.length >= 2 && trimmed.startsWith('.') && trimmed.endsWith('.')
    ? trimmed.slice(1, -1)
    : null;
}

/**
 * Mirror `retypeArgTokens`'s `PredefinedType` rule 1:1 (#14891, #14993):
 * apply a known enum symbol as `.SYM.`, fall back an unknown non-empty value
 * to `.USERDEFINED.` plus `ObjectType` / `ElementType`, or clear an
 * out-of-domain carried enum to `null` when no override is given.
 */
function applyRetypePredefinedType(
  attributes: unknown[],
  targetNames: readonly string[],
  effectiveType: string,
  predefinedType: string | null | undefined,
  schemaVersion: string | undefined,
  snapshot?: SchemaEntityNameSnapshot,
): void {
  const predefinedIdx = targetNames.indexOf('PredefinedType');
  if (predefinedIdx < 0) return;
  const domain = lookupPredefinedTypes(schemaVersion, effectiveType, snapshot);
  if (!domain) return;
  while (attributes.length < targetNames.length) attributes.push(null);
  if (predefinedType != null && predefinedType !== '') {
    const sym = (enumSymbol(predefinedType) ?? predefinedType).trim().toUpperCase();
    if (sym === '' || sym === '$' || sym === '*') {
      attributes[predefinedIdx] = null;
    } else if (domain.includes(sym)) {
      attributes[predefinedIdx] = `.${sym}.`;
    } else {
      attributes[predefinedIdx] = '.USERDEFINED.';
      const labelIdx = targetNames.indexOf('ObjectType') >= 0
        ? targetNames.indexOf('ObjectType')
        : targetNames.indexOf('ElementType');
      if (labelIdx >= 0) attributes[labelIdx] = predefinedType;
    }
  } else {
    const current = attributes[predefinedIdx];
    const carried = typeof current === 'string' ? enumSymbol(current) : null;
    if (carried !== null && !domain.includes(carried)) attributes[predefinedIdx] = null;
  }
}

/** Whether export writes this edit of `PredefinedType` after a class change. It leaves out one the
 * new class cannot hold, and then the class's choice or the source value stays (#15380). */
function fitsRetypedClass(value: unknown, domain: readonly string[] | undefined): boolean {
  if (!domain?.length || value === null || value === undefined) return true;
  if (typeof value !== 'string') return false;
  const symbol = (enumSymbol(value) ?? value).trim().toUpperCase();
  return symbol === '' || symbol === '$' || symbol === '*' || domain.includes(symbol);
}

function normalizePositionalToken(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const token = value.trim();
  if (token === '$' || token === '*') return token;
  return /^\.[A-Z0-9_]+\.$/i.test(token) ? token.toUpperCase() : value;
}

/**
 * One entity record as export will write it: retype first (name-based
 * re-layout plus `PredefinedType` normalization/sanitization), then named
 * edits resolved against the effective class, then positional edits (which win
 * over a named edit to the same slot). Every read surface (CLI, MCP, viewer)
 * must describe a created or edited entity through this, or it disagrees with
 * the saved file (#5009 review).
 */
export function resolveEffectiveEntityRecord(
  entity: { type: string; attributes: readonly unknown[] },
  edits: EntityRecordEdits,
  schemaVersion: string | undefined,
  snapshot?: SchemaEntityNameSnapshot,
  beforeMaterialize?: MaterializationGuard,
): EffectiveEntityRecord {
  const type = edits.retype ? normalizeIfcTypeName(edits.retype) : entity.type;
  const resolvedNames = resolveAttributeNamesForSchema(type, schemaVersion, snapshot);
  const names = resolvedNames ?? [];
  let attributes: unknown[];
  if (edits.retype && resolvedNames !== undefined) {
    const sourceNames = resolveAttributeNamesForSchema(entity.type, schemaVersion, snapshot);
    if (sourceNames === undefined) {
      attributes = [...entity.attributes];
    } else {
      attributes = retypedAttributes(entity.type, entity.attributes, type, resolvedNames, schemaVersion, snapshot);
      applyRetypePredefinedType(attributes, resolvedNames, type, edits.predefinedType, schemaVersion, snapshot);
    }
  } else {
    attributes = [...entity.attributes];
  }
  const predefinedIdx = edits.retype ? names.indexOf('PredefinedType') : -1;
  const domain = predefinedIdx < 0 ? undefined : lookupPredefinedTypes(schemaVersion, type);
  for (const [name, value] of edits.named) {
    const index = names.indexOf(name);
    if (index >= 0 && (index !== predefinedIdx || fitsRetypedClass(value, domain))) attributes[index] = value;
  }
  for (const [index, value] of edits.positional) {
    if (index !== predefinedIdx || fitsRetypedClass(value, domain)) attributes[index] = normalizePositionalToken(value);
  }
  const checkArray = beforeMaterialize?.(attributes);
  return { type, attributes: literalReadValues(attributes, checkArray), names };
}

/** Where a read list holds a value that was authored as `{ literal }` or `{ typed }`.
 * Once read, such a value looks like a plain string or a list. */
export const convertedValues = new WeakMap<readonly unknown[], Set<number>>();

/** Read literal markers at every aggregate level without changing authored
 * values, recursing on the JS stack, or revisiting shared/cyclic arrays. */
function literalReadValues(values: unknown[], checkArray?: ReturnType<MaterializationGuard>): unknown[] {
  const result: unknown[] = new Array(values.length);
  const copies = new WeakMap<unknown[], unknown[]>([[values, result]]);
  const pending = [{ source: values, target: result }];
  while (pending.length > 0) {
    const { source, target } = pending.pop()!;
    source.forEach((value, index) => {
      if (Array.isArray(value)) {
        let copy = copies.get(value);
        if (!copy) {
          if (checkArray && !checkArray(value)) { target[index] = []; return; }
          copy = new Array(value.length);
          copies.set(value, copy);
          const converted = source === values ? convertedValues.get(value) : undefined;
          if (converted) convertedValues.set(copy, converted);
          carryIntegerDigits(value, copy);
          carrySourceKind(value, copy);
          pending.push({ source: value, target: copy });
        }
        target[index] = copy;
      } else {
        const isLiteral = value && typeof value === 'object' && 'literal' in value && typeof value.literal === 'string';
        target[index] = isLiteral ? value.literal : value;
        if (isLiteral && target !== result) convertedValues.set(target, (convertedValues.get(target) ?? new Set()).add(index));
      }
    });
  }
  return result;
}

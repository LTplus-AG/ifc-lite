/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isStepString, stepString, type IfcAttributeValue } from '@ifc-lite/data';
import { getAttributeNamesForSchema, normalizeIfcTypeName } from './ifc-schema.js';
import type { SchemaEntityNameSnapshot } from './schema-entity-name.js';

/** Check a row up front and each aggregate before allocating its copy. The
 * returned check throws to refuse the row, or returns false to read that
 * aggregate as an empty list without scanning it. */
export type MaterializationGuard = (attributes: readonly unknown[]) => (array: readonly unknown[]) => boolean;

/** The pending edits a read model must fold into one entity record. */
export interface EntityRecordEdits {
  /** Class a queued `setEntityType` gives the entity, when present. */
  retype?: string;
  named: Iterable<readonly [string, unknown]>;
  positional: Iterable<readonly [number, IfcAttributeValue | unknown]>;
}

export interface EffectiveEntityRecord {
  /** `IfcWall` spelling of the effective class. */
  type: string;
  attributes: unknown[];
  /** Attribute names of the effective class, positionally aligned with `attributes`. */
  names: string[];
  /** Slots of `attributes` whose text was authored as `{ literal }`; see {@link effectiveSlotValue}. */
  quoted?: ReadonlySet<number>;
}

/**
 * One slot as it was authored: text marked `{ literal }` comes back marked. `attributes` holds
 * its plain text, where `$` as a name and `$` for no name look the same (#14568).
 */
export function effectiveSlotValue(record: EffectiveEntityRecord, index: number): unknown {
  const value = record.attributes[index];
  return typeof value === 'string' && record.quoted?.has(index) ? stepString(value) : value;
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
  const sourceNames = getAttributeNamesForSchema(sourceType, schemaVersion, snapshot);
  if (sourceNames.length === 0) return [...attributes];
  const byName = new Map(sourceNames.map((name, index) => [name, attributes[index]]));
  return targetNames.map((name) => byName.get(name) ?? null);
}

/**
 * One entity record as export will write it: retype first (name-based
 * re-layout), then named edits resolved against the effective class, then
 * positional edits (which win over a named edit to the same slot). Every read
 * surface (CLI, MCP, viewer) must describe a created or edited entity
 * through this, or it disagrees with the saved file (#5009 review).
 */
export function resolveEffectiveEntityRecord(
  entity: { type: string; attributes: readonly unknown[] },
  edits: EntityRecordEdits,
  schemaVersion: string | undefined,
  snapshot?: SchemaEntityNameSnapshot,
  beforeMaterialize?: MaterializationGuard,
): EffectiveEntityRecord {
  const type = edits.retype ? normalizeIfcTypeName(edits.retype) : entity.type;
  const names = getAttributeNamesForSchema(type, schemaVersion, snapshot);
  const attributes = names.length > 0
    ? retypedAttributes(entity.type, entity.attributes, type, names, schemaVersion, snapshot)
    : [...entity.attributes];
  for (const [name, value] of edits.named) {
    const index = names.indexOf(name);
    if (index >= 0) attributes[index] = value;
  }
  for (const [index, value] of edits.positional) attributes[index] = value;
  const checkArray = beforeMaterialize?.(attributes);
  const quoted = new Set<number>();
  attributes.forEach((value, index) => { if (isStepString(value)) quoted.add(index); });
  return { type, attributes: literalReadValues(attributes, checkArray), names, ...(quoted.size > 0 && { quoted }) };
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
          pending.push({ source: value, target: copy });
        }
        target[index] = copy;
      } else {
        const isLiteral = isStepString(value);
        target[index] = isLiteral ? value.literal : value;
        if (isLiteral && target !== result) convertedValues.set(target, (convertedValues.get(target) ?? new Set()).add(index));
      }
    });
  }
  return result;
}

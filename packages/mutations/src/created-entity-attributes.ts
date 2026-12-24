/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Named reads of an overlay-created entity's attributes (#5198, #14984). A
 * created entity has no `EntityTable` row and no source bytes. Its attributes
 * are resolved in the same order export uses
 * (`packages/parser/src/effective-entity-record.ts`): effective class after
 * retype, then positional overrides (including a `null` clear), then queued
 * named edits, then the authored payload re-laid out by name.
 */

import type { MutablePropertyView } from './mutable-property-view.js';
import type { NewEntity } from './types.js';
import { allSchemaAttributeNames, schemaAttributeNames, type ModelSchema } from './schema-attribute-names.js';

/**
 * Attribute names of a class in declaration order. Uses the model's declared
 * schema when provided and it defines the class, falling back to the newest
 * bundled schema that declares the class (#14984).
 */
function attributeNames(type: string, schema?: ModelSchema): readonly string[] {
  if (schema) {
    const own = schemaAttributeNames(schema, type);
    if (own) return own;
  }
  return allSchemaAttributeNames(type)[0] ?? [];
}

function stringAttributeValue(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'literal' in raw && typeof raw.literal === 'string') {
    return raw.literal;
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'typed' in raw) {
    const typed = raw.typed;
    if (typed && typeof typed === 'object' && 'value' in typed && typeof typed.value === 'string') {
      return typed.value;
    }
  }
  return '';
}

/**
 * The effective string value of attribute `name` on an overlay-created entity:
 * retype layout first, then positional override (winning over named edits,
 * including a `null` clear), then queued named edit, else authored positional
 * value re-laid out by name. `''` when the effective class has no such
 * attribute or the slot is unset or non-textual.
 */
export function createdEntityStringAttribute(
  view: MutablePropertyView,
  entity: NewEntity,
  name: string,
  schema?: ModelSchema,
): string {
  const effectiveType = view.getEntityTypeMutation(entity.expressId)?.newType ?? entity.type;
  const targetNames = attributeNames(effectiveType, schema);
  const targetIndex = targetNames.indexOf(name);
  if (targetIndex < 0) return '';

  const positional = view.getPositionalMutationsForEntity(entity.expressId);
  if (positional?.has(targetIndex)) {
    return stringAttributeValue(positional.get(targetIndex));
  }

  for (const edit of view.getAttributeMutationsForEntity(entity.expressId)) {
    if (edit.name === name) return edit.value;
  }

  let sourceIndex = targetIndex;
  if (effectiveType.toUpperCase() !== entity.type.toUpperCase()) {
    const sourceNames = attributeNames(entity.type, schema);
    if (sourceNames.length > 0) {
      sourceIndex = sourceNames.indexOf(name);
      if (sourceIndex < 0) return '';
    }
  }
  return stringAttributeValue(entity.attributes[sourceIndex]);
}

/**
 * The effective string value of attribute `name` on a parsed source entity,
 * matching export precedence (`packages/parser/src/effective-entity-record.ts`):
 * effective class after retype, then positional override (winning over named
 * edits, including a `null` clear), then queued named edit, else `baseValue`.
 */
export function sourceEntityStringAttribute(
  view: MutablePropertyView,
  expressId: number,
  sourceType: string | undefined,
  name: string,
  baseValue: string,
  schema?: ModelSchema,
): string {
  const effectiveType = view.getEntityTypeMutation(expressId)?.newType ?? sourceType;
  if (effectiveType && effectiveType !== 'Unknown') {
    const targetNames = attributeNames(effectiveType, schema);
    if (targetNames.length > 0) {
      const targetIndex = targetNames.indexOf(name);
      if (targetIndex < 0) return '';
      const positional = view.getPositionalMutationsForEntity(expressId);
      if (positional?.has(targetIndex)) {
        return stringAttributeValue(positional.get(targetIndex));
      }
    }
  }

  for (const edit of view.getAttributeMutationsForEntity(expressId)) {
    if (edit.name === name) return edit.value;
  }
  return baseValue;
}

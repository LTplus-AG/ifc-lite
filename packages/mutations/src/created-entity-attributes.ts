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

import { IfcTypeEnum, type EntityTable } from '@ifc-lite/data';
import type { MutablePropertyView } from './mutable-property-view.js';
import type { NewEntity } from './types.js';
import { namedEditsAfterClassChange, resolvePredefinedTypeChoice } from './predefined-type-domain.js';
import { resolveAttributeNames, type ModelSchema } from './schema-attribute-names.js';

type SourceTypeTable = Pick<EntityTable, 'typeEnum'> & {
  getTypeName?: EntityTable['getTypeName'];
  getExactTypeName?: EntityTable['getExactTypeName'];
};

/**
 * Resolve a parsed source row's IFC class name from the entity table,
 * preferring the exact declared class over the grouped enum fallback.
 */
export function resolveSourceTypeName(
  entities: SourceTypeTable,
  row: number,
  expressId: number,
): string | undefined {
  const fromTable = entities.getExactTypeName?.(expressId) ?? entities.getTypeName?.(expressId);
  if (fromTable && fromTable !== 'Unknown') return fromTable;
  return entities.typeEnum ? IfcTypeEnum[entities.typeEnum[row]] : undefined;
}

export function stringAttributeValue(raw: unknown): string {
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
  const typeEdit = view.getEntityTypeMutation(entity.expressId);
  const effectiveType = typeEdit?.newType ?? entity.type;
  const targetNames = resolveAttributeNames(effectiveType, schema);
  if (targetNames === undefined) return '';
  const targetIndex = targetNames.indexOf(name);
  if (targetIndex < 0) return '';

  const positional = view.getPositionalMutationsForEntity(entity.expressId);
  if (positional?.has(targetIndex)) {
    return stringAttributeValue(positional.get(targetIndex));
  }

  const edit = namedEditsAfterClassChange(view.getAttributeMutationsForEntity(entity.expressId), typeEdit, schema).find(row => row.name === name);
  if (edit) return edit.value;

  let sourceIndex = targetIndex;
  if (effectiveType.toUpperCase() !== entity.type.toUpperCase()) {
    const sourceNames = resolveAttributeNames(entity.type, schema);
    if (sourceNames !== undefined) {
      sourceIndex = sourceNames.indexOf(name);
      if (sourceIndex < 0) return '';
    }
  }
  return stringAttributeValue(entity.attributes[sourceIndex]);
}

/**
 * The effective string value of attribute `name` on a parsed source entity,
 * matching export precedence (`packages/parser/src/effective-entity-record.ts`):
 * when the entity has a retype or a positional edit, check the effective class
 * layout and positional override (including a `null` clear); otherwise skip
 * class lookup completely and fall through to queued named edits, then
 * `baseValue`.
 */
export function sourceEntityStringAttribute(
  view: MutablePropertyView,
  expressId: number,
  getSourceType: () => string | undefined,
  name: string,
  baseValue: string,
  schema?: ModelSchema,
): string {
  const typeEdit = view.getEntityTypeMutation(expressId);
  const positional = view.getPositionalMutationsForEntity(expressId);
  if (typeEdit || (positional && positional.size > 0)) {
    const effectiveType = typeEdit?.newType ?? getSourceType();
    if (effectiveType && effectiveType !== 'Unknown') {
      const targetNames = resolveAttributeNames(effectiveType, schema);
      if (targetNames !== undefined) {
        const targetIndex = targetNames.indexOf(name);
        if (targetIndex < 0) return '';
        if (positional?.has(targetIndex)) {
          return stringAttributeValue(positional.get(targetIndex));
        }
      }
    }
  }

  const edit = namedEditsAfterClassChange(view.getAttributeMutationsForEntity(expressId), typeEdit, schema).find(row => row.name === name);
  if (edit) return edit.value;
  return typeEdit && name === 'PredefinedType'
    ? resolvePredefinedTypeChoice(typeEdit.newType, baseValue, 'source', schema).predefinedType ?? '' : baseValue;
}

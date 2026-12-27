/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Columnar IFC5 rows, with live creates, retypes, and name edits folded in. */

import { IfcTypeEnumToString, iterateEffectiveEntities, type IfcTypeEnum } from '@ifc-lite/data';
import {
  getAttributeNamesAcrossSchemas, getAttributeNamesForSchema, type IfcDataStore,
} from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { Ifc5EntityRow } from './ifc5-effective-rows.js';

function literalString(value: unknown): string | undefined {
  return value && typeof value === 'object' && 'literal' in value && typeof value.literal === 'string'
    ? value.literal : undefined;
}

function text(value: unknown): string {
  if (typeof value !== 'string' || value === '$') return '';
  return value.startsWith("'") && value.endsWith("'")
    ? value.slice(1, -1).replaceAll("''", "'") : value;
}

/** Decode a raw named-attribute edit value: `'$'` is the STEP unset sentinel, matching `namedMetadataValue`. */
export function namedEditString(value: unknown): string {
  const literal = literalString(value);
  if (literal !== undefined) return literal;
  return typeof value === 'string' && value !== '$' ? value : '';
}

/** Created-entity text: `{literal}` keeps its string, including `'$'`; a raw `'$'` token stays unset. */
export function createdText(value: unknown): string {
  const literal = literalString(value);
  if (literal !== undefined) return literal;
  return typeof value === 'string' && value !== '$' ? value : '';
}

/** Positional edit: honour `{literal}`, otherwise decode STEP-quoted tokens. */
export function positionalEditString(value: unknown): string {
  const literal = literalString(value);
  return literal !== undefined ? literal : text(value);
}

export function schemaSlots(type: string, schemaVersion: string | undefined): readonly string[] {
  const names = schemaVersion
    ? getAttributeNamesForSchema(type, schemaVersion === 'IFC5' ? 'IFC4X3' : schemaVersion) : [];
  return names.length > 0 ? names : getAttributeNamesAcrossSchemas(type);
}

/** Fold created-entity edits without unwrapping literal markers, so `stepString('$')` stays distinct from `$`. */
export function createdRawRecord(
  created: { type: string; attributes: readonly unknown[] },
  view: MutablePropertyView,
  id: number,
  schemaVersion: string | undefined,
): { type: string; names: readonly string[]; attributes: unknown[] } {
  const type = view.getTypeMutations?.().get(id)?.newType ?? created.type;
  const names = schemaSlots(type, schemaVersion);
  const sourceNames = schemaSlots(created.type, schemaVersion);
  const attributes = type.toUpperCase() !== created.type.toUpperCase() && sourceNames.length > 0
    ? names.map((name) => created.attributes[sourceNames.indexOf(name)] ?? null)
    : [...created.attributes];
  for (const { name, value } of view.getAttributeMutationsForEntity?.(id) ?? []) {
    const index = names.indexOf(name);
    if (index >= 0) attributes[index] = value;
  }
  for (const [index, value] of view.getPositionalMutationsForEntity?.(id) ?? []) attributes[index] = value;
  return { type, names, attributes };
}

function createdFields(names: readonly string[], attributes: readonly unknown[]): Pick<Ifc5EntityRow, 'globalId' | 'name' | 'description'> {
  const field = (name: string): string => createdText(attributes[names.indexOf(name)]);
  return { globalId: field('GlobalId'), name: field('Name'), description: field('Description') };
}

function editedFields(
  id: number,
  type: string,
  fields: Pick<Ifc5EntityRow, 'globalId' | 'name' | 'description'>,
  view: MutablePropertyView | null,
): typeof fields {
  if (!view) return fields;
  const values = { ...fields };
  const slots = getAttributeNamesAcrossSchemas(type);
  const set = (name: string, value: unknown, decodeQuoted: boolean): void => {
    const val = decodeQuoted ? positionalEditString(value) : namedEditString(value);
    if (name === 'GlobalId') values.globalId = val;
    if (name === 'Name') values.name = val;
    if (name === 'Description') values.description = val;
  };
  for (const { name, value } of view.getAttributeMutationsForEntity(id)) set(name, value, false);
  for (const [slot, value] of view.getPositionalMutationsForEntity(id) ?? []) set(slots[slot] ?? '', value, true);
  return values;
}

/**
 * Preserve the parsed EntityTable as the source domain: it intentionally omits
 * low-level geometry atoms. The shared iterator adds live creates and removes
 * tombstones while applying retypes to both halves of the domain.
 */
export function ifc5EntityRows(store: IfcDataStore, mutationView: MutablePropertyView | null, applyMutations: boolean): Ifc5EntityRow[] {
  const { entities, strings } = store;
  // Older integrations can supply property-only view shims. Keep their
  // property reads in the exporter, while treating membership as source-only.
  const view = applyMutations && mutationView
    && typeof mutationView.getNewEntities === 'function'
    && typeof mutationView.getNewEntity === 'function'
    && typeof mutationView.isDeleted === 'function'
      ? mutationView : null;
  const sourceIds: number[] = [];
  const sourceRows = new Map<number, number>();
  const byId = new Map<number, { type: string }>();
  // @raw-entity-enumeration-ok map the columnar source domain for the canonical effective iterator below
  for (let i = 0; i < entities.count; i++) {
    const id = entities.expressId[i];
    // Written as the file states it: a derived row (a material from a class-less node) is not written, and a
    // reclassified one (a window type the file calls IfcWindow) keeps the file's class.
    if (store.derivedEntities?.added.has(id)) continue;
    const fromEnum = IfcTypeEnumToString(entities.typeEnum[i] as IfcTypeEnum);
    const type = store.derivedEntities?.retyped.get(id) ?? (fromEnum !== 'Unknown' ? fromEnum : entities.getTypeName(id));
    sourceIds.push(id);
    sourceRows.set(id, i);
    byId.set(id, { type: type === 'Unknown' ? 'IFCUNCLASSIFIED' : type });
  }

  const result: Ifc5EntityRow[] = [];
  for (const entity of iterateEffectiveEntities({ entityIndex: { byType: new Map(), byId } }, view, undefined, sourceIds)) {
    const row = sourceRows.get(entity.expressId);
    if (row !== undefined) {
      const fields = editedFields(entity.expressId, entity.type, {
        globalId: strings.get(entities.globalId[row]) || '',
        name: strings.get(entities.name[row]) || '',
        description: strings.get(entities.description[row]) || '',
      }, view);
      result.push({
        expressId: entity.expressId, type: entity.type,
        ...fields,
      });
      continue;
    }
    const created = view?.readNewEntity?.(entity.expressId) ?? view?.getNewEntity(entity.expressId);
    if (!created || !view) continue;
    const record = createdRawRecord(created, view, entity.expressId, store.schemaVersion);
    const names = record.names.length > 0 ? record.names : getAttributeNamesAcrossSchemas(record.type);
    result.push({ expressId: entity.expressId, type: entity.type, ...createdFields(names, record.attributes) });
  }
  return result;
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Columnar IFC5 rows, with live creates, retypes, and name edits folded in. */

import {
  IfcTypeEnumToString, iterateEffectiveEntities, resolvePredefinedTypeChoice, resolveSchemaEntityAttributeNames,
  type IfcTypeEnum, type PredefinedTypeResolution,
} from '@ifc-lite/data';
import {
  getAttributeNamesAcrossSchemas, getAttributeNamesForSchema, type IfcDataStore,
} from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { Ifc5EntityRow } from './ifc5-effective-rows.js';
import { getEnumTypedSlots, serializeEnumToken } from './attribute-slot-types.js';
import { originalSourceType } from './effective-root-fields.js';

function literalString(value: unknown): string | undefined {
  return value && typeof value === 'object' && 'literal' in value && typeof value.literal === 'string'
    ? value.literal : undefined;
}

/** Decode a raw named-attribute edit value: `'$'` is the STEP unset sentinel, matching `namedMetadataValue`. */
export function namedEditString(value: unknown, enumeration = false): string {
  const literal = literalString(value);
  if (literal !== undefined) return literal;
  if (typeof value !== 'string' || value === '$') return '';
  if (!enumeration) return value;
  const token = serializeEnumToken(value);
  if (token === '$' || token === '*') return '';
  return token.startsWith("'") ? value.trim() : token;
}

// Creation payloads and positional writes are inputs to serializeSlotValue,
// not pre-quoted STEP. Apostrophes are data. Only literal markers turn bare
// reference, enum, derived and unset tokens into text.
export function positionalEditString(value: unknown, enumeration = false): string {
  const literal = literalString(value);
  if (literal !== undefined) return literal;
  if (typeof value !== 'string') return '';
  const token = value.trim();
  if (/^\.[A-Z0-9_]+\.$/i.test(token)) return enumeration ? token.toUpperCase() : '';
  return token === '$' || token === '*' || /^#\d+$/.test(token) ? '' : value;
}

// Name is normally text, but IfcSIUnit.Name is an enumeration. Use the
// same declared slot and named-token serializer as the STEP writer.
function enumSlot(type: string, schema: string | undefined, index: number): boolean {
  const version = schema === 'IFC5' ? 'IFC4X3' : schema;
  const family = version === 'IFC2X3' || version === 'IFC4X3' ? version : 'IFC4';
  return index >= 0 && getEnumTypedSlots(type, family).has(index);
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
  const retype = view.getEntityTypeMutation ? view.getEntityTypeMutation(id) : view.getTypeMutations?.().get(id);
  const type = retype?.newType ?? created.type;
  const names = schemaSlots(type, schemaVersion);
  const sourceNames = schemaSlots(created.type, schemaVersion);
  const attributes = type.toUpperCase() !== created.type.toUpperCase() && sourceNames.length > 0
    ? names.map((name) => created.attributes[sourceNames.indexOf(name)] ?? null)
    : [...created.attributes];
  for (const { name, value } of view.getAttributeMutationsForEntity?.(id) ?? []) {
    const index = names.indexOf(name);
    // Named STRING edits are quoted on save, except for the clear sentinel.
    if (index >= 0) {
      const text = name === 'Name' ? namedEditString(value, enumSlot(type, schemaVersion, index)) : value;
      attributes[index] = value === '$' ? null : { literal: text };
    }
  }
  for (const [index, value] of view.getPositionalMutationsForEntity?.(id) ?? []) attributes[index] = value;
  return { type, names, attributes };
}

export function resolvedSchemaSlots(type: string, schemaVersion: string | undefined): readonly string[] | undefined {
  const schema = schemaVersion === 'IFC2X3' || schemaVersion === 'IFC4' || schemaVersion === 'IFC4X3' || schemaVersion === 'IFC5'
    ? schemaVersion : undefined;
  return resolveSchemaEntityAttributeNames(type, schema);
}

/** Whether the session edits ObjectType itself. Such an edit wins over the free text of a class choice, as in STEP (#15380). */
function editsObjectType(view: MutablePropertyView, id: number, slots: readonly string[], schemaVersion: string | undefined): boolean {
  const slot = slots.indexOf('ObjectType');
  return (view.getAttributeMutationsForEntity?.(id) ?? []).some(({ name }) => name === 'ObjectType')
    || (slot >= 0 && view.getPositionalMutationsForEntity?.(id)?.has(slot) === true)
    // An IFCX source also shows its root text as a property, and an edit there reaches the root.
    || (schemaVersion === 'IFC5' && Boolean(view.getPropertyMutation?.(id, 'IFC Properties', 'ObjectType')));
}

/** A slot value as the text to check. One that is not text is no enum value, and is refused as in STEP. */
function slotChoice(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const literal = literalString(value);
  if (literal !== undefined) return literal;
  if (typeof value !== 'string') return JSON.stringify(value);
  const token = value.trim();
  return token === '$' || token === '*' ? '' : value;
}

interface PredefinedEdit { raw: string | null; kind: 'class' | 'named' | 'positional' | 'source' }

/** The first value that the class can hold. A refused one is reported and leaves the choice to the
 * next: a slot edit to the named edit or class choice, and that one to the source, as in STEP (#15380). */
function firstWritable(
  id: number, type: string, edits: readonly PredefinedEdit[], schema: string | undefined, warnings?: string[],
): PredefinedTypeResolution | undefined {
  for (const { raw, kind } of edits) {
    const res = resolvePredefinedTypeChoice(type, raw, kind, schema as Parameters<typeof resolvePredefinedTypeChoice>[3]);
    if (!res.warning) return res;
    warnings?.push(`entity #${id}: attribute PredefinedType not written - ${res.warning}`);
  }
  return undefined;
}

type RowFields = Pick<Ifc5EntityRow, 'globalId' | 'name' | 'description' | 'predefinedType' | 'classObjectType'>;

function createdFields(
  id: number,
  type: string,
  names: readonly string[],
  attributes: readonly unknown[],
  /** The PredefinedType the element was created with. */
  authored: unknown,
  view: MutablePropertyView,
  schemaVersion: string | undefined,
  warnings?: string[],
): RowFields {
  const field = (name: string): string => positionalEditString(attributes[names.indexOf(name)]);
  const nameIndex = names.indexOf('Name');
  const name = positionalEditString(attributes[nameIndex], enumSlot(type, schemaVersion, nameIndex));
  const typeMut = view.getEntityTypeMutation ? view.getEntityTypeMutation(id) : view.getTypeMutations?.().get(id);
  const pos = view.getPositionalMutationsForEntity?.(id);
  const slot = names.indexOf('PredefinedType');
  const edits: PredefinedEdit[] = [];
  if (slot >= 0 && pos?.has(slot)) {
    edits.push({ raw: slotChoice(pos.get(slot)), kind: 'positional' });
  }
  const named = (view.getAttributeMutationsForEntity?.(id) ?? []).find(row => row.name === 'PredefinedType');
  if (typeMut?.predefinedType) edits.push({ raw: typeMut.predefinedType, kind: 'class' });
  else if (named) edits.push({ raw: namedEditString(named.value), kind: 'named' });
  const authoredText = slotChoice(authored) ?? '';
  if (slot >= 0 && authoredText) edits.push({ raw: authoredText, kind: 'source' });
  const res = firstWritable(id, type, edits, schemaVersion, warnings);
  const predefinedType = res?.predefinedType;
  const classObjectType = res?.objectTypeAttribute === 'ObjectType' && !editsObjectType(view, id, names, schemaVersion) ? res.objectType : undefined;
  return {
    globalId: field('GlobalId'), name, description: field('Description'),
    predefinedType,
    ...(classObjectType !== undefined ? { classObjectType } : {}),
  };
}

function editedFields(
  id: number,
  sourceType: string,
  type: string,
  schemaVersion: string | undefined,
  fields: RowFields,
  view: MutablePropertyView | null,
  warnings?: string[],
): RowFields {
  if (!view) return fields;
  const retype = view.getEntityTypeMutation ? view.getEntityTypeMutation(id) : view.getTypeMutations?.().get(id);
  const attrEdits = view.getAttributeMutationsForEntity(id);
  const positional = view.getPositionalMutationsForEntity(id);
  if (!retype && !attrEdits.length && !positional?.size) return fields;
  const targetSlots = retype
    ? (view.getAttributeSlotNames?.(id) ?? resolvedSchemaSlots(type, schemaVersion))
    : undefined;
  const slots = targetSlots ?? view.getAttributeSlotNames?.(id) ?? schemaSlots(type, schemaVersion);
  const values: RowFields = { ...fields };
  if (retype && targetSlots !== undefined && resolvedSchemaSlots(sourceType, schemaVersion) !== undefined) {
    if (!targetSlots.includes('GlobalId')) values.globalId = '';
    if (!targetSlots.includes('Name')) values.name = '';
    if (!targetSlots.includes('Description')) values.description = '';
  }
  const edits: PredefinedEdit[] = []; // the one that wins first
  const set = (name: string, value: unknown, byPosition: boolean): void => {
    const enumeration = name === 'Name' && enumSlot(type, schemaVersion, slots.indexOf(name));
    const val = byPosition ? positionalEditString(value, enumeration) : namedEditString(value, enumeration);
    if (name === 'GlobalId') values.globalId = val;
    if (name === 'Name') values.name = val;
    if (name === 'Description') values.description = val;
    if (name === 'PredefinedType') {
      edits.unshift(byPosition ? { raw: slotChoice(value), kind: 'positional' } : { raw: val, kind: 'named' });
    }
  };
  for (const { name, value } of attrEdits) {
    if (retype && !targetSlots?.includes(name)) {
      if (name === 'PredefinedType' && targetSlots !== undefined) set(name, value, false);
      continue;
    }
    set(name, value, false);
  }
  if (retype?.predefinedType && targetSlots !== undefined) edits.unshift({ raw: retype.predefinedType, kind: 'class' });
  if (positional?.size) {
    for (const [slot, value] of positional) set(slots[slot] ?? '', value, true);
  }
  // Without a writable edit the source decides, see `resolveIfc5Predefined`.
  const res = firstWritable(id, type, edits, schemaVersion, warnings);
  if (res) {
    values.predefinedType = res.predefinedType ?? null;
    if (res.objectTypeAttribute === 'ObjectType' && !editsObjectType(view, id, slots, schemaVersion)) values.classObjectType = res.objectType;
  }
  return values;
}

/**
 * Preserve the parsed EntityTable as the source domain: it intentionally omits
 * low-level geometry atoms. The shared iterator adds live creates and removes
 * tombstones while applying retypes to both halves of the domain.
 */
export function ifc5EntityRows(
  store: IfcDataStore,
  mutationView: MutablePropertyView | null,
  applyMutations: boolean,
  warnings?: string[],
): Ifc5EntityRow[] {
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
      const sourceType = originalSourceType(store, entity.expressId, byId.get(entity.expressId)?.type ?? entity.type);
      const fields = editedFields(entity.expressId, sourceType, entity.type, store.schemaVersion, {
        globalId: strings.get(entities.globalId[row]) || '',
        name: strings.get(entities.name[row]) || '',
        description: strings.get(entities.description[row]) || '',
      }, view, warnings);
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
    const authored = created.attributes[schemaSlots(created.type, store.schemaVersion).indexOf('PredefinedType')];
    result.push({
      expressId: entity.expressId,
      type: entity.type,
      ...createdFields(entity.expressId, record.type, names, record.attributes, authored, view, store.schemaVersion, warnings),
    });
  }
  return result;
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import { resolveSchemaEntityAttributeNames, schemaEntityAttributeNames } from '@ifc-lite/data';
import {
  getAttributeNamesForSchema, getAttributeTypeForSchema, normalizeIfcTypeName, resolveEffectiveEntityRecord, type IfcDataStore,
} from '@ifc-lite/parser';
import { pickPredefinedType } from './entity-predefined-type.js';
import type { AttrRows } from './filter-match.js';
import { effectiveFilterFields, type EffectiveFilterFields } from './effective-filter-fields.js';

const rootText = new Set(['GlobalId', 'Name', 'Description', 'ObjectType']);
const derivedSingleFields = new Set(['Type', 'ExpressId', 'Storey', 'Model']);

function sourceTypeOf(store: IfcDataStore, id: number): string {
  // @raw-entity-enumeration-ok point lookup of one source entity's original class, including resource records outside EntityTable
  const indexed = store.entityIndex?.byId?.get(id)?.type ?? store.deferredEntityIndex?.get(id)?.type;
  if (indexed) return normalizeIfcTypeName(indexed);
  return store.entities.getExactTypeName?.(id) ?? store.entities.getTypeName(id);
}

function schemaSlotsFor(
  type: string | undefined,
  schema?: IfcDataStore['schemaVersion'],
): readonly string[] | undefined {
  if (!type || type === 'Unknown') return undefined;
  const resolved = resolveSchemaEntityAttributeNames(type, schema);
  if (resolved !== undefined) return resolved;
  const fallback = getAttributeNamesForSchema(type, schema);
  return fallback.length > 0 ? fallback : undefined;
}

/** Target-class slots for a retyped file entity; `target` is `undefined` when the target layout is unknown. */
export function resolvedRetypeSlots(
  store: IfcDataStore,
  view: MutablePropertyView,
  id: number,
): { target: readonly string[] | undefined; dropBase: boolean } | undefined {
  const retype = view.getEntityTypeMutation?.(id);
  if (!retype) return undefined;
  const target = view.getAttributeSlotNames?.(id) ?? schemaSlotsFor(retype.newType, store.schemaVersion);
  const dropBase = target !== undefined && schemaSlotsFor(sourceTypeOf(store, id), store.schemaVersion) !== undefined;
  return { target, dropBase };
}

// Of the four fields above, only Name has a non-STRING declaration in
// the bundled schemas. The live record keeps that enumeration as .SYMBOL.
function enumName(type: string | undefined, slots: readonly string[], schema?: IfcDataStore['schemaVersion']): boolean {
  // Only IfcSIUnit has this complete layout, identical in all three schemas.
  // Test it before the registry lookup so ordinary products skip that scan.
  // A file unit outside EntityTable and the single-attribute API may have
  // only the bound layout, without the source class.
  const unit = schemaEntityAttributeNames(schema ?? 'IFC4', 'IfcSIUnit');
  if (!unit || slots.length !== unit.length || !unit.every((name, index) => slots[index] === name)) return false;
  return getAttributeTypeForSchema(type && type !== 'Unknown' ? type : 'IfcSIUnit', 'Name', schema) === 'IfcSIUnitName';
}

// Match STEP's positional writer. A literal marker forces text. Plain
// apostrophes belong to the string, while a bare reference is not text.
function slotText(value: unknown): string | undefined {
  if (value && typeof value === 'object' && 'literal' in value && typeof value.literal === 'string') return value.literal;
  if (typeof value !== 'string') return undefined;
  const token = value.trim();
  if (token === '$' || token === '*' || /^#\d+$/.test(token) || /^\.[A-Z0-9_]+\.$/i.test(token)) return undefined;
  return value;
}

/** Missing key means keep the source. A present key with undefined clears it.
 * Read the raw payload before a resolved record loses literal provenance.
 * Only attributesFor supplies source rows. Name and GlobalId reads can
 * skip the PredefinedType domain check and reuse their columnar values. */
export function rootTextEdits(
  store: IfcDataStore,
  view: MutablePropertyView,
  id: number,
  createdNames?: readonly string[],
  named = view.getAttributeMutationsForEntity(id),
  source?: AttrRows,
): Map<string, string | undefined> | undefined {
  const created = view.readNewEntity ? view.readNewEntity(id) : view.getNewEntity?.(id);
  const positional = view.getPositionalMutationsForEntity?.(id);
  const retype = view.getEntityTypeMutation?.(id);
  if (!created && !positional?.size && !named.length && !retype) return undefined;

  const edits = new Map<string, string | undefined>();
  for (const { name, value } of named) {
    if (rootText.has(name)) edits.set(name, value === '$' ? undefined : value);
  }
  const type = retype?.newType ?? created?.type ?? sourceTypeOf(store, id);
  const resolvedSlots = (createdNames && createdNames.length > 0 ? createdNames : undefined)
    ?? view.getAttributeSlotNames?.(id)
    ?? schemaSlotsFor(type, store.schemaVersion);
  const slots = resolvedSlots ?? [];
  const unitName = enumName(type, slots, store.schemaVersion);
  if (unitName && edits.has('Name')) {
    const rawName = edits.get('Name');
    edits.set('Name', rawName === undefined ? undefined : namedEnumValue(rawName));
  }
  if (!created && !positional?.size && !retype) return edits;

  if (retype && source && slots.includes('PredefinedType')) {
    // Carry only the old enum into the parser's target-domain check. The
    // source reader strips its dots. Leave labels empty so only a custom
    // retype can replace the original ObjectType or ElementType below.
    const sourceType = created?.type ?? sourceTypeOf(store, id);
    const attributes: unknown[] = [];
    if (!retype.predefinedType) {
      const index = getAttributeNamesForSchema(sourceType, store.schemaVersion).indexOf('PredefinedType');
      if (index >= 0) {
        const previous = pickPredefinedType(source);
        attributes[index] = created ? positionalEnumValue(created.attributes[index]) : previous && `.${previous}.`;
      }
    }
    // A choice the new class cannot hold is not in the saved file, so the record leaves it out here too (#15380).
    const choiceSlot = slots.indexOf('PredefinedType');
    const chosen = named.find(edit => edit.name === 'PredefinedType');
    const record = resolveEffectiveEntityRecord(
      { type: sourceType, attributes },
      {
        retype: retype.newType, predefinedType: retype.predefinedType,
        named: chosen ? [['PredefinedType', namedEnumValue(chosen.value) ?? null]] : [],
        positional: positional?.has(choiceSlot) ? [[choiceSlot, positional.get(choiceSlot)]] : [],
      },
      store.schemaVersion,
    );
    for (const field of ['PredefinedType', 'ObjectType', 'ElementType']) {
      const slot = slots.indexOf(field);
      if (slot < 0) continue;
      const override = named.find(edit => edit.name === field);
      const value = record.attributes[record.names.indexOf(field)];
      if (field === 'PredefinedType') {
        edits.set(field, positionalEnumValue(value)?.trim().replace(/^\.|\.$/g, ''));
      } else if (positional?.has(slot)) {
        edits.set(field, slotText(positional.get(slot)));
      } else if (!override && typeof value === 'string') {
        edits.set(field, value);
      }
    }
  }

  if (created) {
    if (retype && resolvedSlots === undefined) {
      edits.clear();
    } else if (resolvedSlots !== undefined) {
      // Discard named overrides for fields the resolved target class no longer declares.
      for (const field of edits.keys()) {
        if (!resolvedSlots.includes(field)) edits.delete(field);
      }
    }
    const original = retype ? getAttributeNamesForSchema(created.type, store.schemaVersion) : slots;
    for (const field of rootText) {
      if (edits.has(field) || (resolvedSlots !== undefined && !resolvedSlots.includes(field))) continue;
      const index = original.indexOf(field);
      if (index >= 0) {
        edits.set(field, field === 'Name' && unitName
          ? positionalEnumValue(created.attributes[index])
          : slotText(created.attributes[index]));
      }
    }
  } else if (retype) {
    if (resolvedSlots === undefined) {
      edits.clear();
    } else {
      const dropBase = schemaSlotsFor(sourceTypeOf(store, id), store.schemaVersion) !== undefined;
      for (const field of rootText) {
        if (resolvedSlots.includes(field)) continue;
        if (dropBase) edits.set(field, undefined);
        else edits.delete(field);
      }
    }
  }
  for (const [index, value] of positional ?? []) {
    const name = slots[index];
    if (!name || !rootText.has(name)) continue;
    if (name === 'Name' && unitName) {
      edits.set(name, positionalEnumValue(value));
    } else {
      edits.set(name, slotText(value));
    }
  }
  return edits;
}

function namedEnumValue(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed === '*') return undefined;
  const symbol = trimmed.replace(/^\./, '').replace(/\.$/, '').trim().toUpperCase();
  if (symbol === '' || symbol === '$') return undefined;
  return /^[A-Z][A-Z0-9_]*$/.test(symbol) ? `.${symbol}.` : trimmed;
}

function positionalEnumValue(value: unknown): string | undefined {
  if (value && typeof value === 'object' && 'literal' in value && typeof value.literal === 'string') return value.literal;
  if (typeof value !== 'string') return undefined;
  const token = value.trim();
  if (token === '$' || token === '*') return undefined;
  return /^\.[A-Z0-9_]+\.$/i.test(token) ? token.toUpperCase() : value;
}

// The single-value API uses undefined for "fall back to the source".
// A clear or a file retype that drops a field must therefore return empty text here.
export function singleAttributeEdit(view: MutablePropertyView, id: number, field: string): string | undefined {
  const edit = view.getAttributeMutationsForEntity(id).find(change => change.name === field);
  const retype = view.getEntityTypeMutation?.(id);
  const created = view.readNewEntity ? view.readNewEntity(id) : view.getNewEntity?.(id);
  const type = retype?.newType ?? created?.type ?? view.getNewEntityType?.(id) ?? undefined;
  const slots = view.getAttributeSlotNames?.(id) ?? schemaSlotsFor(type);
  if (retype && slots === undefined) return undefined;
  if ((created || retype) && slots !== undefined && !slots.includes(field)) {
    if (created || derivedSingleFields.has(field)) return undefined;
    if (retype?.oldType !== undefined) {
      return schemaSlotsFor(retype.oldType)?.includes(field) ? '' : undefined;
    }
    return '';
  }
  if (!rootText.has(field)) {
    if (!edit) return undefined;
    if (field === 'PredefinedType') {
      const trimmed = edit.value.trim();
      return trimmed === '$' || trimmed === '*' ? '' : edit.value;
    }
    return edit.value === '$' ? '' : edit.value;
  }
  const positional = view.getPositionalMutationsForEntity?.(id);
  if (positional?.size) {
    const slot = slots?.indexOf(field) ?? -1;
    if (slots && slot >= 0 && positional.has(slot)) {
      const value = positional.get(slot);
      if (field === 'Name' && enumName(type, slots)) return positionalEnumValue(value) ?? '';
      return slotText(value) ?? '';
    }
  }
  if (edit && field === 'Name' && slots && enumName(type, slots)) return namedEnumValue(edit.value) ?? '';
  return edit?.value === '$' ? '' : edit?.value;
}

/** Keep class grouping and unedited columns identical to ordinary filter results. */
export function liveFilterFields(
  store: IfcDataStore, view: MutablePropertyView | undefined, id: number,
): EffectiveFilterFields {
  const fields = effectiveFilterFields(store, view, id);
  if (!view) return fields;
  const created = view.readNewEntity ? view.readNewEntity(id) : view.getNewEntity?.(id);
  const edits = rootTextEdits(store, view, id);
  if (!created) {
    fields.name = edits?.has('Name') ? edits.get('Name') : store.entities.getNameOrUndefined(id);
    fields.globalId = edits?.has('GlobalId') ? (edits.get('GlobalId') ?? '') : store.entities.getGlobalId(id);
  } else {
    if (edits?.has('Name')) fields.name = edits.get('Name');
    if (edits?.has('GlobalId')) fields.globalId = edits.get('GlobalId') ?? '';
  }
  return fields;
}

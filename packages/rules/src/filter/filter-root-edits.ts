/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import { schemaEntityAttributeNames } from '@ifc-lite/data';
import { getAttributeNamesForSchema, getAttributeTypeForSchema, type IfcDataStore } from '@ifc-lite/parser';
import { effectiveFilterFields, type EffectiveFilterFields } from './effective-filter-fields.js';

const rootText = new Set(['GlobalId', 'Name', 'Description', 'ObjectType']);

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
 * Read the raw payload before a resolved record loses literal provenance. */
export function rootTextEdits(
  store: IfcDataStore,
  view: MutablePropertyView,
  id: number,
  createdNames?: readonly string[],
  named = view.getAttributeMutationsForEntity(id),
): Map<string, string | undefined> | undefined {
  const created = view.readNewEntity ? view.readNewEntity(id) : view.getNewEntity(id);
  const positional = view.getPositionalMutationsForEntity?.(id);
  if (!created && !positional?.size && !named.length) return undefined;

  const edits = new Map<string, string | undefined>();
  for (const { name, value } of named) {
    if (rootText.has(name)) edits.set(name, value === '$' ? undefined : value);
  }
  if (!created && !positional?.size) return edits;

  const retype = view.getEntityTypeMutation(id);
  const type = retype?.newType ?? created?.type ?? store.entities.getExactTypeName?.(id) ?? store.entities.getTypeName(id);
  const slots = createdNames ?? view.getAttributeSlotNames?.(id) ?? getAttributeNamesForSchema(type, store.schemaVersion);
  const unitName = enumName(type, slots, store.schemaVersion);
  if (created) {
    // Discard named overrides for fields the resolved target class no longer declares.
    if (slots.length > 0) {
      for (const field of [...edits.keys()]) {
        if (!slots.includes(field)) edits.delete(field);
      }
    }
    if (unitName) edits.delete('Name');
    const original = retype ? getAttributeNamesForSchema(created.type, store.schemaVersion) : slots;
    for (const field of rootText) {
      if (edits.has(field) || !slots.includes(field) || (field === 'Name' && unitName)) continue;
      const index = original.indexOf(field);
      if (index >= 0) edits.set(field, slotText(created.attributes[index]));
    }
  }
  for (const [index, value] of positional ?? []) {
    const name = slots[index];
    if (!name || !rootText.has(name)) continue;
    if (name === 'Name' && unitName) {
      // Created records already apply positional edits through the effective
      // record. For a file row the raw attribute list still has the old enum.
      if (!created) edits.set(name, enumValue(value));
    } else {
      edits.set(name, slotText(value));
    }
  }
  return edits;
}

function enumValue(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '$' ? value : undefined;
}

// The single-value API uses undefined for "fall back to the source".
// A clear must therefore return empty text here, unlike the rule predicates.
export function singleAttributeEdit(view: MutablePropertyView, id: number, field: string): string | undefined {
  const edit = view.getAttributeMutationsForEntity(id).find(change => change.name === field);
  if (!rootText.has(field)) return edit?.value;
  const slots = view.getAttributeSlotNames?.(id);
  const positional = view.getPositionalMutationsForEntity?.(id);
  if (positional?.size) {
    const slot = slots?.indexOf(field) ?? -1;
    if (slots && slot >= 0 && positional.has(slot)) {
      const value = positional.get(slot);
      if (field === 'Name') {
        const type = view.getEntityTypeMutation(id)?.newType ?? view.getNewEntityType?.(id) ?? undefined;
        if (enumName(type, slots)) return enumValue(value) ?? '';
      }
      return slotText(value) ?? '';
    }
  }
  const created = view.readNewEntity ? view.readNewEntity(id) : view.getNewEntity(id);
  if (edit && created && slots?.length && !slots.includes(field)) return undefined;
  return edit?.value === '$' ? '' : edit?.value;
}

/** Keep class grouping and unedited columns identical to ordinary filter results. */
export function liveFilterFields(
  store: IfcDataStore, view: MutablePropertyView | undefined, id: number,
): EffectiveFilterFields {
  const fields = effectiveFilterFields(store, view, id);
  const edits = view && rootTextEdits(store, view, id);
  if (edits?.has('Name')) fields.name = edits.get('Name');
  if (edits?.has('GlobalId')) fields.globalId = edits.get('GlobalId') ?? '';
  return fields;
}

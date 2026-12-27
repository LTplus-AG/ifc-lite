/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import { getAttributeNamesForSchema, type IfcDataStore } from '@ifc-lite/parser';
import { effectiveFilterFields, type EffectiveFilterFields } from './effective-filter-fields.js';

const rootText = new Set(['GlobalId', 'Name', 'Description', 'ObjectType']);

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
  const slots = createdNames ?? view.getAttributeSlotNames?.(id) ?? getAttributeNamesForSchema(
    retype?.newType ?? created?.type ?? store.entities.getExactTypeName?.(id) ?? store.entities.getTypeName(id),
    store.schemaVersion,
  );
  if (created) {
    const original = retype ? getAttributeNamesForSchema(created.type, store.schemaVersion) : slots;
    for (const field of rootText) {
      if (edits.has(field) || !slots.includes(field)) continue;
      const index = original.indexOf(field);
      if (index >= 0) edits.set(field, slotText(created.attributes[index]));
    }
  }
  for (const [index, value] of positional ?? []) {
    const name = slots[index];
    if (name && rootText.has(name)) edits.set(name, slotText(value));
  }
  return edits;
}

// The single-value API uses undefined for "fall back to the source".
// A clear must therefore return empty text here, unlike the rule predicates.
export function singleAttributeEdit(view: MutablePropertyView, id: number, field: string): string | undefined {
  const edit = view.getAttributeMutationsForEntity(id).find(change => change.name === field);
  if (!rootText.has(field)) return edit?.value;
  const positional = view.getPositionalMutationsForEntity?.(id);
  if (positional?.size) {
    const slot = view.getAttributeSlotNames?.(id)?.indexOf(field) ?? -1;
    if (slot >= 0 && positional.has(slot)) return slotText(positional.get(slot)) ?? '';
  }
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

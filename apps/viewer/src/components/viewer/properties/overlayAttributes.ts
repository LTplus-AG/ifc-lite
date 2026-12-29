/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { namedEditsAfterClassChange, type MutablePropertyView, type NewEntity } from '@ifc-lite/mutations';
import { getAttributeNames, getAttributeNamesForSchema, SKIP_DISPLAY_ATTRS, type IfcDataStore } from '@ifc-lite/parser';
import { authoredText } from '@/utils/authoredText';

const modelSchema = (schema: string | undefined): IfcDataStore['schemaVersion'] | undefined =>
  schema === 'IFC2X3' || schema === 'IFC4' || schema === 'IFC4X3' || schema === 'IFC5' ? schema : undefined;

type DisplayAttribute = { name: string; value: string | number | boolean };

/**
 * The entity's displayed attributes with this session's edits laid over
 * them: named attribute edits (bSDD, the attribute editor), and positional
 * edits of scalar slots, such as an IfcSite
 * RefElevation the georeferencing check wrote (#10659). A positional edit
 * of any other value (a list, a reference) shows in the Raw STEP tab.
 */
export function mergeAttributeMutations(
  base: DisplayAttribute[],
  view: MutablePropertyView | null | undefined,
  expressId: number | undefined,
  typeName: string | undefined,
  schema?: string,
): DisplayAttribute[] {
  if (!view || !expressId) return base;
  const merged = [...base];
  const put = (name: string, value: string | number | boolean) => {
    const idx = merged.findIndex((a) => a.name === name);
    if (idx >= 0) merged[idx] = { name, value };
    else merged.push({ name, value });
  };
  const positional = view.getPositionalMutationsForEntity(expressId);
  if (positional?.size && typeName) {
    const names = getAttributeNamesForSchema(view.getEntityTypeMutation(expressId)?.newType ?? typeName, schema);
    for (const [index, value] of positional) {
      if (value === null || value === '$') {
        const slot = names[index];
        if (slot) {
          const idx = merged.findIndex((a) => a.name === slot);
          if (idx >= 0) merged.splice(idx, 1);
        }
        continue;
      }
      const scalar = value !== null && typeof value === 'object' && 'real' in value ? value.real : authoredText(value);
      if (!names[index] || SKIP_DISPLAY_ATTRS.has(names[index])) continue;
      if (typeof scalar === 'number' || typeof scalar === 'boolean') put(names[index], scalar);
      else if (typeof scalar === 'string' && (scalar !== value || !/^(?:#\d+|\*)$/.test(scalar))) put(names[index], scalar);
    }
  }
  for (const ma of namedEditsAfterClassChange(view.getAttributeMutationsForEntity(expressId), view.getEntityTypeMutation?.(expressId), modelSchema(schema))) put(ma.name, ma.value === '$' ? '' : ma.value);
  return merged;
}

/** Synthesize display attributes for overlay-only duplicates and scripted adds. */
export function attributesFromOverlayEntity(
  entity: NewEntity,
): Array<{ name: string; value: string }> {
  const names = getAttributeNames(entity.type) ?? [];
  if (names.length === 0) return [];
  const out: Array<{ name: string; value: string }> = [];
  const len = Math.min(names.length, entity.attributes.length);
  for (let i = 0; i < len; i++) {
    if (SKIP_DISPLAY_ATTRS.has(names[i])) continue;
    const raw = entity.attributes[i];
    const value = authoredText(raw);
    let display: string;
    if (value === null || value === undefined) continue;
    if (typeof value === 'string') {
      if (value.length === 0 || (raw === value && value === '$')) continue;
      display = value;
    } else if (typeof value === 'number') {
      display = String(value);
    } else if (typeof value === 'boolean') {
      display = value ? 'true' : 'false';
    } else {
      continue;
    }
    out.push({ name: names[i], value: display });
  }
  return out;
}

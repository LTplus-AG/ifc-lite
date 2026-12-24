/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isStepString, stepAttributeText, stepString } from '@ifc-lite/data';
import {
  effectiveSlotValue,
  getAttributeNamesForSchema,
  getAttributeTypeForSchema,
  getSchemaRegistryForVersion,
  normalizeIfcTypeName,
  resolveEffectiveEntityRecord,
  type EffectiveEntityRecord,
  type IfcDataStore,
} from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { FilteredElement } from './filter-evaluate.js';

export interface EffectiveFilterFields {
  ifcType: string;
  name: string | undefined;
  globalId: string;
}

const ROOT_STRING_ATTRS = new Set(['GlobalId', 'Name', 'Description', 'ObjectType', 'Tag', 'LongName']);
const slotNamesCache = new Map<string, readonly string[]>();
const stringAttrCache = new Map<string, boolean>();

export function schemaSlotNames(type: string, schemaVersion: string | undefined): readonly string[] {
  const key = `${schemaVersion ?? ''}|${type.toUpperCase()}`;
  let names = slotNamesCache.get(key);
  if (!names) {
    names = getAttributeNamesForSchema(type, schemaVersion);
    slotNamesCache.set(key, names);
  }
  return names;
}

/** True when `attrName` on `type` in `schemaVersion` has an EXPRESS STRING base type. */
export function isStringSchemaAttribute(
  type: string,
  attrName: string,
  schemaVersion: string | undefined,
): boolean {
  const key = `${schemaVersion ?? ''}|${type.toUpperCase()}|${attrName}`;
  const cached = stringAttrCache.get(key);
  if (cached !== undefined) return cached;
  const declared = getAttributeTypeForSchema(type, attrName, schemaVersion);
  let result: boolean;
  if (!declared) {
    result = ROOT_STRING_ATTRS.has(attrName);
  } else {
    const family = schemaVersion?.toUpperCase().startsWith('IFC2X3')
      ? 'IFC2X3'
      : schemaVersion?.toUpperCase().startsWith('IFC4X3') || schemaVersion === 'IFC5'
        ? 'IFC4X3'
        : 'IFC4';
    const types = getSchemaRegistryForVersion(family).types;
    let cursor: string | undefined = declared;
    const seen = new Set<string>();
    result = false;
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const underlying: string | undefined = Object.prototype.hasOwnProperty.call(types, cursor)
        ? types[cursor]
        : undefined;
      if (!underlying) break;
      const head = underlying.replace(/\(.*$/, '').trim().toUpperCase();
      if (head === 'STRING') { result = true; break; }
      cursor = underlying;
    }
  }
  stringAttrCache.set(key, result);
  return result;
}

/** Text of a positional or creation-payload slot (`undefined` for unset, derived, ref or enum tokens). */
export function positionalOptionalText(raw: unknown): string | undefined {
  if (isStepString(raw)) return raw.literal;
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (trimmed === '$' || trimmed === '*' || /^#\d+$/.test(trimmed) || /^\.[A-Z0-9_]+\.$/i.test(trimmed)) {
    return undefined;
  }
  return stepAttributeText(raw);
}

/** Text of a named STRING edit (`undefined` for `$` and `*`, exact string otherwise). */
export function namedOptionalText(value: string): string | undefined {
  return value === '$' || value === '*' ? undefined : value;
}

export function createdFilterRecord(
  store: IfcDataStore,
  view: MutablePropertyView | undefined,
  expressId: number,
): EffectiveEntityRecord | null {
  const created = view?.readNewEntity?.(expressId) ?? view?.getNewEntity(expressId);
  if (!created || !view) return null;
  const retype = view.getEntityTypeMutation?.(expressId)?.newType ?? view.getTypeMutations?.().get(expressId)?.newType;
  const effectiveType = retype ? normalizeIfcTypeName(retype) : created.type;
  const named = view.getAttributeMutationsForEntity(expressId).map(({ name, value }) => {
    const encoded = isStringSchemaAttribute(effectiveType, name, store.schemaVersion) && value !== '$' && value !== '*'
      ? stepString(value)
      : value;
    return [name, encoded] as const;
  });
  return resolveEffectiveEntityRecord(created, {
    retype,
    named,
    positional: view.getPositionalMutationsForEntity(expressId) ?? [],
  }, store.schemaVersion);
}

/** The same class and root values export will write for a live filter result. */
export function effectiveFilterFields(
  store: IfcDataStore,
  view: MutablePropertyView | undefined,
  expressId: number,
): EffectiveFilterFields {
  const record = createdFilterRecord(store, view, expressId);
  if (record) {
    const value = (name: string): string | undefined =>
      positionalOptionalText(effectiveSlotValue(record, record.names.indexOf(name)));
    return { ifcType: record.type, name: value('Name'), globalId: value('GlobalId') ?? '' };
  }
  const retype = view?.getEntityTypeMutation?.(expressId)?.newType ?? view?.getTypeMutations?.().get(expressId)?.newType;
  const ifcType = retype ? normalizeIfcTypeName(retype) : store.entities.getTypeName(expressId);
  let name: string | undefined = store.entities.getNameOrUndefined(expressId);
  let globalId: string = store.entities.getGlobalId(expressId);
  if (view) {
    const namedEdits = view.getAttributeMutationsForEntity(expressId);
    const positionalEdits = view.getPositionalMutationsForEntity(expressId);
    if (retype || namedEdits.length > 0 || (positionalEdits && positionalEdits.size > 0)) {
      const slots = schemaSlotNames(ifcType, store.schemaVersion);
      if (retype && slots.length > 0) {
        if (!slots.includes('Name')) name = undefined;
        if (!slots.includes('GlobalId')) globalId = '';
      }
      for (const { name: attrName, value } of namedEdits) {
        if (slots.length > 0 && !slots.includes(attrName)) continue;
        if (attrName === 'Name') name = namedOptionalText(value);
        else if (attrName === 'GlobalId') globalId = namedOptionalText(value) ?? '';
      }
      for (const [slot, value] of positionalEdits ?? []) {
        const attrName = slots[slot];
        if (attrName === 'Name') name = positionalOptionalText(value);
        else if (attrName === 'GlobalId') globalId = positionalOptionalText(value) ?? '';
      }
    }
  }
  return { ifcType, name, globalId };
}

export function buildFilterResult(modelId: string, expressId: number, fields: EffectiveFilterFields): FilteredElement {
  return {
    modelId,
    expressId,
    ifcType: fields.ifcType,
    name: fields.name ?? '',
    globalId: fields.globalId,
  };
}

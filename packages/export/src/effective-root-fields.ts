/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared effective root-attribute resolution for IFC5 and Parquet exporters:
 * applies retype, named edits and positional edits using the model's schema
 * so both formats agree with StepExporter (#14993).
 */

import { isStepString, stepAttributeText, stepString } from '@ifc-lite/data';
import {
  effectiveSlotValue,
  getAttributeNamesAcrossSchemas,
  getAttributeNamesForSchema,
  resolveEffectiveEntityRecord,
  type EffectiveEntityRecord,
  type IfcDataStore,
} from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';

export interface RootFieldValues {
  globalId: string;
  name: string;
  description: string;
  objectType: string;
  /** True when the session explicitly edited `Name` (including clearing it). */
  nameEdited?: boolean;
}

const ROOT_STRING_FIELDS = new Set(['GlobalId', 'Name', 'Description', 'ObjectType']);

/** Text of a positional or creation-payload slot (bare STEP tokens are not text). */
export function positionalAttributeText(value: unknown): string {
  if (isStepString(value)) return value.literal;
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (trimmed === '$' || trimmed === '*' || /^#\d+$/.test(trimmed) || /^\.[A-Z0-9_]+\.$/i.test(trimmed)) return '';
  return stepAttributeText(value);
}

export type SlotLookup = (type: string) => readonly string[];

export function createSchemaSlotLookup(schemaVersion: string | undefined): SlotLookup {
  const cache = new Map<string, readonly string[]>();
  return (type: string): readonly string[] => {
    const key = type.toUpperCase();
    let slots = cache.get(key);
    if (!slots) {
      slots = getAttributeNamesForSchema(type, schemaVersion);
      cache.set(key, slots);
    }
    return slots;
  };
}

function setRootField(fields: RootFieldValues, attrName: string, text: string): void {
  if (attrName === 'GlobalId') fields.globalId = text;
  else if (attrName === 'Name') {
    fields.name = text;
    fields.nameEdited = true;
  } else if (attrName === 'Description') fields.description = text;
  else if (attrName === 'ObjectType') fields.objectType = text;
}

/** Apply live retype, named and positional edits onto a source entity's base root fields. */
export function effectiveSourceRootFields(
  id: number,
  sourceType: string,
  effectiveType: string,
  base: RootFieldValues,
  view: MutablePropertyView | null,
  slotsOf: SlotLookup,
): RootFieldValues {
  if (!view) return base;
  const namedEdits = typeof view.getAttributeMutationsForEntity === 'function'
    ? view.getAttributeMutationsForEntity(id)
    : [];
  const positionalEdits = typeof view.getPositionalMutationsForEntity === 'function'
    ? view.getPositionalMutationsForEntity(id)
    : null;
  const retyped = sourceType.toUpperCase() !== effectiveType.toUpperCase();
  if (!retyped && namedEdits.length === 0 && (!positionalEdits || positionalEdits.size === 0)) {
    return base;
  }
  const fields: RootFieldValues = { ...base };
  const slots = slotsOf(effectiveType);
  if (retyped && slots.length > 0) {
    if (!slots.includes('GlobalId')) fields.globalId = '';
    if (!slots.includes('Name')) { fields.name = ''; fields.nameEdited = true; }
    if (!slots.includes('Description')) fields.description = '';
    if (!slots.includes('ObjectType')) fields.objectType = '';
  }
  for (const { name, value } of namedEdits) {
    if (slots.length > 0 && !slots.includes(name)) continue;
    setRootField(fields, name, stepAttributeText(value));
  }
  for (const [slot, value] of positionalEdits ?? []) {
    const attrName = slots[slot];
    if (attrName) setRootField(fields, attrName, positionalAttributeText(value));
  }
  return fields;
}

/** Resolve a created entity's effective record and root text fields in the model's schema. */
export function effectiveCreatedRootRecord(
  created: { readonly expressId?: number; readonly type: string; readonly attributes: readonly unknown[] },
  expressId: number,
  view: MutablePropertyView,
  store: Pick<IfcDataStore, 'schemaVersion'>,
): { record: EffectiveEntityRecord; fields: RootFieldValues } {
  const named = (view.getAttributeMutationsForEntity(expressId) ?? []).map(({ name, value }) => {
    // Named string edits quote '#12'/'.A.'/' $ ' as text in STEP; only '$' and '*' clear.
    const encoded = ROOT_STRING_FIELDS.has(name) && value !== '$' && value !== '*'
      ? stepString(value)
      : value;
    return [name, encoded] as const;
  });
  const record = resolveEffectiveEntityRecord(
    { type: created.type, attributes: created.attributes },
    {
      retype: view.getEntityTypeMutation?.(expressId)?.newType ?? view.getTypeMutations?.().get(expressId)?.newType,
      named,
      positional: view.getPositionalMutationsForEntity(expressId) ?? [],
    },
    store.schemaVersion,
  );
  const names = record.names.length > 0 ? record.names : getAttributeNamesAcrossSchemas(record.type);
  const field = (name: string): string => positionalAttributeText(effectiveSlotValue(record, names.indexOf(name)));
  return {
    record,
    fields: {
      globalId: field('GlobalId'),
      name: field('Name'),
      description: field('Description'),
      objectType: field('ObjectType'),
      nameEdited: true,
    },
  };
}

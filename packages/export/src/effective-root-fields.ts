/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Resolve edits to Parquet entity columns using the model's schema (#14993). */

import {
  getAttributeNamesAcrossSchemas,
  getAttributeNamesForSchema,
  isKnownType,
  normalizeIfcTypeName,
  resolveEffectiveEntityRecord,
  type EffectiveEntityRecord,
  type IfcDataStore,
} from '@ifc-lite/parser';
import type { EntityTypeMutation, MutablePropertyView } from '@ifc-lite/mutations';

interface RootFieldValues {
  globalId: string;
  name: string;
  description: string;
  objectType: string;
}

const ROOT_STRING_FIELDS = new Set(['GlobalId', 'Name', 'Description', 'ObjectType']);

/** Preserves literal text markers across `resolveEffectiveEntityRecord` (which unwraps `{ literal }`). */
class SealedText {
  constructor(readonly text: string) {}
}

function isLiteralText(value: unknown): value is { literal: string } {
  return value !== null && typeof value === 'object' && 'literal' in value && typeof value.literal === 'string';
}

function sealLiteral(value: unknown): unknown {
  return isLiteralText(value) ? new SealedText(value.literal) : value;
}

/** Text of a named STRING edit (`$` clears; `*`, `#12`, `.A.`, `'A'` are text, matching `serializeStringSlot`). */
function namedAttributeText(value: string): string {
  return value === '$' ? '' : value;
}

/** Text of a positional or creation-payload slot (bare STEP tokens are not text). */
function positionalAttributeText(value: unknown): string {
  if (value instanceof SealedText) return value.text;
  if (isLiteralText(value)) return value.literal;
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (trimmed === '$' || trimmed === '*' || /^#\d+$/.test(trimmed) || /^\.[A-Z0-9_]+\.$/i.test(trimmed)) return '';
  return value;
}

export type RetypeLookup = (id: number) => EntityTypeMutation | null | undefined;

/** A null point lookup means this row was not retyped. Only older views need
 *  a snapshot, shared by the index and both entity loops for this export. */
export function createRetypeLookup(view: MutablePropertyView | null): {
  get: RetypeLookup;
  snapshot?: ReadonlyMap<number, EntityTypeMutation>;
} {
  if (typeof view?.getEntityTypeMutation === 'function') {
    return { get: view.getEntityTypeMutation.bind(view) };
  }
  const snapshot = typeof view?.getTypeMutations === 'function' ? view.getTypeMutations() : undefined;
  return { get: id => snapshot?.get(id), snapshot };
}

type SlotLookup = (type: string) => readonly string[];

/** Source IFC class before any viewer `EntityTable.setTypeOverride` (#14993). */
export function originalSourceType(
  store: Pick<IfcDataStore, 'entityIndex' | 'deferredEntityIndex'>,
  expressId: number,
  fallbackType: string,
): string {
  // @raw-entity-enumeration-ok point lookup of one source entity's original class before any EntityTable typeOverride
  const refType = store.entityIndex?.byId?.get(expressId)?.type ?? store.deferredEntityIndex?.get(expressId)?.type;
  return refType ? normalizeIfcTypeName(refType) : fallbackType;
}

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
  else if (attrName === 'Name') fields.name = text;
  else if (attrName === 'Description') fields.description = text;
  else if (attrName === 'ObjectType') fields.objectType = text;
}

function readRetypedRootField(
  record: EffectiveEntityRecord,
  attrName: 'GlobalId' | 'Name' | 'Description' | 'ObjectType',
  fallbackPredefined: string | null | undefined,
): string {
  const names = record.names.length > 0 ? record.names : getAttributeNamesAcrossSchemas(record.type);
  const index = names.indexOf(attrName);
  if (index < 0) return '';
  const raw = record.attributes[index];
  if (attrName === 'ObjectType' && fallbackPredefined && raw === fallbackPredefined) {
    return fallbackPredefined;
  }
  return positionalAttributeText(raw);
}

/** Apply live retype, named and positional edits onto a source entity's base root fields. */
export function effectiveSourceRootFields(
  id: number,
  sourceType: string,
  effectiveType: string,
  base: RootFieldValues,
  view: MutablePropertyView,
  retypeMutation: EntityTypeMutation | null | undefined,
  slotsOf: SlotLookup,
  schemaVersion?: string,
): RootFieldValues {
  const namedEdits = typeof view.getAttributeMutationsForEntity === 'function'
    ? view.getAttributeMutationsForEntity(id)
    : [];
  const positionalEdits = typeof view.getPositionalMutationsForEntity === 'function'
    ? view.getPositionalMutationsForEntity(id)
    : null;
  const retyped = Boolean(retypeMutation) || sourceType.toUpperCase() !== effectiveType.toUpperCase();
  if (!retyped && namedEdits.length === 0 && (!positionalEdits || positionalEdits.size === 0)) {
    return base;
  }
  const fields: RootFieldValues = { ...base };
  const slots = slotsOf(effectiveType);
  if (retyped) {
    const sourceSlots = slotsOf(sourceType);
    const sourceKnown = sourceSlots.length > 0 || isKnownType(sourceType);
    const targetKnown = slots.length > 0 || isKnownType(effectiveType);
    if (sourceKnown && targetKnown) {
      const sourceAttrs: unknown[] = new Array(sourceSlots.length).fill(null);
      const put = (attrName: string, val: string): void => {
        const idx = sourceSlots.indexOf(attrName);
        if (idx >= 0 && val) sourceAttrs[idx] = new SealedText(val);
      };
      put('GlobalId', base.globalId);
      put('Name', base.name);
      put('Description', base.description);
      put('ObjectType', base.objectType);
      const resolved = resolveEffectiveEntityRecord(
        { type: sourceType, attributes: sourceAttrs },
        {
          retype: retypeMutation?.newType ?? effectiveType,
          predefinedType: retypeMutation?.predefinedType,
          named: [],
          positional: [],
        },
        schemaVersion,
      );
      fields.globalId = readRetypedRootField(resolved, 'GlobalId', retypeMutation?.predefinedType);
      fields.name = readRetypedRootField(resolved, 'Name', retypeMutation?.predefinedType);
      fields.description = readRetypedRootField(resolved, 'Description', retypeMutation?.predefinedType);
      fields.objectType = readRetypedRootField(resolved, 'ObjectType', retypeMutation?.predefinedType);
    }
  }
  for (const { name, value } of namedEdits) {
    if (slots.length > 0 && !slots.includes(name)) continue;
    setRootField(fields, name, namedAttributeText(value));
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
  retypeMutation: EntityTypeMutation | null | undefined,
  store: Pick<IfcDataStore, 'schemaVersion'>,
): { record: EffectiveEntityRecord; fields: RootFieldValues } {
  const namedMutations = view.getAttributeMutationsForEntity(expressId) ?? [];
  const positionalMutations = view.getPositionalMutationsForEntity(expressId);
  const named = namedMutations.map(({ name, value }) => {
    // Named string edits quote '#12'/'.A.'/'*'/'A' as text in STEP; only '$' clears (#15046).
    const encoded = ROOT_STRING_FIELDS.has(name) && value !== '$'
      ? new SealedText(value)
      : value;
    return [name, encoded] as const;
  });
  const positional = [...(positionalMutations ?? [])]
    .map(([slot, value]) => [slot, sealLiteral(value)] as const);
  const record = resolveEffectiveEntityRecord(
    { type: created.type, attributes: created.attributes.map(sealLiteral) },
    {
      retype: retypeMutation?.newType,
      predefinedType: retypeMutation?.predefinedType,
      named,
      positional,
    },
    store.schemaVersion,
  );
  const names = record.names.length > 0 ? record.names : getAttributeNamesAcrossSchemas(record.type);
  const objectTypeIdx = names.indexOf('ObjectType');
  const objectTypeEdited = namedMutations.some(({ name }) => name === 'ObjectType')
    || (objectTypeIdx >= 0 && Boolean(positionalMutations?.has(objectTypeIdx)));
  const field = (name: 'GlobalId' | 'Name' | 'Description' | 'ObjectType'): string =>
    readRetypedRootField(record, name, objectTypeEdited ? undefined : retypeMutation?.predefinedType);
  return {
    record,
    fields: {
      globalId: field('GlobalId'),
      name: field('Name'),
      description: field('Description'),
      objectType: field('ObjectType'),
    },
  };
}

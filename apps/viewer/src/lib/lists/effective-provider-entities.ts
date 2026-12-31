/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { IfcTypeEnum, IfcTypeEnumFromString, exactTypeName, recordSchemaOf, type QuantitySet } from '@ifc-lite/data';
import { iterateEffectiveEntityIds, namedEditsAfterClassChange, type MutablePropertyView } from '@ifc-lite/mutations';
import {
  effectiveMetadataRecord,
  extractQuantitiesOnDemand,
  getAttributeNamesForSchema,
  isQueryableObjectType,
  normalizeIfcTypeName,
  resolveEffectiveEntityRecord,
  type EffectiveEntityRecord,
  type IfcDataStore,
} from '@ifc-lite/parser';

/** Snapshot one provider's live membership. The viewer rebuilds providers on mutationVersion. */
export function effectiveListEntitySets(store: IfcDataStore, view: MutablePropertyView) {
  const byType = new Map<IfcTypeEnum, number[]>();
  const selectable: number[] = [];
  for (const row of iterateEffectiveEntityIds(store, view, undefined, store.entities.expressId)) {
    const type = IfcTypeEnumFromString(row.type);
    const bucket = byType.get(type);
    if (bucket) bucket.push(row.expressId);
    else byType.set(type, [row.expressId]);
    if (isQueryableObjectType(row.type)
      && (row.overlayCreated || store.entities.hasGeometry(row.expressId))) {
      selectable.push(row.expressId);
    }
  }
  return { byType, selectable };
}

function textValue(value: unknown): string {
  if (value && typeof value === 'object' && 'literal' in value && typeof value.literal === 'string') return value.literal;
  if (typeof value === 'string') {
    if (value === '$' || value === '*') return '';
    const trimmed = value.trim();
    return trimmed.startsWith("'") && trimmed.endsWith("'")
      ? trimmed.slice(1, -1).replace(/''/g, "'") : value;
  }
  if (value && typeof value === 'object' && 'typed' in value) {
    const typed = value.typed;
    if (typed && typeof typed === 'object' && 'value' in typed) return textValue(typed.value);
  }
  return '';
}

/** The text of a record's attribute; `PredefinedType` as the symbol without its dots, as a source row shows it. */
function recordText(record: EffectiveEntityRecord, name: string): string {
  const index = record.names.indexOf(name);
  const text = index >= 0 ? textValue(record.attributes[index]) : '';
  return name === 'PredefinedType' ? text.trim().replace(/^\.|\.$/g, '').toUpperCase() : text;
}

/** Read an IFC string attribute as the pending STEP export would write it. */
export function effectiveListStringAttribute(
  store: IfcDataStore,
  view: MutablePropertyView | undefined,
  expressId: number,
  name: string,
  base: () => string,
): string {
  if (!view) return base();
  const created = view.getNewEntity(expressId);
  const typeEdit = view.getEntityTypeMutation(expressId);
  const retype = typeEdit?.newType;
  const named = view.getAttributeMutationsForEntity(expressId);
  const positional = view.getPositionalMutationsForEntity(expressId);
  const recordSchema = recordSchemaOf(store);
  if (created) {
    const record = resolveEffectiveEntityRecord(created, {
      retype,
      predefinedType: typeEdit?.predefinedType,
      named: named.map(({ name: key, value }) => [key, value] as const),
      positional: positional ?? [],
    }, recordSchema);
    return recordText(record, name);
  }
  // The class decides which choice the saved file has (#15380). A store without source has no record to check.
  if (retype && name === 'PredefinedType' && store.source?.length) {
    const record = effectiveMetadataRecord(store, expressId, view);
    if (record) return recordText(record, name);
  }
  if (!retype && named.length === 0 && !positional?.size) return base();
  const type = retype ?? store.entities.getTypeName(expressId);
  const names = getAttributeNamesForSchema(type, recordSchema);
  const index = names.indexOf(name);
  if (index < 0) return '';
  if (positional?.has(index)) return textValue(positional.get(index));
  const edit = namedEditsAfterClassChange(named, typeEdit, recordSchema).find((entry) => entry.name === name);
  return edit ? textValue(edit.value) : base();
}

export function effectiveListTypeName(store: IfcDataStore, view: MutablePropertyView | undefined, expressId: number): string {
  if (view?.isDeleted(expressId)) return '';
  const type = view?.getEntityTypeMutation(expressId)?.newType
    ?? view?.getNewEntity(expressId)?.type
    ?? exactTypeName(store.entities, expressId);
  return type ? normalizeIfcTypeName(type) : '';
}

/** Apply occurrence edits over the view's base or the model's source sets. */
export function effectiveOccurrenceQuantitySets(store: IfcDataStore, entityId: number, view: MutablePropertyView): QuantitySet[] {
  if (view.isDeleted(entityId)) return [];
  return view.getQuantitiesForEntity(entityId,
    view.hasQuantityBase() ? undefined : (baseId) => extractQuantitiesOnDemand(store, baseId));
}

/** Apply type edits with the type-specific source sets as the quantity base. */
export function effectiveTypeQuantitySets(base: QuantitySet[], typeId: number, view: MutablePropertyView | undefined): QuantitySet[] {
  return view?.hasChanges(typeId) ? view.getQuantitiesForEntity(typeId, () => base) : base;
}

function numberValue(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return value.trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : null;
  if (value && typeof value === 'object' && 'typed' in value) {
    const typed = value.typed;
    if (typed && typeof typed === 'object' && 'value' in typed) return numberValue(typed.value);
  }
  return null;
}

/** A numeric IFC attribute as the pending STEP export would write it, or null when unset or not a number. */
export function effectiveListNumberAttribute(store: IfcDataStore, view: MutablePropertyView | undefined, expressId: number, name: string): number | null {
  const record = effectiveMetadataRecord(store, expressId, view);
  const index = record ? record.names.indexOf(name) : -1;
  return record && index >= 0 ? numberValue(record.attributes[index]) : null;
}

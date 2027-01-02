/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  resolvePredefinedTypeChoice,
  resolveSchemaEntityAttributeNames,
  IFC_ENTITY_NAMES, IfcTypeEnumToString, iterateEffectiveEntities, type IfcTypeEnum,
} from '@ifc-lite/data';
import type { MutablePropertyView, NewEntity } from '@ifc-lite/mutations';
import type { IfcxSchema } from './types.js';
import type { IfcxExportData } from './writer.js';

export interface WriterEntity {
  expressId: number;
  typeName?: string;
  globalId: string;
  name: string;
  description: string;
  predefinedType?: string;
  classLabel?: { name: 'ObjectType' | 'ElementType'; value: string };
}

// Creation payloads and positional edits use STEP tokens. A literal marker
// forces text even for a token, and apostrophes in input text are data.
function slotText(value: unknown): string {
  if (value && typeof value === 'object' && 'literal' in value && typeof value.literal === 'string') return value.literal;
  if (typeof value !== 'string') return '';
  const token = value.trim();
  if (token === '$' || token === '*' || /^#\d+$/.test(token) || /^\.[A-Z0-9_]+\.$/i.test(token)) return '';
  return value;
}

function applyAttributes(
  row: WriterEntity,
  type: string,
  view: MutablePropertyView,
  created: NewEntity | null | undefined,
  schemaVersion: IfcxExportData['schemaVersion'],
  warnings?: string[],
): void {
  const id = row.expressId;
  // StoreEditor binds the model's schema to the view. Older unbound views
  // have no model layout, so keep the writer's IFC4-first default for them.
  const slots = view.getAttributeSlotNames?.(id) ?? resolveSchemaEntityAttributeNames(type, schemaVersion ?? 'IFC4');
  const named = view.getAttributeMutationsForEntity?.(id);
  const positional = view.getPositionalMutationsForEntity?.(id);
  const typeMut = view.getEntityTypeMutation?.(id);
  const read = (field: 'GlobalId' | 'Name' | 'Description', original: string): string => {
    const slot = slots?.indexOf(field) ?? -1;
    if (slot >= 0 && positional?.has(slot)) return slotText(positional.get(slot));
    // For named STRING edits only a bare dollar clears the value.
    const edit = named?.find(change => change.name === field);
    if (edit && (!slots || slot >= 0)) return edit.value === '$' ? '' : edit.value;
    if (!created) return original;
    return slot < 0 ? '' : slotText(created.attributes[slot]);
  };
  row.globalId = read('GlobalId', row.globalId);
  row.name = read('Name', row.name);
  row.description = read('Description', row.description);
  // An explicit label edit wins over the free text of a class choice, as in STEP (#15380).
  const classLabel = (name: 'ObjectType' | 'ElementType', label: string): string | undefined => {
    const slot = slots?.indexOf(name) ?? -1;
    if (slot >= 0 && positional?.has(slot)) return slotText(positional.get(slot)) || undefined;
    const edit = named?.find(change => change.name === name);
    if (!edit) return label;
    return edit.value === '$' ? undefined : edit.value || undefined;
  };
  const predefinedSlot = slots?.indexOf('PredefinedType') ?? -1;
  // In the order STEP tries them: a refused value leaves the choice to the next one.
  const edits: Array<{ raw: string | null; kind: 'class' | 'named' | 'positional' | 'source' }> = [];
  if (predefinedSlot >= 0 && positional?.has(predefinedSlot)) {
    const val = positional.get(predefinedSlot);
    edits.push({ raw: val === null || val === undefined ? null : typeof val === 'string' ? val : JSON.stringify(val), kind: 'positional' });
  }
  const edit = named?.find(change => change.name === 'PredefinedType');
  if (typeMut?.predefinedType) edits.push({ raw: typeMut.predefinedType, kind: 'class' });
  else if (edit) edits.push({ raw: edit.value, kind: 'named' });
  const authored = created && predefinedSlot >= 0
    ? created.attributes[resolveSchemaEntityAttributeNames(created.type, schemaVersion ?? 'IFC4')?.indexOf('PredefinedType') ?? -1] : undefined;
  if (typeof authored === 'string') edits.push({ raw: authored, kind: 'source' });
  for (const { raw, kind } of edits) {
    const res = resolvePredefinedTypeChoice(type, raw, kind, schemaVersion);
    if (res.warning) {
      warnings?.push(`entity #${id}: attribute PredefinedType not written - ${res.warning}`);
      continue;
    }
    if (res.predefinedType) row.predefinedType = res.predefinedType;
    const name = res.objectTypeAttribute;
    if (name && res.objectType !== undefined) {
      const value = classLabel(name, res.objectType);
      if (value !== undefined) row.classLabel = { name, value };
    }
    break;
  }
}

/** Inline schemas of the root attributes that the imported `prop@v5a.ifcx` does not declare, as in the IFC5 export (#15115, #15380). */
export function rootAttributeSchemas(rows: readonly WriterEntity[]): Record<string, IfcxSchema> {
  const declare = (name: string): Record<string, IfcxSchema> =>
    ({ [`bsi::ifc::prop::${name}`]: { value: { dataType: 'String', optional: true } } });
  return {
    ...(rows.some(row => row.predefinedType !== undefined) && declare('PredefinedType')),
    ...(rows.some(row => row.classLabel?.name === 'ObjectType') && declare('ObjectType')),
    ...(rows.some(row => row.classLabel?.name === 'ElementType') && declare('ElementType')),
  };
}

/** One IFCX writer domain: source rows plus the live overlay's creates, minus tombstones. */
export function writerEntities(data: IfcxExportData, applyMutations: boolean, warnings?: string[]): WriterEntity[] {
  const { entities, strings } = data;
  // Older integrations supply property-only view shims. They still edit
  // properties, but have no entity-membership API to apply here.
  const view: MutablePropertyView | null = applyMutations
    && data.mutationView
    && typeof data.mutationView.getNewEntities === 'function'
    && typeof data.mutationView.isDeleted === 'function'
      ? data.mutationView : null;
  const sourceIds: number[] = [];
  const sourceRows = new Map<number, number>();
  const byId = new Map<number, { type: string }>();
  const sourceClasses = new Map<number, string | undefined>();
  // @raw-entity-enumeration-ok map columnar source rows for the canonical effective iterator below; only that iterator selects emitted ids
  for (let i = 0; i < entities.count; i++) {
    const id = entities.expressId[i];
    // A row the reader derived (a material from a class-less node) is not in the file: it is not written.
    if (data.derivedEntities?.added.has(id)) continue;
    const fromTable = data.derivedEntities?.retyped.get(id) ?? entities.getTypeName?.(id);
    const resolved = fromTable && fromTable !== 'Unknown'
      ? fromTable : IfcTypeEnumToString(entities.typeEnum[i] as IfcTypeEnum);
    const type = resolved === 'Unknown' ? undefined : resolved;
    sourceIds.push(id);
    sourceRows.set(id, i);
    sourceClasses.set(id, type);
    // The canonical iterator excludes its Unknown sentinel. IFCX has always
    // kept such a source node without a class, so use a private domain token.
    byId.set(id, { type: type ?? 'IFCUNCLASSIFIED' });
  }

  // Avoid looking up layouts or allocating mutation lists for untouched rows.
  const editedIds = view?.getAttributeOverrideEntityIds?.();
  const edited = editedIds && new Set(editedIds);
  const result: WriterEntity[] = [];
  for (const entity of iterateEffectiveEntities({ entityIndex: { byType: new Map(), byId } }, view, undefined, sourceIds)) {
    const row = sourceRows.get(entity.expressId);
    const created = entity.overlayCreated ? view?.getNewEntity(entity.expressId) : null;
    const typeName = entity.type === 'IFCUNCLASSIFIED'
      ? undefined
      : IFC_ENTITY_NAMES[entity.type]
        ?? created?.type
        ?? (row !== undefined ? sourceClasses.get(entity.expressId) : undefined)
        ?? entity.type;
    const output: WriterEntity = {
      expressId: entity.expressId,
      typeName,
      globalId: row === undefined ? '' : strings?.get(entities.globalId[row]) ?? '',
      name: row === undefined ? '' : strings?.get(entities.name[row]) ?? '',
      description: row === undefined ? '' : strings?.get(entities.description[row]) ?? '',
    };
    if (view && (created || !edited || edited.has(entity.expressId))) {
      applyAttributes(output, entity.type, view, created, data.schemaVersion, warnings);
    }
    result.push(output);
  }
  return result;
}

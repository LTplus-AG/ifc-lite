/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  resolveSchemaEntityAttributeNames,
  IFC_ENTITY_NAMES, IfcTypeEnumToString, iterateEffectiveEntities, type IfcTypeEnum,
} from '@ifc-lite/data';
import type { MutablePropertyView, NewEntity } from '@ifc-lite/mutations';
import type { IfcxExportData } from './writer.js';

export interface WriterEntity {
  expressId: number;
  typeName?: string;
  globalId: string;
  name: string;
  description: string;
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
): void {
  const id = row.expressId;
  // StoreEditor binds the model's schema to the view. Older unbound views
  // have no model layout, so keep the writer's IFC4-first default for them.
  const slots = view.getAttributeSlotNames?.(id) ?? resolveSchemaEntityAttributeNames(type, 'IFC4');
  const named = view.getAttributeMutationsForEntity?.(id);
  const positional = view.getPositionalMutationsForEntity?.(id);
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
}

/** One IFCX writer domain: source rows plus the live overlay's creates, minus tombstones. */
export function writerEntities(data: IfcxExportData, applyMutations: boolean): WriterEntity[] {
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
      applyAttributes(output, entity.type, view, created);
    }
    result.push(output);
  }
  return result;
}

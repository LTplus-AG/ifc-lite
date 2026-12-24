/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The IFC5 writer's columnar source domain, with live entity edits folded in. */
import { IfcTypeEnumToString, iterateEffectiveEntities, type IfcTypeEnum } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import {
  createSchemaSlotLookup,
  effectiveCreatedRootRecord,
  effectiveSourceRootFields,
} from './effective-root-fields.js';

export interface Ifc5EntityRow {
  expressId: number;
  type: string;
  globalId: string;
  name: string;
  description: string;
  /** True when the session authored or edited `Name` (suppresses stale spatial-tree name fallback). */
  nameEdited?: boolean;
}

/**
 * Preserve the parsed EntityTable as the source domain: it intentionally omits
 * low-level geometry atoms. The shared iterator adds live creates and removes
 * tombstones while applying retypes to both halves of the domain.
 */
export function ifc5EntityRows(store: IfcDataStore, mutationView: MutablePropertyView | null, applyMutations: boolean): Ifc5EntityRow[] {
  const { entities, strings } = store;
  // Older integrations can supply property-only view shims. Keep their
  // property reads in the exporter, while treating membership as source-only.
  const view = applyMutations && mutationView
    && typeof mutationView.getNewEntities === 'function'
    && typeof mutationView.getNewEntity === 'function'
    && typeof mutationView.isDeleted === 'function'
      ? mutationView : null;
  const slotsOf = createSchemaSlotLookup(store.schemaVersion);
  const sourceIds: number[] = [];
  const sourceRows = new Map<number, number>();
  const byId = new Map<number, { type: string }>();
  // @raw-entity-enumeration-ok map the columnar source domain for the canonical effective iterator below
  for (let i = 0; i < entities.count; i++) {
    const id = entities.expressId[i];
    // Written as the file states it: a derived row (a material from a class-less node) is not written, and a
    // reclassified one (a window type the file calls IfcWindow) keeps the file's class.
    if (store.derivedEntities?.added.has(id)) continue;
    const fromEnum = IfcTypeEnumToString(entities.typeEnum[i] as IfcTypeEnum);
    const type = store.derivedEntities?.retyped.get(id) ?? (fromEnum !== 'Unknown' ? fromEnum : entities.getTypeName(id));
    sourceIds.push(id);
    sourceRows.set(id, i);
    byId.set(id, { type: type === 'Unknown' ? 'IFCUNCLASSIFIED' : type });
  }

  const result: Ifc5EntityRow[] = [];
  for (const entity of iterateEffectiveEntities({ entityIndex: { byType: new Map(), byId } }, view, undefined, sourceIds)) {
    const row = sourceRows.get(entity.expressId);
    if (row !== undefined) {
      const sourceType = byId.get(entity.expressId)?.type ?? entity.type;
      const fields = effectiveSourceRootFields(entity.expressId, sourceType, entity.type, {
        globalId: strings.get(entities.globalId[row]) || '',
        name: strings.get(entities.name[row]) || '',
        description: strings.get(entities.description[row]) || '',
        objectType: strings.get(entities.objectType[row]) || '',
      }, view, slotsOf);
      result.push({
        expressId: entity.expressId,
        type: entity.type,
        globalId: fields.globalId,
        name: fields.name,
        description: fields.description,
        ...(fields.nameEdited ? { nameEdited: true } : {}),
      });
      continue;
    }
    const created = view?.readNewEntity?.(entity.expressId) ?? view?.getNewEntity(entity.expressId);
    if (!created || !view) continue;
    const { fields } = effectiveCreatedRootRecord(created, entity.expressId, view, store);
    result.push({
      expressId: entity.expressId,
      type: entity.type,
      globalId: fields.globalId,
      name: fields.name,
      description: fields.description,
      nameEdited: true,
    });
  }
  return result;
}

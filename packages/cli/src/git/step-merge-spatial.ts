/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Spatial, void/fill, association, and deletion-scrubbing helpers for STEP
 * three-way merge materialization.
 */

import { deterministicGlobalId } from '@ifc-lite/parser';
import {
  formatRefList,
  parseStepRecordSlots,
  slotRefId,
  slotRefList,
  type MutableStepRecord,
} from './step-graph.js';
import type { StepMutationWorkspace } from './step-merge-relations.js';
import type { FeatureRelType, SpatialRelType } from './step-merge-state.js';

function ownerHistorySlot(ws: StepMutationWorkspace): string {
  return ws.primaryOwnerHistoryId !== null ? `#${ws.primaryOwnerHistoryId}` : '$';
}

/** Detach `entityId` from every `relType` relation (copy-on-write), dropping any that become empty. */
export function detachFromEntityListRel(
  ws: StepMutationWorkspace,
  entityId: number,
  relType: string,
  predicate?: (record: MutableStepRecord, slots: readonly string[]) => boolean,
): void {
  for (const [relId, record] of [...ws.records.entries()]) {
    if (record.type !== relType) continue;
    const slots = parseStepRecordSlots(record);
    if (slots.length < 6) continue;
    if (predicate && !predicate(record, slots)) continue;
    const list = slotRefList(slots[4]);
    if (!list || !list.includes(entityId)) continue;
    const kept = list.filter((id) => id !== entityId);
    if (kept.length === 0) ws.records.delete(relId);
    else {
      slots[4] = formatRefList(kept);
      record.body = slots.join(',');
    }
  }
}

/**
 * Add a six-attribute association/definition relation linking `entityId` to `targetId`.
 *
 * A type object may have only one `IfcRelDefinesByType` (`IfcTypeObject.Types`
 * is `SET [0:1]`), so an existing one takes the entity into its `RelatedObjects`.
 */
export function attachSimpleRel(
  ws: StepMutationWorkspace,
  relType: 'IFCRELDEFINESBYTYPE' | 'IFCRELASSOCIATESMATERIAL' | 'IFCRELASSOCIATESCLASSIFICATION',
  entityId: number,
  targetId: number,
  seedTag: string,
): void {
  if (relType === 'IFCRELDEFINESBYTYPE') {
    for (const record of ws.records.values()) {
      if (record.type !== relType) continue;
      const slots = parseStepRecordSlots(record);
      if (slots.length < 6 || slotRefId(slots[5]) !== targetId) continue;
      const related = slotRefList(slots[4]);
      if (!related) continue;
      if (!related.includes(entityId)) {
        slots[4] = formatRefList([...related, entityId]);
        record.body = slots.join(',');
      }
      return;
    }
  }
  const relId = ws.allocateId();
  const guid = deterministicGlobalId(`git-merge:${relType}:${seedTag}:${relId}`);
  ws.records.set(relId, {
    id: relId,
    type: relType,
    body: `'${guid}',${ownerHistorySlot(ws)},$,$,(#${entityId}),#${targetId}`,
  });
}

/** Rewire an entity's spatial container/aggregation parent cleanly. */
export function setSpatialParent(
  ws: StepMutationWorkspace,
  childId: number,
  parentId: number | null,
  relType: SpatialRelType,
  seedTag: string,
): void {
  for (const [relId, record] of [...ws.records.entries()]) {
    if (
      record.type !== 'IFCRELCONTAINEDINSPATIALSTRUCTURE' &&
      record.type !== 'IFCRELAGGREGATES' &&
      record.type !== 'IFCRELNESTS'
    ) {
      continue;
    }
    const slots = parseStepRecordSlots(record);
    if (slots.length < 6) continue;
    const listIdx = record.type === 'IFCRELCONTAINEDINSPATIALSTRUCTURE' ? 4 : 5;
    const children = slotRefList(slots[listIdx]);
    if (!children || !children.includes(childId)) continue;
    const kept = children.filter((id) => id !== childId);
    if (kept.length === 0) ws.records.delete(relId);
    else {
      slots[listIdx] = formatRefList(kept);
      record.body = slots.join(',');
    }
  }

  if (parentId === null) return;

  const parentSlotIdx = relType === 'IFCRELCONTAINEDINSPATIALSTRUCTURE' ? 5 : 4;
  const childSlotIdx = relType === 'IFCRELCONTAINEDINSPATIALSTRUCTURE' ? 4 : 5;
  for (const record of ws.records.values()) {
    if (record.type !== relType) continue;
    const slots = parseStepRecordSlots(record);
    if (slots.length < 6) continue;
    if (slotRefId(slots[parentSlotIdx]) !== parentId) continue;
    const children = slotRefList(slots[childSlotIdx]);
    if (!children) continue;
    if (!children.includes(childId)) {
      slots[childSlotIdx] = formatRefList([...children, childId]);
      record.body = slots.join(',');
    }
    return;
  }

  const relId = ws.allocateId();
  const guid = deterministicGlobalId(`git-merge:spatial:${seedTag}:${relId}`);
  const body = relType === 'IFCRELCONTAINEDINSPATIALSTRUCTURE'
    ? `'${guid}',${ownerHistorySlot(ws)},$,$,(#${childId}),#${parentId}`
    : `'${guid}',${ownerHistorySlot(ws)},$,$,#${parentId},(#${childId})`;
  ws.records.set(relId, { id: relId, type: relType, body });
}

/** Update or clear the relation linking `hostId` to an opening or projection. */
export function setFeatureHost(
  ws: StepMutationWorkspace,
  relType: FeatureRelType,
  featureId: number,
  hostId: number | null,
  seedTag: string,
): void {
  for (const [relId, record] of [...ws.records.entries()]) {
    if (record.type !== relType) continue;
    const slots = parseStepRecordSlots(record);
    if (slots.length >= 6 && slotRefId(slots[5]) === featureId) ws.records.delete(relId);
  }
  if (hostId === null) return;
  const relId = ws.allocateId();
  const role = relType === 'IFCRELVOIDSELEMENT' ? 'voids' : 'projects';
  const guid = deterministicGlobalId(`git-merge:${role}:${seedTag}:${relId}`);
  ws.records.set(relId, {
    id: relId,
    type: relType,
    body: `'${guid}',${ownerHistorySlot(ws)},$,$,#${hostId},#${featureId}`,
  });
}

/** Update or clear an `IFCRELFILLSELEMENT` linking `openingId` -> `fillerId`. */
export function setFillOpening(
  ws: StepMutationWorkspace,
  fillerId: number,
  openingId: number | null,
  seedTag: string,
): void {
  for (const [relId, record] of [...ws.records.entries()]) {
    if (record.type !== 'IFCRELFILLSELEMENT') continue;
    const slots = parseStepRecordSlots(record);
    if (slots.length >= 6 && slotRefId(slots[5]) === fillerId) ws.records.delete(relId);
  }
  if (openingId === null) return;
  const relId = ws.allocateId();
  const guid = deterministicGlobalId(`git-merge:fills:${seedTag}:${relId}`);
  ws.records.set(relId, {
    id: relId,
    type: 'IFCRELFILLSELEMENT',
    body: `'${guid}',${ownerHistorySlot(ws)},$,$,#${openingId},#${fillerId}`,
  });
}

/** Remove deleted entity IDs from every `IFCREL*` record, dropping empty or broken relations. */
export function scrubDeletedFromRelations(
  records: Map<number, MutableStepRecord>,
  deletedIds: ReadonlySet<number>,
): void {
  if (deletedIds.size === 0) return;
  for (const [relId, record] of [...records.entries()]) {
    if (!record.type.startsWith('IFCREL')) continue;
    const slots = parseStepRecordSlots(record);
    let dropRel = false;
    let changed = false;
    for (let i = 2; i < slots.length; i++) {
      const single = slotRefId(slots[i]);
      if (single !== null) {
        if (deletedIds.has(single)) {
          dropRel = true;
          break;
        }
        continue;
      }
      const list = slotRefList(slots[i]);
      if (list !== null) {
        const kept = list.filter((id) => !deletedIds.has(id));
        if (kept.length !== list.length) {
          if (kept.length === 0) {
            dropRel = true;
            break;
          }
          slots[i] = formatRefList(kept);
          changed = true;
        }
      }
    }
    if (dropRel) records.delete(relId);
    else if (changed) record.body = slots.join(',');
  }
}

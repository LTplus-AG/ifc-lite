/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Copy-on-write STEP relationship and property/quantity-set mutation helpers
 * used while materializing a three-way `MergePlan` into valid STEP records.
 *
 * Copy-on-write invariant: whenever an `IfcPropertySet`, `IfcElementQuantity`,
 * or `IfcRel*` record is shared by multiple entities, editing one entity splits
 * off a dedicated copy for that entity first so untouched sibling entities
 * stay completely unchanged.
 */

import { encodeIfcString } from '@ifc-lite/encoding';
import { deterministicGlobalId, getAttributeNamesAcrossSchemas } from '@ifc-lite/parser';
import {
  decodeSlotString,
  formatRefList,
  parseStepRecordSlots,
  slotRefList,
  type MutableStepRecord,
} from './step-graph.js';
import { parsePropertyDefinitionTargets, type SetHeaderHandle } from './step-merge-state.js';

export interface StepMutationWorkspace {
  readonly records: Map<number, MutableStepRecord>;
  readonly primaryOwnerHistoryId: number | null;
  allocateId(): number;
  copyFromTheirs(theirsRootId: number, freshRoot?: boolean): number;
}

function stepStringLiteral(value: string): string {
  return `'${encodeIfcString(value).replace(/'/g, "''")}'`;
}

function ownerHistorySlot(ws: StepMutationWorkspace): string {
  return ws.primaryOwnerHistoryId !== null ? `#${ws.primaryOwnerHistoryId}` : '$';
}

function updateRecordSlots(record: MutableStepRecord, mutate: (slots: string[]) => boolean): boolean {
  const slots = parseStepRecordSlots(record);
  if (!mutate(slots)) return false;
  record.body = slots.join(',');
  return true;
}

/** Replace one positional attribute slot on a STEP record by schema attribute name or `Slot<N>`. */
export function setRecordAttributeSlot(
  record: MutableStepRecord,
  ifcType: string,
  attrName: string,
  rawToken: string,
): boolean {
  const slotMatch = /^Slot(\d+)$/.exec(attrName);
  const index = slotMatch ? Number(slotMatch[1]) : getAttributeNamesAcrossSchemas(ifcType).indexOf(attrName);
  if (index < 0) return false;
  return updateRecordSlots(record, (slots) => {
    if (index >= slots.length) return false;
    slots[index] = rawToken;
    return true;
  });
}

function findPropertySetRelForEntity(
  ws: StepMutationWorkspace,
  entityId: number,
  setType: 'IFCPROPERTYSET' | 'IFCELEMENTQUANTITY',
  setName: string,
): { relId: number; setId: number; relatedIds: number[]; defIds: number[] } | null {
  for (const record of ws.records.values()) {
    if (record.type !== 'IFCRELDEFINESBYPROPERTIES') continue;
    const slots = parseStepRecordSlots(record);
    if (slots.length < 6) continue;
    const relatedIds = slotRefList(slots[4]);
    if (!relatedIds || !relatedIds.includes(entityId)) continue;
    const defIds = parsePropertyDefinitionTargets(slots[5]);
    for (const defId of defIds) {
      const defRec = ws.records.get(defId);
      if (!defRec || defRec.type !== setType) continue;
      const defSlots = parseStepRecordSlots(defRec);
      if (decodeSlotString(defSlots[2] ?? '') === setName) {
        return { relId: record.id, setId: defId, relatedIds, defIds };
      }
    }
  }
  return null;
}

/**
 * Count every owner referencing `setId` across both `IFCRELDEFINESBYPROPERTIES`
 * relations and `IfcTypeObject.HasPropertySets` slots, so copy-on-write triggers
 * whenever a set is shared between instances, between types, or across both.
 */
export function countSetOwners(ws: StepMutationWorkspace, setId: number): number {
  let owners = 0;
  for (const record of ws.records.values()) {
    if (record.type === 'IFCRELDEFINESBYPROPERTIES') {
      const slots = parseStepRecordSlots(record);
      if (slots.length >= 6 && parsePropertyDefinitionTargets(slots[5]).includes(setId)) {
        const related = slotRefList(slots[4]);
        owners += related && related.length > 0 ? related.length : 1;
      }
      continue;
    }
    const hasPsetsIdx = getAttributeNamesAcrossSchemas(record.type).indexOf('HasPropertySets');
    if (hasPsetsIdx < 0) continue;
    const slots = parseStepRecordSlots(record);
    if (hasPsetsIdx < slots.length && (slotRefList(slots[hasPsetsIdx]) ?? []).includes(setId)) {
      owners += 1;
    }
  }
  return owners;
}

export function formatDefSlot(defIds: readonly number[]): string {
  return defIds.length === 1 ? `#${defIds[0]}` : `IFCPROPERTYSETDEFINITIONSET(${formatRefList(defIds)})`;
}

/** Clone a shared type-owned property/quantity set before mutating it so sibling types/instances stay untouched. */
function isolateTypeOwnedSet(
  ws: StepMutationWorkspace,
  typeRecord: MutableStepRecord,
  found: { attrIndex: number; psetIds: number[]; setId: number },
  seedTag: string,
): number {
  if (countSetOwners(ws, found.setId) <= 1) return found.setId;
  const sourceSet = ws.records.get(found.setId)!;
  const setSlots = parseStepRecordSlots(sourceSet);
  const clonedSetId = ws.allocateId();
  setSlots[0] = `'${deterministicGlobalId(`git-merge:cow-type-set:${seedTag}:${clonedSetId}`)}'`;
  ws.records.set(clonedSetId, { id: clonedSetId, type: sourceSet.type, body: setSlots.join(',') });
  if (found.attrIndex >= 0) {
    const replaced = found.psetIds.map((id) => (id === found.setId ? clonedSetId : id));
    updateRecordSlots(typeRecord, (slots) => {
      if (found.attrIndex >= slots.length) return false;
      slots[found.attrIndex] = formatRefList(replaced);
      return true;
    });
  }
  return clonedSetId;
}

/** Detach one `entityId` from a shared `IFCRELDEFINESBYPROPERTIES` and clone the set so edits stay isolated. */
function isolatePropertySetForEntity(
  ws: StepMutationWorkspace,
  entityId: number,
  match: { relId: number; setId: number; relatedIds: number[]; defIds: number[] },
  seedTag: string,
): { relId: number; setId: number } {
  const sharedByObjects = match.relatedIds.length > 1;
  const sharedAcrossOwners = countSetOwners(ws, match.setId) > 1;
  if (!sharedByObjects && !sharedAcrossOwners) return { relId: match.relId, setId: match.setId };

  const sourceSet = ws.records.get(match.setId)!;
  const setSlots = parseStepRecordSlots(sourceSet);
  const clonedSetId = ws.allocateId();
  setSlots[0] = `'${deterministicGlobalId(`git-merge:cow-set:${seedTag}:${clonedSetId}`)}'`;
  ws.records.set(clonedSetId, { id: clonedSetId, type: sourceSet.type, body: setSlots.join(',') });

  const oldRel = ws.records.get(match.relId)!;
  const replacedDefs = match.defIds.map((id) => (id === match.setId ? clonedSetId : id));
  if (sharedByObjects) {
    const remaining = match.relatedIds.filter((id) => id !== entityId);
    updateRecordSlots(oldRel, (slots) => {
      slots[4] = formatRefList(remaining);
      return true;
    });
    const newRelId = ws.allocateId();
    const guid = deterministicGlobalId(`git-merge:cow-rel:${seedTag}:${newRelId}`);
    ws.records.set(newRelId, {
      id: newRelId,
      type: 'IFCRELDEFINESBYPROPERTIES',
      // Preserve every sibling set from an IfcPropertySetDefinitionSet alongside the cloned set.
      body: `'${guid}',${ownerHistorySlot(ws)},$,$,(#${entityId}),${formatDefSlot(replacedDefs)}`,
    });
    return { relId: newRelId, setId: clonedSetId };
  }

  // Only one entity in this relation, but another relation or type object also references the same set.
  updateRecordSlots(oldRel, (slots) => {
    slots[5] = formatDefSlot(replacedDefs);
    return true;
  });
  return { relId: match.relId, setId: clonedSetId };
}

function findTypeOwnedSet(
  ws: StepMutationWorkspace,
  typeRecord: MutableStepRecord,
  ifcType: string,
  setType: 'IFCPROPERTYSET' | 'IFCELEMENTQUANTITY',
  setName: string,
): { attrIndex: number; psetIds: number[]; setId: number | null } {
  const attrIndex = getAttributeNamesAcrossSchemas(ifcType).indexOf('HasPropertySets');
  const slots = parseStepRecordSlots(typeRecord);
  const psetIds = attrIndex >= 0 && attrIndex < slots.length ? (slotRefList(slots[attrIndex]) ?? []) : [];
  for (const id of psetIds) {
    const rec = ws.records.get(id);
    if (!rec || rec.type !== setType) continue;
    const recSlots = parseStepRecordSlots(rec);
    if (decodeSlotString(recSlots[2] ?? '') === setName) {
      return { attrIndex, psetIds, setId: id };
    }
  }
  return { attrIndex, psetIds, setId: null };
}

/** Add or replace one property/quantity member inside an entity's pset/qset (with copy-on-write). */
export function upsertSetMember(
  ws: StepMutationWorkspace,
  entityId: number,
  ifcType: string,
  isTypeObject: boolean,
  setType: 'IFCPROPERTYSET' | 'IFCELEMENTQUANTITY',
  setName: string,
  memberName: string,
  theirsMemberId: number,
  seedTag: string,
  theirsHeader?: Pick<SetHeaderHandle, 'globalIdToken' | 'descriptionToken' | 'methodToken'>,
): void {
  const copiedMemberId = ws.copyFromTheirs(theirsMemberId, true);
  const listSlotIndex = setType === 'IFCPROPERTYSET' ? 4 : 5;

  const updateSetMembers = (setId: number): void => {
    const setRec = ws.records.get(setId);
    if (!setRec) return;
    updateRecordSlots(setRec, (slots) => {
      if (listSlotIndex >= slots.length) return false;
      const members = slotRefList(slots[listSlotIndex]) ?? [];
      let replaced = false;
      const next = members.map((memberId) => {
        const memberRec = ws.records.get(memberId);
        if (!memberRec) return memberId;
        const mSlots = parseStepRecordSlots(memberRec);
        if (decodeSlotString(mSlots[0] ?? '') === memberName) {
          replaced = true;
          return copiedMemberId;
        }
        return memberId;
      });
      if (!replaced) next.push(copiedMemberId);
      slots[listSlotIndex] = formatRefList(next);
      return true;
    });
  };

  const createSetRecord = (): number => {
    const newSetId = ws.allocateId();
    const guidToken = theirsHeader?.globalIdToken && theirsHeader.globalIdToken !== '$'
      ? theirsHeader.globalIdToken
      : `'${deterministicGlobalId(`git-merge:new-set:${seedTag}:${setName}:${newSetId}`)}'`;
    const descToken = theirsHeader?.descriptionToken ?? '$';
    const methodToken = theirsHeader?.methodToken ?? '$';
    const body = setType === 'IFCPROPERTYSET'
      ? `${guidToken},${ownerHistorySlot(ws)},${stepStringLiteral(setName)},${descToken},(#${copiedMemberId})`
      : `${guidToken},${ownerHistorySlot(ws)},${stepStringLiteral(setName)},${descToken},${methodToken},(#${copiedMemberId})`;
    ws.records.set(newSetId, { id: newSetId, type: setType, body });
    return newSetId;
  };

  if (isTypeObject) {
    const typeRec = ws.records.get(entityId);
    if (!typeRec) return;
    const found = findTypeOwnedSet(ws, typeRec, ifcType, setType, setName);
    if (found.setId !== null) {
      const targetSetId = isolateTypeOwnedSet(ws, typeRec, { ...found, setId: found.setId }, `${seedTag}:${setName}`);
      updateSetMembers(targetSetId);
    } else if (found.attrIndex >= 0) {
      const newSetId = createSetRecord();
      updateRecordSlots(typeRec, (slots) => {
        if (found.attrIndex >= slots.length) return false;
        slots[found.attrIndex] = formatRefList([...found.psetIds, newSetId]);
        return true;
      });
    }
    return;
  }

  const found = findPropertySetRelForEntity(ws, entityId, setType, setName);
  if (found) {
    const dedicated = isolatePropertySetForEntity(ws, entityId, found, `${seedTag}:${setName}`);
    updateSetMembers(dedicated.setId);
    return;
  }

  const newSetId = createSetRecord();
  const newRelId = ws.allocateId();
  const relGuid = deterministicGlobalId(`git-merge:new-rel:${seedTag}:${setName}:${newRelId}`);
  ws.records.set(newRelId, {
    id: newRelId,
    type: 'IFCRELDEFINESBYPROPERTIES',
    body: `'${relGuid}',${ownerHistorySlot(ws)},$,$,(#${entityId}),#${newSetId}`,
  });
}

/** Remove one property/quantity member from an entity's pset/qset (with copy-on-write). */
export function removeSetMember(
  ws: StepMutationWorkspace,
  entityId: number,
  ifcType: string,
  isTypeObject: boolean,
  setType: 'IFCPROPERTYSET' | 'IFCELEMENTQUANTITY',
  setName: string,
  memberName: string,
  seedTag: string,
): void {
  const listSlotIndex = setType === 'IFCPROPERTYSET' ? 4 : 5;

  const filterMembers = (setId: number): number => {
    const setRec = ws.records.get(setId);
    if (!setRec) return 0;
    let remainingCount = 0;
    updateRecordSlots(setRec, (slots) => {
      if (listSlotIndex >= slots.length) return false;
      const members = slotRefList(slots[listSlotIndex]) ?? [];
      const kept = members.filter((memberId) => {
        const memberRec = ws.records.get(memberId);
        if (!memberRec) return false;
        const mSlots = parseStepRecordSlots(memberRec);
        return decodeSlotString(mSlots[0] ?? '') !== memberName;
      });
      remainingCount = kept.length;
      slots[listSlotIndex] = formatRefList(kept);
      return true;
    });
    return remainingCount;
  };

  if (isTypeObject) {
    const typeRec = ws.records.get(entityId);
    if (!typeRec) return;
    const found = findTypeOwnedSet(ws, typeRec, ifcType, setType, setName);
    if (found.setId === null) return;
    const targetSetId = isolateTypeOwnedSet(ws, typeRec, { ...found, setId: found.setId }, `${seedTag}:rm:${setName}`);
    const remaining = filterMembers(targetSetId);
    if (remaining === 0 && found.attrIndex >= 0) {
      const latest = findTypeOwnedSet(ws, typeRec, ifcType, setType, setName);
      const nextSets = latest.psetIds.filter((id) => id !== targetSetId);
      updateRecordSlots(typeRec, (slots) => {
        slots[found.attrIndex] = nextSets.length > 0 ? formatRefList(nextSets) : '$';
        return true;
      });
    }
    return;
  }

  const found = findPropertySetRelForEntity(ws, entityId, setType, setName);
  if (!found) return;
  const dedicated = isolatePropertySetForEntity(ws, entityId, found, `${seedTag}:rm:${setName}`);
  const remaining = filterMembers(dedicated.setId);
  if (remaining === 0) {
    const rel = ws.records.get(dedicated.relId);
    if (!rel) return;
    const slots = parseStepRecordSlots(rel);
    const defs = parsePropertyDefinitionTargets(slots[5] ?? '').filter((id) => id !== dedicated.setId);
    if (defs.length === 0) ws.records.delete(dedicated.relId);
    else {
      slots[5] = formatDefSlot(defs);
      rel.body = slots.join(',');
    }
  }
}

/** Update a property/quantity set's own Description or MethodOfMeasurement (with copy-on-write). */
export function setPropertySetAttr(
  ws: StepMutationWorkspace,
  entityId: number,
  ifcType: string,
  isTypeObject: boolean,
  setType: 'IFCPROPERTYSET' | 'IFCELEMENTQUANTITY',
  setName: string,
  attrName: string,
  rawToken: string,
  seedTag: string,
): void {
  const slotIndex = attrName === 'MethodOfMeasurement' && setType === 'IFCELEMENTQUANTITY' ? 4 : 3;
  let setId: number | null = null;
  if (isTypeObject) {
    const typeRec = ws.records.get(entityId);
    if (!typeRec) return;
    const found = findTypeOwnedSet(ws, typeRec, ifcType, setType, setName);
    if (found.setId !== null) setId = isolateTypeOwnedSet(ws, typeRec, { ...found, setId: found.setId }, `${seedTag}:attr:${setName}`);
  } else {
    const found = findPropertySetRelForEntity(ws, entityId, setType, setName);
    if (found) setId = isolatePropertySetForEntity(ws, entityId, found, `${seedTag}:attr:${setName}`).setId;
  }
  const setRec = setId !== null ? ws.records.get(setId) : undefined;
  if (setRec) updateRecordSlots(setRec, (slots) => (slotIndex < slots.length ? ((slots[slotIndex] = rawToken), true) : false));
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Takes predefined property sets (`IfcDoorLiningProperties`,
 * `IfcWindowPanelProperties`, ...) over from theirs. All sets of one type on an
 * element are replaced together; other owners of a shared set keep theirs.
 */

import { deterministicGlobalId, getAttributeNamesAcrossSchemas } from '@ifc-lite/parser';
import {
  formatRefList,
  parseStepRecordSlots,
  rewriteStepRefs,
  slotRefList,
  type MutableStepRecord,
} from './step-graph.js';
import { countSetOwners, formatDefSlot, type StepMutationWorkspace } from './step-merge-relations.js';
import { parsePropertyDefinitionTargets, type MergeModelContext } from './step-merge-state.js';

export interface DefinitionOwner {
  readonly id: number;
  readonly ifcType: string;
  readonly isTypeObject: boolean;
  readonly seedTag: string;
}

function addDefinitionRelation(ws: StepMutationWorkspace, owner: DefinitionOwner, defSlot: string): void {
  const relId = ws.allocateId();
  const guid = deterministicGlobalId(`git-merge:definition:${owner.seedTag}:${relId}`);
  const history = ws.primaryOwnerHistoryId !== null ? `#${ws.primaryOwnerHistoryId}` : '$';
  ws.records.set(relId, {
    id: relId,
    type: 'IFCRELDEFINESBYPROPERTIES',
    body: `'${guid}',${history},$,$,(#${owner.id}),${defSlot}`,
  });
}

/** Link copies of `theirsDefIds` to an occurrence that has no such sets yet. */
export function attachDefinitions(ws: StepMutationWorkspace, owner: DefinitionOwner, theirsDefIds: readonly number[]): void {
  for (const defId of theirsDefIds) addDefinitionRelation(ws, owner, `#${ws.copyFromTheirs(defId, false)}`);
}

/** Replace the sets `oursDefIds` of `owner` by `theirsDefIds` (none: remove them). */
export function replaceDefinitions(
  ws: StepMutationWorkspace,
  theirs: MergeModelContext,
  owner: DefinitionOwner,
  oursDefIds: readonly number[],
  theirsDefIds: readonly number[],
): void {
  if (oursDefIds.length === 1 && theirsDefIds.length === 1 && countSetOwners(ws, oursDefIds[0]) <= 1) {
    const target = ws.records.get(oursDefIds[0]);
    const source = theirs.model.parsed.instances.get(theirsDefIds[0]);
    if (target && source) {
      const content = parseStepRecordSlots(source).slice(2)
        .map((slot) => rewriteStepRefs(slot, (ref) => `#${ws.copyFromTheirs(ref, false)}`));
      target.body = [...parseStepRecordSlots(target).slice(0, 2), ...content].join(',');
      return;
    }
  }

  const removed = new Set(oursDefIds);
  if (owner.isTypeObject) {
    const record = ws.records.get(owner.id);
    const slot = getAttributeNamesAcrossSchemas(owner.ifcType).indexOf('HasPropertySets');
    if (!record || slot < 0) return;
    const slots = parseStepRecordSlots(record);
    const kept = (slotRefList(slots[slot] ?? '') ?? []).filter((id) => !removed.has(id));
    const next = [...kept, ...theirsDefIds.map((id) => ws.copyFromTheirs(id, false))];
    slots[slot] = next.length > 0 ? formatRefList(next) : '$';
    record.body = slots.join(',');
    return;
  }

  for (const record of [...ws.records.values()]) {
    if (record.type === 'IFCRELDEFINESBYPROPERTIES') detachDefinitions(ws, owner, record, removed);
  }
  attachDefinitions(ws, owner, theirsDefIds);
}

function detachDefinitions(
  ws: StepMutationWorkspace,
  owner: DefinitionOwner,
  rel: MutableStepRecord,
  removed: ReadonlySet<number>,
): void {
  const slots = parseStepRecordSlots(rel);
  if (slots.length < 6) return;
  const related = slotRefList(slots[4]) ?? [];
  const defs = parsePropertyDefinitionTargets(slots[5]);
  if (!related.includes(owner.id) || !defs.some((id) => removed.has(id))) return;
  const keptDefs = defs.filter((id) => !removed.has(id));
  const others = related.filter((id) => id !== owner.id);
  if (others.length > 0) {
    slots[4] = formatRefList(others);
    rel.body = slots.join(',');
    if (keptDefs.length > 0) addDefinitionRelation(ws, owner, formatDefSlot(keptDefs));
  } else if (keptDefs.length > 0) {
    slots[5] = formatDefSlot(keptDefs);
    rel.body = slots.join(',');
  } else {
    ws.records.delete(rel.id);
  }
}

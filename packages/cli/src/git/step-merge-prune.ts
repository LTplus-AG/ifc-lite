/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Clean-up after a STEP merge: remove what THIS merge orphaned (a replaced
 * representation, the property sets of a deleted wall), keep everything else,
 * and renumber `#1..#N`.
 *
 * A record goes only when all records that held it in ours let go of it. One
 * that nothing pointed to in ours stays, unless it is a known attachment and the
 * merge orphaned its target. So a record type this code does not know is kept.
 */

import type { StepRecord } from '@ifc-lite/export';
import { deterministicGlobalId, getAttributeNamesAcrossSchemas } from '@ifc-lite/parser';
import { attachmentTargets, INFRA_TYPES, referencedIds } from './step-attachments.js';
import {
  formatRefList,
  parseStepRecordSlots,
  refsInStepText,
  renumberRecordsSequential,
  type MutableStepRecord,
} from './step-graph.js';
import { projectContextList, setProjectContextList } from './step-merge-contexts.js';

export interface PruneInput {
  readonly header: string;
  /** Records of ours before the merge. */
  readonly originals: ReadonlyMap<number, StepRecord>;
  /** Express ids of the elements in ours before the merge. */
  readonly originalElementIds: Iterable<number>;
  readonly records: Map<number, MutableStepRecord>;
  readonly survivingElementIds: Iterable<number>;
  /** Attachments copied from theirs along with their target. */
  readonly attachedCopies: ReadonlySet<number>;
  /** Records copied from theirs that nothing points to and that must stay. */
  readonly retainedCopies: ReadonlySet<number>;
  /** Contexts theirs removed: they go unless something other than the project uses them. */
  readonly releasedContexts: ReadonlySet<number>;
}

export interface PruneResult {
  readonly text: string;
  readonly idMap: Map<number, number>;
  readonly entityCount: number;
  readonly danglingReferences: number[];
}

type RecordLike = Pick<StepRecord, 'id' | 'type' | 'body'>;

/** Add everything reachable from `seeds` to `reached`, following `refsOf`. */
function grow(
  reached: Set<number>,
  seeds: Iterable<number>,
  records: ReadonlyMap<number, RecordLike>,
  refsOf: (record: RecordLike) => readonly number[],
): void {
  const stack: number[] = [];
  const visit = (id: number) => {
    if (reached.has(id) || !records.has(id)) return;
    reached.add(id);
    stack.push(id);
  };
  for (const seed of seeds) visit(seed);
  while (stack.length > 0) for (const ref of refsOf(records.get(stack.pop()!)!)) visit(ref);
}

const isModelRoot = (type: string): boolean => INFRA_TYPES.has(type) || type.startsWith('IFCREL');
const allRefs = (record: RecordLike): readonly number[] => refsInStepText(record.body);

export function pruneAndRenumberStep(input: PruneInput): PruneResult {
  const { originals, records, releasedContexts } = input;

  // 1. What held what in ours. `attached` originals live only as long as their target.
  const originalRoots = new Set<number>(input.originalElementIds);
  const referenced = referencedIds(originals);
  const attachedHeads: number[] = [];
  const attachments: number[] = [];
  for (const record of originals.values()) {
    if (originalRoots.has(record.id)) continue;
    if (isModelRoot(record.type)) {
      originalRoots.add(record.id);
      continue;
    }
    const attached = attachmentTargets(record) !== null;
    if (attached) attachments.push(record.id);
    if (referenced.has(record.id)) continue;
    if (attached) attachedHeads.push(record.id);
    else originalRoots.add(record.id);
  }
  const reachedInOurs = new Set<number>();
  grow(reachedInOurs, [...originalRoots, ...attachedHeads], originals, allRefs);
  // Records that only refer to each other have no head; ours had them, so they stay.
  for (const id of originals.keys()) if (!reachedInOurs.has(id)) originalRoots.add(id);
  const heldInOurs = new Set<number>();
  grow(heldInOurs, originalRoots, originals, allRefs);

  // 2. What is still held now.
  const refsOf = (record: RecordLike): readonly number[] => {
    const targets = attachmentTargets(record);
    if (targets?.kind === 'list') {
      return parseStepRecordSlots(record).flatMap((slot, index) => (index === targets.slotIndex ? [] : refsInStepText(slot)));
    }
    const refs = refsInStepText(record.body);
    return record.type === 'IFCPROJECT' ? refs.filter((ref) => !releasedContexts.has(ref)) : refs;
  };
  const lostReference = (record: RecordLike): boolean =>
    refsInStepText(record.body).some((ref) => originals.has(ref) && !records.has(ref));
  const elements = new Set(input.survivingElementIds);
  const seeds: number[] = [...elements, ...input.retainedCopies];
  for (const id of input.attachedCopies) {
    const record = records.get(id);
    if (!record) continue;
    if (attachmentTargets(record)) attachments.push(id);
    else seeds.push(id);
  }
  for (const record of records.values()) {
    if (releasedContexts.has(record.id)) continue;
    // A deleted element takes along the unattached records that refer to it.
    if (isModelRoot(record.type) || (originalRoots.has(record.id) && !lostReference(record))) seeds.push(record.id);
  }
  const live = new Set<number>();
  grow(live, seeds, records, refsOf);

  // 3. Attachments of what is held, repeated because one may hold the target of another.
  /** Its target was not held by anything else in ours either, so this merge did not orphan it. */
  const neverHeld = (id: number): boolean => originals.has(id) && !heldInOurs.has(id) && records.has(id);
  const stays = (id: number): boolean => live.has(id) || neverHeld(id);
  for (let before = -1; before !== live.size;) {
    before = live.size;
    for (const id of attachments) {
      const record = records.get(id);
      const targets = record && attachmentTargets(record);
      if (!targets) continue;
      const members = targets.ids.filter(stays);
      if (members.length > 0) grow(live, [id, ...members], records, refsOf);
    }
  }

  // 4. Drop removed members from lists, and keep the project's context list complete.
  const surviving = [...live].map((id) => records.get(id)!);
  for (const record of surviving) {
    const targets = attachmentTargets(record);
    if (targets?.kind === 'list') {
      const members = targets.ids.filter((id) => live.has(id));
      if (members.length > 0 && members.length !== targets.ids.length) {
        const slots = parseStepRecordSlots(record);
        slots[targets.slotIndex] = formatRefList(members);
        record.body = slots.join(',');
      }
    }
    const contexts = projectContextList(record);
    if (contexts) {
      const kept = contexts.ids.filter((id) => live.has(id) || !releasedContexts.has(id));
      const added = surviving
        .filter((r) => !originals.has(r.id) && !kept.includes(r.id) &&
          (r.type === 'IFCREPRESENTATIONCONTEXT' || r.type === 'IFCGEOMETRICREPRESENTATIONCONTEXT'))
        .map((r) => r.id);
      if (added.length > 0 || kept.length !== contexts.ids.length) {
        setProjectContextList(record, contexts.slot, [...kept, ...added]);
      }
    }
  }
  renameDuplicateGlobalIds(surviving, originals, elements);

  const renumbered = renumberRecordsSequential(input.header, surviving);
  return {
    text: renumbered.text,
    idMap: renumbered.idMap,
    entityCount: surviving.length,
    danglingReferences: renumbered.danglingReferences,
  };
}

/** A set copied from theirs may still exist in ours for another element: give the copy its own GlobalId. */
function renameDuplicateGlobalIds(
  surviving: readonly MutableStepRecord[],
  originals: ReadonlyMap<number, StepRecord>,
  elements: ReadonlySet<number>,
): void {
  const seen = new Set<string>();
  const copies: MutableStepRecord[] = [];
  for (const record of surviving) {
    if (getAttributeNamesAcrossSchemas(record.type)[0] !== 'GlobalId') continue;
    if (originals.has(record.id) || elements.has(record.id)) seen.add(parseStepRecordSlots(record)[0]?.trim() ?? '');
    else copies.push(record);
  }
  for (const record of copies) {
    const slots = parseStepRecordSlots(record);
    const guid = slots[0]?.trim() ?? '';
    if (seen.has(guid)) {
      slots[0] = `'${deterministicGlobalId(`git-merge:copy:${guid}:${record.id}`)}'`;
      record.body = slots.join(',');
    }
    seen.add(slots[0]);
  }
}

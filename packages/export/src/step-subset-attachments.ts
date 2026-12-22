// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Defining and associating relations for raw STEP subset extraction:
 * materials, property/quantity sets, type objects, templates, classifications,
 * documents, libraries and approvals attached to kept entities via inverse
 * one-to-many `IfcRelationship` records.
 */

import { slotRef } from './schema-converter-structural-source.js';
import { splitTopLevelStepArguments, unwrapStepListSlot } from './step-argument-parser.js';
import { skipStepTrivia } from './step-slot-grammar.js';

/** Every attachment relation in {@link ATTACHMENT_RELATIONS} has exactly six attributes. */
export const ATTACHMENT_RELATION_ATTRS = 6;

/** Use the same complete slots for expansion and emission. An omitted
 * optional value must be written as $, never an empty or trivia-only slot. */
export function attachmentArguments(body: string): string[] | null {
  const args = splitTopLevelStepArguments(body);
  if (args?.length !== ATTACHMENT_RELATION_ATTRS) return null;
  for (const arg of args) {
    const start = skipStepTrivia(arg, 0);
    if (start < 0 || start === arg.length) return null;
  }
  return args;
}

const PROPERTY_SET_DEFINITION_SET = 'IFCPROPERTYSETDEFINITIONSET';

/**
 * Six-attribute defining/associating `IfcRelationship` records (`GlobalId,
 * OwnerHistory, Name, Description, RelatedObjects/RelatedPropertySets,
 * Relating*`) across every schema that defines them (`IfcRelDefinesByTemplate`
 * is IFC4+), as `[relatingAttributeIndex, relatedAttributeIndex]`.
 */
export const ATTACHMENT_RELATIONS: Record<string, [number, number]> = {
  IFCRELDEFINESBYPROPERTIES: [5, 4],
  IFCRELDEFINESBYTYPE: [5, 4],
  IFCRELDEFINESBYTEMPLATE: [5, 4],
  IFCRELASSOCIATESMATERIAL: [5, 4],
  IFCRELASSOCIATESCLASSIFICATION: [5, 4],
  IFCRELASSOCIATESDOCUMENT: [5, 4],
  IFCRELASSOCIATESLIBRARY: [5, 4],
  IFCRELASSOCIATESAPPROVAL: [5, 4],
};

/**
 * Unwrap the `IfcPropertySetDefinitionSet` list from a `RelatingPropertyDefinition`
 * slot: either the valid IFC4+ STEP typed select `IFCPROPERTYSETDEFINITIONSET((#a,#b))`
 * (case-insensitive, with optional STEP trivia) or a bare list `(#a,#b)`.
 */
function unwrapDefinitionSetList(slot: string) {
  const start = skipStepTrivia(slot, 0);
  if (start < 0) return null;
  if (
    slot.slice(start, start + PROPERTY_SET_DEFINITION_SET.length).toUpperCase() ===
    PROPERTY_SET_DEFINITION_SET
  ) {
    const wrapper = unwrapStepListSlot(slot.slice(start + PROPERTY_SET_DEFINITION_SET.length));
    return wrapper ? unwrapStepListSlot(wrapper.body) : null;
  }
  return unwrapStepListSlot(slot);
}

/**
 * Parse the relating target(s) of a six-attribute subset relation.
 * Most relations carry a single `#id`; in IFC4+ `IfcRelDefinesByProperties`
 * may also hold an `IfcPropertySetDefinitionSet` typed select
 * `IFCPROPERTYSETDEFINITIONSET((#id1,#id2))` (or bare list `(#id1,#id2)`).
 */
export function parseRelatingRefs(type: string, slot: string): number[] | null {
  const single = slotRef(slot);
  if (single !== null) return [single];
  if (type !== 'IFCRELDEFINESBYPROPERTIES') return null;
  const list = unwrapDefinitionSetList(slot);
  if (list === null) return null;
  const ids = parseRelationMembers(list.body);
  return ids?.length ? ids : null;
}

/** Preserve empty slots, including a trailing comma, before following or emitting references. */
export function parseRelationMembers(body: string): number[] | null {
  if (skipStepTrivia(body, 0) === body.length) return [];
  const members = splitTopLevelStepArguments(body);
  if (!members?.length) return null;
  const ids: number[] = [];
  for (const member of members) {
    const ref = slotRef(member);
    if (ref === null) return null;
    ids.push(ref);
  }
  return ids;
}

export interface AttachmentCandidate {
  readonly id: number;
  readonly relatedIds: readonly number[];
  readonly relatingIds: readonly number[];
  readonly extraRefs: readonly number[];
}

/**
 * Validate one six-attribute attachment record into a candidate for target
 * closure. Rejects records with wrong attribute counts, unparseable lists,
 * undefined relating targets, or empty related sets so malformed records never
 * pull orphan targets in.
 */
export function parseAttachmentCandidate(
  inst: { readonly id: number; readonly type: string },
  args: readonly string[],
  instances: ReadonlyMap<number, { readonly type: string }>,
  refsOfArg: (arg: string) => number[],
): AttachmentCandidate | null {
  if (!Object.hasOwn(ATTACHMENT_RELATIONS, inst.type)) return null;
  if (args.length !== ATTACHMENT_RELATION_ATTRS) return null;
  const [relatingIdx, relatedIdx] = ATTACHMENT_RELATIONS[inst.type];
  const list = unwrapStepListSlot(args[relatedIdx]);
  if (list === null) return null;
  const relatedIds = parseRelationMembers(list.body);
  if (!relatedIds?.length) return null;
  const relatingIds = parseRelatingRefs(inst.type, args[relatingIdx]);
  if (relatingIds === null || !relatingIds.every((id) => instances.has(id))) return null;
  const extraRefs: number[] = [];
  for (let i = 0; i < args.length; i++) {
    if (i === relatedIdx || i === relatingIdx) continue;
    for (const ref of refsOfArg(args[i])) extraRefs.push(ref);
  }
  return { id: inst.id, relatedIds, relatingIds, extraRefs };
}

/**
 * Record candidate `idx` under `key`, deduplicating repeated occurrences within
 * the same candidate (candidates are indexed in strictly ascending order).
 * Returns `true` when `idx` was newly added for `key`.
 */
function indexCandidate(map: Map<number, number[]>, key: number, idx: number): boolean {
  const list = map.get(key);
  if (list === undefined) {
    map.set(key, [idx]);
    return true;
  }
  if (list[list.length - 1] === idx) return false;
  list.push(idx);
  return true;
}

/**
 * Pull the relating targets (and their forward closures) of every attachment
 * relation naming at least one kept object, reaching fixpoint so chained
 * attachments (e.g. product -> type object -> type material) are preserved.
 *
 * Uses reverse indices (`byRelated`, `byBlocker`) and a work queue triggered
 * by newly kept ids (including full forward closures) so reversed chains and
 * cyclic graphs resolve in linear time rather than repeated full scans.
 *
 * Mirrors the owner-history blocker guard: a relation with any unkept extra
 * reference that is not a defined `IfcOwnerHistory` will be dropped during
 * relation planning anyway, so its relating target is not pulled in as an
 * orphan unless every such blocker enters `keep`.
 */
export function expandAttachmentTargets(
  candidates: readonly AttachmentCandidate[],
  instances: ReadonlyMap<number, { readonly type: string }>,
  keep: Set<number>,
  closeForward: (seeds: Iterable<number>, added: number[]) => void,
): void {
  const n = candidates.length;
  if (n === 0) return;

  const byRelated = new Map<number, number[]>();
  const byBlocker = new Map<number, number[]>();
  const hasKeptRelated = new Uint8Array(n);
  const remainingBlockers = new Uint32Array(n);
  const applied = new Uint8Array(n);
  const ready: number[] = [];

  for (let idx = 0; idx < n; idx++) {
    const c = candidates[idx];
    let relatedKept = false;
    for (const id of c.relatedIds) {
      if (keep.has(id)) {
        relatedKept = true;
        break;
      }
    }
    if (relatedKept) {
      hasKeptRelated[idx] = 1;
    } else {
      for (const id of c.relatedIds) indexCandidate(byRelated, id, idx);
    }

    let blockers = 0;
    for (const id of c.extraRefs) {
      if (keep.has(id) || instances.get(id)?.type === 'IFCOWNERHISTORY') continue;
      if (indexCandidate(byBlocker, id, idx)) blockers++;
    }
    remainingBlockers[idx] = blockers;

    if (relatedKept && blockers === 0) {
      applied[idx] = 1;
      ready.push(idx);
    }
  }

  const keptQueue: number[] = [];
  let readyHead = 0;
  let keptHead = 0;

  while (readyHead < ready.length || keptHead < keptQueue.length) {
    while (readyHead < ready.length) {
      const idx = ready[readyHead++];
      closeForward(candidates[idx].relatingIds, keptQueue);
    }
    while (keptHead < keptQueue.length) {
      const id = keptQueue[keptHead++];
      const relList = byRelated.get(id);
      if (relList !== undefined) {
        byRelated.delete(id);
        for (const idx of relList) {
          if (applied[idx]) continue;
          hasKeptRelated[idx] = 1;
          if (remainingBlockers[idx] === 0) {
            applied[idx] = 1;
            ready.push(idx);
          }
        }
      }
      const blkList = byBlocker.get(id);
      if (blkList !== undefined) {
        byBlocker.delete(id);
        for (const idx of blkList) {
          if (applied[idx]) continue;
          remainingBlockers[idx]--;
          if (remainingBlockers[idx] === 0 && hasKeptRelated[idx]) {
            applied[idx] = 1;
            ready.push(idx);
          }
        }
      }
    }
  }
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The reverse index the property-set/quantity-set collection phase
 * (`step-property-set-collection.ts`) pre-computes over
 * IfcRelDefinesByProperties, so the per-entity "find owning rels" step is
 * O(K) rather than O(N) per modified entity. Split out of
 * `step-property-sets.ts` (#3184).
 */

import type { EffectiveEntityIndex } from './effective-index.js';
import type { PropertySetContext } from './step-property-set-readers.js';
import { entityLineText } from './step-property-set-readers.js';
import { currentSetLine } from './step-native-set-record.js';
import { readStepSlots } from './step-argument-parser.js';
import { slotReferences } from './step-reference-list-slot.js';
import type { DefinedRelation } from './step-relation-splits.js';
import { frameArgs, stepRecordFrame } from './step-record-frame.js';

/**
 * Build a one-shot reverse index of every effective IfcRelDefinesByProperties:
 * for each related entity, list the rels and property/quantity
 * sets that reference it. Used by the export pre-pass so the per-entity
 * "find owning rels" step is O(K) rather than O(N) per modified entity.
 *
 * A relation that names several sets (`(#a,#b)` or
 * `IFCPROPERTYSETDEFINITIONSET((#a,#b))`) has one entry per set (#14583).
 *
 * `relations` is the same walk read the other way round, so the deleted-host
 * sweep costs nothing extra.
 */
export function* buildRelDefinesByPropertiesIndex(ctx: PropertySetContext, effective: EffectiveEntityIndex): Generator<void, {
  byEntity: Map<number, Array<{ relId: number; psetId: number }>>;
  relations: Map<number, DefinedRelation>;
}> {
  let processed = 0;
  const byEntity = new Map<number, Array<{ relId: number; psetId: number }>>();
  const relations = new Map<number, DefinedRelation>();
  for (const relId of effective.byType.get('IFCRELDEFINESBYPROPERTIES') ?? []) {
    if ((++processed & 63) === 0) yield;
    const edited = effective.isOverlayCreated(relId) || effective.hasSourceMutation?.(relId);
    const relation = readRelation(edited ? writtenRelationLine(ctx, relId) : entityLineText(ctx, relId));
    if (relation === null) continue;
    relations.set(relId, relation);
    for (const entityId of relation.related) {
      let bucket = byEntity.get(entityId);
      if (!bucket) {
        bucket = [];
        byEntity.set(entityId, bucket);
      }
      for (const psetId of relation.setIds) bucket.push({ relId, psetId });
    }
  }
  return { byEntity, relations };
}

/** The relationship as the exporter will write it, including post-create edits
 * and source-backed reference retargets. */
export function writtenRelationLine(ctx: PropertySetContext, relId: number): string | null {
  try {
    return currentSetLine(ctx, relId);
  } catch {
    // swallow-ok: an edit that cannot be written is refused by the pass that writes the line; the source still names its sets
    return entityLineText(ctx, relId);
  }
}

/** What a relation's line names, or `null` when it names no set. */
export function readRelation(line: string | null): DefinedRelation | null {
  if (line === null) return null;
  // The 5th argument is the list of related objects, the 6th nearly always one
  // set. No `(` in the class: the list must not open inside the match, or it
  // starts at the record's own `(` and a set OwnerHistory (`#5`) is read as a
  // related object, which kept an unshared set alive as an orphan (#5794).
  // Plain references only: a `#3` in a comment names nothing (#14635).
  // Anchored at the record's own close (`stepRecordFrame`, #7682), so trivia
  // between its `)` and `;` does not hide the relation.
  const frame = stepRecordFrame(line);
  const match = frame === null ? null : frameArgs(line, frame).match(/\(([#\d,\s]+)\)\s*,\s*#(\d+)\s*$/);
  if (match) {
    return { related: Array.from(match[1].matchAll(/#(\d+)/g), ref => Number(ref[1])), setIds: [Number(match[2])] };
  }
  // Several sets, a one-member set, or a comment in or between the arguments.
  const slots = readStepSlots(line)?.slots;
  const setIds = [...new Set(slotReferences(slots?.[5]))];
  return setIds.length === 0 ? null : { related: slotReferences(slots?.[4]), setIds };
}

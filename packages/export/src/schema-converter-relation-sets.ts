/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The `IfcRelDefinesByProperties` of a file converted to IFC2X3 (#14665).
 *
 * IFC4 and IFC4X3 let one relation name several sets as
 * `IFCPROPERTYSETDEFINITIONSET((#a,#b))`, and several relations name one set.
 * In IFC2X3 a relation names exactly one, and a set is named by at most one.
 * Once the file is whole, `relation-set-settlement.ts` says which names which;
 * a new relation stands right after the one it was split off. A list of one set
 * is written as that set.
 *
 * `StepExporter` settles its relations before they are converted, by element as
 * well (`step-relation-splits.ts`), so there is nothing left to do here for one
 * it writes; `MergedExporter` has only this. The Rust twin is
 * `schema_relation_sets.rs`.
 */

import { decodeIfcString } from '@ifc-lite/encoding';
import { isRootedType, readLeadingGuid } from './merged-guid.js';
import {
  assignSets, isInvolved, listsAll, setLabel, sharedSets, splitGlobalIds, type DefinedRelation,
} from './relation-set-settlement.js';
import { settleSetOrder, type MergedRelation } from './step-relation-set-order.js';
import { slotRef, stepString } from './schema-converter-structural-source.js';
import { readStepSlots, type StepRecordSlots } from './step-argument-parser.js';
import { namesOnlyReferences, slotReferences } from './step-reference-list-slot.js';
import { stepRecordId, stepRecordType } from './step-record-frame.js';

const RELATION = 'IFCRELDEFINESBYPROPERTIES';
const RELATED_OBJECTS = 4;
const RELATING_PROPERTY_DEFINITION = 5;

/**
 * The property definition a relation claims in IFC2X3: the one it names, in any
 * spelling. One over several sets claims none, or folding or stripping it here
 * would lose the others; {@link RelationSetSplits} settles each set (#14665).
 */
export function onlySet(attr: string | null): string | null {
  if (attr === null || !namesOnlyReferences(attr)) return attr;
  const sets = new Set(slotReferences(attr));
  return sets.size === 1 ? `#${[...sets][0]}` : null;
}

/** The relations of one export whose sets are settled once the file is whole. */
export class RelationSetSplits {
  /** Relation -> its sets after the first. */
  private readonly rest = new Map<number, readonly number[]>();
  /** Every set a converted relation names, to see one named twice. */
  private readonly seen = new Set<number>();
  private unsettled = false;

  /** Give the converter a single set and record the siblings for final emission. */
  stage(line: string, id: number, maxReferenceId?: number): string {
    const record = readStepSlots(line, maxReferenceId);
    const definition = record?.slots[RELATING_PROPERTY_DEFINITION];
    if (!record || definition === undefined) return line;
    const single = slotRef(definition);
    const sets = single !== null ? [single] : definitionsFromList(definition);
    // An empty list or a list with non-reference members reaches ValueForms.
    if (sets.length === 0) return line;
    const related = slotReferences(record.slots[RELATED_OBJECTS]);
    this.unsettled ||= isInvolved({ related, setIds: sets }, this.seen);
    for (const setId of sets) this.seen.add(setId);
    if (sets.length > 1) this.rest.set(id, sets.slice(1));
    return single !== null ? line : withSlots(record, { [RELATING_PROPERTY_DEFINITION]: `#${sets[0]}` });
  }

  /**
   * Settle the relations of `lines`, the whole file, numbering the new ones from
   * `firstAvailableId`. The next free number, and what a reader has to know.
   */
  finish(lines: string[], firstAvailableId: number, maxReferenceId?: number): { next: number; warnings: string[] } {
    if (!this.unsettled) return { next: firstAvailableId, warnings: [] };
    let next = firstAvailableId;
    const records = new Map<number, StepRecordSlots>(), relations = new Map<number, DefinedRelation>();
    for (const line of lines) {
      const id = stepRecordId(line) ?? 0;
      next = Math.max(next, id + 1);
      const record = stepRecordType(line) === RELATION ? readStepSlots(line, maxReferenceId) : null;
      const own = slotRef(record?.slots[RELATING_PROPERTY_DEFINITION]);
      if (!record || own === null) continue;
      records.set(id, record);
      relations.set(id, { related: slotReferences(record.slots[RELATED_OBJECTS]), setIds: [own, ...(this.rest.get(id) ?? [])] });
    }
    const shared = sharedSets(relations.values());
    const settled: MergedRelation[] = [], all: MergedRelation[] = [];
    for (const [relId, relation] of relations) {
      const involved = isInvolved(relation, shared), related = involved ? [...new Set(relation.related)] : relation.related;
      const named = { relId, groups: relation.setIds.map(setId => ({ related, setIds: [setId] })) };
      all.push(named);
      if (involved) settled.push(named);
    }
    const { settled: { carried, setOf, added }, warnings } =
      settleSetOrder(labelsOf(lines), settled, () => all, wanted => assignSets(settled, wanted));
    const mint = splitGlobalIds(() => lines.filter(line => isRootedType(stepRecordType(line) ?? '')).map(readLeadingGuid));
    const replaced = new Map<number, string[]>();
    for (const { relId } of settled) {
      const record = records.get(relId)!;
      const setId = setOf.get(relId);
      const carriers = setId === undefined ? undefined : carried.get(setId)?.related;
      const original = readLeadingGuid(`${record.prefix}${record.slots.join(',')}${record.suffix}`) ?? `#${relId}`;
      const written = carriers === undefined ? [] : [withSlots(record, {
        [RELATING_PROPERTY_DEFINITION]: `#${setId}`,
        ...(listsAll(relations.get(relId)!.related, carriers) ? {} : { [RELATED_OBJECTS]: referenceList([...carriers]) }),
      })];
      for (const extra of added.get(relId) ?? []) {
        const slots = [...record.slots];
        slots[0] = `'${mint(original, extra)}'`;
        slots[RELATED_OBJECTS] = referenceList(extra.related);
        slots[RELATING_PROPERTY_DEFINITION] = `#${extra.setIds[0]}`;
        written.push(`#${next++}=${RELATION}(${slots.join(',')});`);
      }
      replaced.set(relId, written);
    }
    const output = lines.flatMap(line => (stepRecordType(line) === RELATION ? replaced.get(stepRecordId(line) ?? 0) : undefined) ?? [line]);
    lines.length = 0;
    for (const line of output) lines.push(line);
    this.rest.clear();
    this.seen.clear();
    this.unsettled = false;
    return { next, warnings };
  }
}

/** What a warning calls each set of `lines`, read on the first question. */
function labelsOf(lines: readonly string[]): (setId: number) => string | null {
  let labels: Map<number, string> | undefined;
  return setId => {
    if (labels === undefined) {
      labels = new Map();
      for (const line of lines) {
        const type = stepRecordType(line);
        if (type !== 'IFCPROPERTYSET' && type !== 'IFCELEMENTQUANTITY') continue;
        const name = stepString(readStepSlots(line)?.slots[2]);
        if (name !== null) labels.set(stepRecordId(line) ?? 0, setLabel(type === 'IFCPROPERTYSET' ? 'property' : 'quantity', decodeIfcString(name.replace(/''/g, "'"))));
      }
    }
    return labels.get(setId) ?? null;
  };
}

const referenceList = (ids: readonly number[]): string => `(${ids.map(id => `#${id}`).join(',')})`;

function withSlots(record: StepRecordSlots, values: Readonly<Record<number, string>>): string {
  return `${record.prefix}${record.slots.map((slot, i) => values[i] ?? slot).join(',')}${record.suffix}`;
}

/** The complete relation definition for comparison before the two models are combined. */
export function definitionForContentKey(line: string): string | null {
  const definition = readStepSlots(line, Number.MAX_SAFE_INTEGER)?.slots[RELATING_PROPERTY_DEFINITION];
  const sets = definition === undefined ? [] : definitionsFromList(definition);
  return sets.length === 0 ? null : sets.length === 1 ? `#${sets[0]}` : referenceList(sets);
}

function definitionsFromList(definition: string): number[] {
  return namesOnlyReferences(definition) ? [...new Set(slotReferences(definition))] : [];
}

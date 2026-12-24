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
  isInvolved, listsAll, setLabel, settleRelations, sharedSets, splitGlobalIds, swappedSetWarnings,
  type DefinedRelation, type NamedSets,
} from './relation-set-settlement.js';
import { slotRef, stepString } from './schema-converter-structural-source.js';
import { readStepSlots, type StepRecordSlots } from './step-argument-parser.js';
import { namesOnlyReferences, slotReferences } from './step-reference-list-slot.js';
import { stepRecordHead } from './step-record-frame.js';
import { skipStepTrivia } from './step-slot-grammar.js';

const RELATION = 'IFCRELDEFINESBYPROPERTIES';
const RELATED_OBJECTS = 4;
const RELATING_PROPERTY_DEFINITION = 5;

function typeOf(line: string): string {
  const head = stepRecordHead(line);
  return head === null ? '' : line.slice(head.typeStart, head.typeEnd).toUpperCase();
}

function idOf(line: string): number {
  return Number(/^#\s*(\d+)/.exec(line.slice(Math.max(skipStepTrivia(line, 0), 0)))?.[1]);
}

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

  /** `divides`: the export calls {@link finish}. Without it a list keeps all its
   * sets, spelled `(#a,#b)`: a content key must tell two relations apart by all of them. */
  constructor(public divides: boolean) {}

  apply(line: string, toSchema: string, maxReferenceId?: number): string {
    if (toSchema !== 'IFC2X3' || typeOf(line) !== RELATION) return line;
    const record = readStepSlots(line, maxReferenceId);
    const definition = record?.slots[RELATING_PROPERTY_DEFINITION];
    if (!record || definition === undefined) return line;
    // An empty list, and one holding anything but references, are for `ValueForms` to report.
    const sets = namesOnlyReferences(definition) ? [...new Set(slotReferences(definition))] : [];
    if (sets.length === 0) return line;
    if (!this.divides) return withSlots(record, { [RELATING_PROPERTY_DEFINITION]: sets.length === 1 ? `#${sets[0]}` : referenceList(sets) });
    const related = slotReferences(record.slots[RELATED_OBJECTS]);
    this.unsettled ||= isInvolved({ related, setIds: sets }, this.seen);
    for (const setId of sets) this.seen.add(setId);
    if (sets.length > 1) this.rest.set(idOf(line), sets.slice(1));
    return withSlots(record, { [RELATING_PROPERTY_DEFINITION]: `#${sets[0]}` });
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
      const id = idOf(line) || 0;
      next = Math.max(next, id + 1);
      const record = typeOf(line) === RELATION ? readStepSlots(line, maxReferenceId) : null;
      const own = slotRef(record?.slots[RELATING_PROPERTY_DEFINITION]);
      if (!record || own === null) continue;
      records.set(id, record);
      relations.set(id, { related: slotReferences(record.slots[RELATED_OBJECTS]), setIds: [own, ...(this.rest.get(id) ?? [])] });
    }
    const shared = sharedSets(relations.values());
    const settled: NamedSets[] = [], all: NamedSets[] = [];
    for (const [relId, relation] of relations) {
      const involved = isInvolved(relation, shared), related = involved ? [...new Set(relation.related)] : relation.related;
      const named = { relId, groups: relation.setIds.map(setId => ({ related, setIds: [setId] })) };
      all.push(named);
      if (involved) settled.push(named);
    }
    const { own, added, home } = settleRelations(settled);
    const warnings = swappedSetWarnings(labelsOf(lines), settled, home, () => all);
    const mint = splitGlobalIds(() => lines.filter(line => isRootedType(typeOf(line))).map(readLeadingGuid));
    const replaced = new Map<number, string[]>();
    for (const { relId } of settled) {
      const record = records.get(relId)!, part = own.get(relId);
      const original = readLeadingGuid(`${record.prefix}${record.slots.join(',')}${record.suffix}`) ?? `#${relId}`;
      const written = part === undefined ? [] : [withSlots(record, {
        [RELATING_PROPERTY_DEFINITION]: `#${part.setIds[0]}`,
        ...(listsAll(relations.get(relId)!.related, part) ? {} : { [RELATED_OBJECTS]: referenceList(part.related) }),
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
    const output = lines.flatMap(line => (typeOf(line) === RELATION ? replaced.get(idOf(line)) : undefined) ?? [line]);
    lines.length = 0;
    for (const line of output) lines.push(line);
    this.rest.clear();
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
        const type = typeOf(line);
        if (type !== 'IFCPROPERTYSET' && type !== 'IFCELEMENTQUANTITY') continue;
        const name = stepString(readStepSlots(line)?.slots[2]);
        if (name !== null) labels.set(idOf(line), setLabel(type === 'IFCPROPERTYSET' ? 'property' : 'quantity', decodeIfcString(name.replace(/''/g, "'"))));
      }
    }
    return labels.get(setId) ?? null;
  };
}

const referenceList = (ids: readonly number[]): string => `(${ids.map(id => `#${id}`).join(',')})`;

function withSlots(record: StepRecordSlots, values: Readonly<Record<number, string>>): string {
  return `${record.prefix}${record.slots.map((slot, i) => values[i] ?? slot).join(',')}${record.suffix}`;
}

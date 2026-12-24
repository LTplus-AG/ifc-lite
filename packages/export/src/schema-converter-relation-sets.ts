/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * An `IfcRelDefinesByProperties` over several sets, converted to IFC2X3 (#14665).
 *
 * IFC4 and IFC4X3 let one relation name several sets as
 * `IFCPROPERTYSETDEFINITIONSET((#a,#b))`; in IFC2X3 it names exactly one. The
 * relation keeps the first set, its number and its GlobalId, and every other
 * set gets a relation of its own right after it, once the file's GlobalIds and
 * highest number are known. A list of one set is written as that set.
 *
 * `StepExporter` divides its relations before they are converted, by element as
 * well (`step-relation-splits.ts`), so there is nothing left to do here for one
 * it writes; `MergedExporter` has only this. The Rust twin is
 * `schema_relation_sets.rs`.
 */

import { deterministicGlobalId } from '@ifc-lite/parser';
import { readLeadingGuid } from './merged-guid.js';
import { readStepSlots } from './step-argument-parser.js';
import { namesOnlyReferences, slotReferences } from './step-reference-list-slot.js';
import { stepRecordHead } from './step-record-frame.js';
import { skipStepTrivia } from './step-slot-grammar.js';

const RELATION = 'IFCRELDEFINESBYPROPERTIES';
const RELATED_OBJECTS = 4;
const RELATING_PROPERTY_DEFINITION = 5;

/**
 * GlobalIds for the relations a split adds. Each is named from the original's
 * GlobalId and what the relation holds, so exporting the same model twice
 * writes the same one; a name `taken` by a relation of the file, which can be
 * the result of an earlier split, is passed over.
 */
export function splitGlobalIds(
  taken: () => Iterable<string | null>,
): (original: string, part: { readonly related: readonly number[]; readonly setIds: readonly number[] }) => string {
  let used: Set<string | null> | undefined;
  return (original, { related, setIds }) => {
    used ??= new Set(taken());
    const seed = `rel-split|${original}|${related.join()}|${setIds.join()}`;
    let globalId = deterministicGlobalId(seed);
    for (let n = 1; used.has(globalId); n++) globalId = deterministicGlobalId(`${seed}|${n}`);
    used.add(globalId);
    return globalId;
  };
}

function isRelation(line: string): boolean {
  const head = stepRecordHead(line);
  return head !== null && line.slice(head.typeStart, head.typeEnd).toUpperCase() === RELATION;
}

function idOf(line: string): number {
  return Number(/^#\s*(\d+)/.exec(line.slice(Math.max(skipStepTrivia(line, 0), 0)))?.[1]);
}

/** The relations of one export that still need one more for each further set they name. */
export class RelationSetSplits {
  /** Relation -> its sets after the first. */
  private readonly rest = new Map<number, readonly number[]>();

  /** `divides`: the export calls {@link finish}. Without it a list keeps all its
   * sets, spelled `(#a,#b)`: a content key must tell two relations apart by all of them. */
  constructor(public divides: boolean) {}

  apply(line: string, toSchema: string, maxReferenceId?: number): string {
    if (toSchema !== 'IFC2X3' || !isRelation(line)) return line;
    const record = readStepSlots(line, maxReferenceId);
    const definition = record?.slots[RELATING_PROPERTY_DEFINITION];
    if (!record || definition === undefined) return line;
    // An empty list, and one holding anything but references, are for `ValueForms` to report.
    const sets = namesOnlyReferences(definition) ? [...new Set(slotReferences(definition))] : [];
    if (sets.length === 0) return line;
    const slots = [...record.slots];
    const divided = sets.length === 1 || this.divides;
    slots[RELATING_PROPERTY_DEFINITION] = divided ? `#${sets[0]}` : `(${sets.map(id => `#${id}`).join(',')})`;
    if (divided && sets.length > 1) this.rest.set(idOf(line), sets.slice(1));
    return `${record.prefix}${slots.join(',')}${record.suffix}`;
  }

  /** Write the relations for the further sets, numbered from `firstAvailableId`; the next free number. */
  finish(lines: string[], firstAvailableId: number, maxReferenceId?: number): number {
    if (this.rest.size === 0) return firstAvailableId;
    let next = firstAvailableId;
    for (const line of lines) next = Math.max(next, (idOf(line) || 0) + 1);
    const mint = splitGlobalIds(() => lines.filter(isRelation).map(readLeadingGuid));
    const written = lines.flatMap(line => {
      const id = idOf(line);
      const rest = this.rest.get(id);
      const record = rest && readStepSlots(line, maxReferenceId);
      if (!record) return [line];
      const related = slotReferences(record.slots[RELATED_OBJECTS]);
      const original = readLeadingGuid(line) ?? `#${id}`;
      return [line, ...rest.map(setId => {
        const slots = [...record.slots];
        slots[0] = `'${mint(original, { related, setIds: [setId] })}'`;
        slots[RELATING_PROPERTY_DEFINITION] = `#${setId}`;
        return `#${next++}=${RELATION}(${slots.join(',')});`;
      })];
    });
    lines.length = 0;
    for (const line of written) lines.push(line);
    this.rest.clear();
    return next;
  }
}

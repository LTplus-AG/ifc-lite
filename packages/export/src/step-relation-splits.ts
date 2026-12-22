/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * How an `IfcRelDefinesByProperties` is written once some of its elements have
 * their own copy of, or no longer carry, some of its property sets (#5794).
 *
 * One relation can name several sets (#14583), and an edit takes an element off
 * ONE of them. So the list is cut wherever the elements that still carry the
 * sets change: the relation keeps the first run of sets, and every further run
 * gets a relation of its own. Each set stays named by one record, no element
 * gains or loses a set the session did not touch, and the sets keep their
 * order, which decides between two of the same name.
 */

import type { ExportPass, StepExportOptions } from './step-export-types.js';
import type { PropertySetContext } from './step-property-set-readers.js';
import { nativeSetLine } from './step-native-set-record.js';
import { readStepSlots, replaceStepArgument } from './step-argument-parser.js';
import { filterHiddenRefsFromRelationshipLine } from './reference-line-filter.js';
import { withReferences } from './step-reference-list-slot.js';

const RELATED_OBJECTS = 4;
const RELATING_PROPERTY_DEFINITION = 5;

/** What an effective `IfcRelDefinesByProperties` names. */
export interface DefinedRelation {
  readonly related: readonly number[];
  readonly setIds: readonly number[];
}

export interface RelationSplit {
  /** The related objects the relation's own line gives up. */
  readonly leaving: ReadonlySet<number>;
  /** The sets its own line keeps, or `null` when it keeps them all. */
  readonly setIds: readonly number[] | null;
  /** The relations written beside it. */
  readonly parts: readonly DefinedRelation[];
}

/**
 * The split of `relation` after `detached` (set id → the elements taken off
 * it), or `null` when no surviving element is left on any of its sets.
 */
export function splitRelation(
  relation: DefinedRelation,
  detached: ReadonlyMap<number, ReadonlySet<number>>,
  survives: (id: number) => boolean,
): RelationSplit | null {
  const related = [...new Set(relation.related)];
  const all = [...new Set(relation.setIds)];
  // A set that is not written is no reason to split; a relation naming nothing else keeps its line for the output filter to judge.
  const written = all.filter(survives);
  const live = written.length > 0 ? written : all;
  const runs: { key: string; off: ReadonlySet<number>; setIds: number[] }[] = [];
  for (const setId of live) {
    const off = detached.get(setId) ?? new Set<number>();
    if (!related.some(id => !off.has(id) && survives(id))) continue;
    const key = related.filter(id => off.has(id)).join();
    const last = runs.at(-1);
    if (last?.key === key) last.setIds.push(setId);
    else runs.push({ key, off, setIds: [setId] });
  }
  if (runs.length === 0) return null;
  const [own, ...rest] = runs;
  return {
    leaving: own.off,
    setIds: own.setIds.length === live.length ? null : own.setIds,
    parts: rest.map(({ off, setIds }) => ({ related: related.filter(id => !off.has(id) && survives(id)), setIds })),
  };
}

/** The relation's own line after its split. `null` when nothing would remain,
 * which {@link splitRelation} rules out for the effective relation; the caller
 * withholds the line in that case. */
export function narrowSplitRelation(pass: ExportPass, relId: number, line: string): string | null {
  const split = pass.relationSplits.get(relId);
  if (!split) return line;
  const narrowed = split.leaving.size === 0 ? line : filterHiddenRefsFromRelationshipLine(line, id => split.leaving.has(id));
  if (narrowed === null || split.setIds === null) return narrowed;
  const definition = readStepSlots(narrowed)?.slots[RELATING_PROPERTY_DEFINITION];
  return definition === undefined ? null : replaceStepArgument(narrowed, RELATING_PROPERTY_DEFINITION, withReferences(definition, split.setIds));
}

/** The lines of the relations the splits add, in the source schema: each a copy of the relation it was split from, with its own GlobalId. */
export function splitRelationLines(
  pass: ExportPass,
  options: StepExportOptions,
  ctx: PropertySetContext,
  freshGlobalId: () => string,
  isOmittedFromOutput: (id: number) => boolean,
): string[] {
  const lines: string[] = [];
  for (const [relId, { parts }] of pass.relationSplits) {
    // A delta leaves the source relation, and so every set it names, as the file has it.
    if (parts.length === 0 || (options.deltaOnly === true && !pass.isOverlayCreated(relId))) continue;
    const slots = readStepSlots(nativeSetLine(ctx, relId, pass.sourceSchema, pass.modifiedAttributes.get(relId)))?.slots;
    if (!slots) continue; // the relation's own line is withheld for the same reason
    for (const { related, setIds } of parts) {
      const args = [...slots];
      args[0] = `'${freshGlobalId()}'`;
      args[RELATED_OBJECTS] = `(${related.map(id => `#${id}`).join(',')})`;
      args[RELATING_PROPERTY_DEFINITION] = withReferences(slots[RELATING_PROPERTY_DEFINITION], setIds);
      const line = filterHiddenRefsFromRelationshipLine(
        `#${ctx.allocateExpressId()}=IFCRELDEFINESBYPROPERTIES(${args.join(',')});`, isOmittedFromOutput);
      if (line !== null) lines.push(line); // an omitted OwnerHistory withholds the relation's own line too, with a warning
    }
  }
  return lines;
}

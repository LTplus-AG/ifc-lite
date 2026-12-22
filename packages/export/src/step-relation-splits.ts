/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * How an `IfcRelDefinesByProperties` is written once some of its elements have
 * their own copy of, or no longer carry, some of its property sets (#5794).
 *
 * One relation can name several sets (#14583), and an edit takes an element off
 * ONE of them. Only that element leaves: it gets a relation of its own for the
 * sets it keeps, written right after the original. Every element the session
 * did not touch stays on the original, which keeps all its sets, so nothing
 * about it can change, in whatever order a reader takes the relations. With no
 * such element left, the original serves the first edited ones instead.
 *
 * A set can then be named by two relations, as IFC4 allows
 * (`IfcPropertySetDefinition.DefinesOccurrence` is `SET [0:?]`); IFC2X3 has no
 * relation naming several sets. An edited element's own sets can change places
 * for a reader that sorts by record number: the new relation has a high one.
 */

import { deterministicGlobalId } from '@ifc-lite/parser';
import type { ExportPass } from './step-export-types.js';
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

/** A relation a split adds. */
export interface RelationPart extends DefinedRelation {
  readonly globalId: string;
}

export interface RelationSplit {
  /** The related objects the relation's own line gives up. */
  readonly leaving: ReadonlySet<number>;
  /** The sets its own line keeps, or `null` when it keeps them all. */
  readonly setIds: readonly number[] | null;
  /** The relations written beside it. */
  readonly parts: readonly RelationPart[];
}

/**
 * The split of `relation` after `detached` (set id → the elements taken off
 * it), or `null` when no surviving element is left on any of its sets.
 */
export function splitRelation(
  relation: DefinedRelation,
  detached: ReadonlyMap<number, ReadonlySet<number>>,
  survives: (id: number) => boolean,
  mintGlobalId: (part: DefinedRelation) => string,
): RelationSplit | null {
  const all = [...new Set(relation.setIds)];
  // A set that is not written is no reason to split; a relation naming nothing else keeps its line for the output filter to judge.
  const written = all.filter(survives);
  const live = written.length > 0 ? written : all;
  // The surviving elements by the sets they lost; those that lost none come first.
  const untouched: DefinedRelation & { related: number[] } = { related: [], setIds: live };
  const edited = new Map<string, DefinedRelation & { related: number[] }>();
  const leaving = new Set<number>();
  for (const id of new Set(relation.related)) {
    const setIds = live.filter(setId => !detached.get(setId)?.has(id));
    if (setIds.length < live.length) leaving.add(id);
    if (setIds.length === 0 || !survives(id)) continue;
    const key = setIds.join();
    const group = setIds.length === live.length ? untouched : edited.get(key);
    if (group) group.related.push(id);
    else edited.set(key, { related: [id], setIds });
  }
  const [own, ...rest] = [untouched, ...edited.values()].filter(group => group.related.length > 0);
  if (own === undefined) return null;
  for (const id of own.related) leaving.delete(id);
  return {
    leaving,
    setIds: own === untouched ? null : own.setIds,
    parts: rest.map(part => ({ ...part, globalId: mintGlobalId(part) })),
  };
}

/**
 * GlobalIds for the relations a split adds. Each is named from the original's
 * GlobalId and what the relation holds, so exporting the same model twice
 * writes the same one; a name `taken` by a relation of the file, which can be
 * the result of an earlier split, is passed over.
 */
export function splitGlobalIds(taken: () => Iterable<string | null>): (original: string, part: DefinedRelation) => string {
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

/**
 * The lines of the relations the split of `relId` adds, in the source schema
 * and counted as new. `line` is the relation's own one BEFORE its split: each
 * is a copy of it with its own GlobalId, elements and sets.
 */
export function splitRelationLines(
  pass: ExportPass,
  relId: number,
  line: string,
  allocateExpressId: () => number,
  isOmittedFromOutput: (id: number) => boolean,
): string[] {
  const parts = pass.relationSplits.get(relId)?.parts ?? [];
  const slots = parts.length > 0 ? readStepSlots(line)?.slots : undefined;
  if (!slots) return [];
  const lines: string[] = [];
  for (const { globalId, related, setIds } of parts) {
    const args = [...slots];
    args[0] = `'${globalId}'`;
    args[RELATED_OBJECTS] = `(${related.map(id => `#${id}`).join(',')})`;
    args[RELATING_PROPERTY_DEFINITION] = withReferences(args[RELATING_PROPERTY_DEFINITION], setIds);
    const part = filterHiddenRefsFromRelationshipLine(`#${allocateExpressId()}=IFCRELDEFINESBYPROPERTIES(${args.join(',')});`, isOmittedFromOutput);
    if (part !== null) lines.push(part);
  }
  pass.newEntityCount += lines.length;
  return lines;
}

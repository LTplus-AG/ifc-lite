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
 * (`IfcPropertySetDefinition.DefinesOccurrence` is `SET [0:?]`). The new
 * relation has a high record number, so the order of the sets holds only as long
 * as the relations keep their order in the file: a later save
 * (`propertyRelationsInFileOrder`) and the subset export see to that (#14588).
 *
 * Every relation this export writes or rewrites spells several sets as the
 * typed `IFCPROPERTYSETDEFINITIONSET((#a,#b))` (#14588): one the session
 * created (copy, split, rooms) holds them as a plain list. IFC2X3 has no such
 * set, so there each set of a relation gets a relation of its own, for all the
 * elements of that relation that carry it. Two relations of the session that
 * name the same set, as a copy and its source do, still both name it.
 */

import { deterministicGlobalId } from '@ifc-lite/parser';
import type { ExportPass, StepExportOptions } from './step-export-types.js';
import { isRootedType, readLeadingGuid } from './merged-guid.js';
import { entityLineText, type PropertySetContext } from './step-property-set-readers.js';
import { readStepSlots, replaceStepArgument } from './step-argument-parser.js';
import { filterHiddenRefsFromRelationshipLine } from './reference-line-filter.js';
import { typedPropertyDefinitions, withPropertyDefinitions } from './step-reference-list-slot.js';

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
 * `bySet`: one relation per set (IFC2X3).
 */
export function splitRelation(
  relation: DefinedRelation,
  detached: ReadonlyMap<number, ReadonlySet<number>>,
  survives: (id: number) => boolean,
  mintGlobalId: (part: DefinedRelation) => string,
  bySet = false,
): RelationSplit | null {
  const all = [...new Set(relation.setIds)];
  // A set that is not written is no reason to split; a relation naming nothing else keeps its line for the output filter to judge.
  const written = all.filter(survives);
  const live = written.length > 0 ? written : all;
  if (bySet) {
    const related = [...new Set(relation.related)];
    const [own, ...rest] = live
      .map(setId => ({ related: related.filter(id => survives(id) && !detached.get(setId)?.has(id)), setIds: [setId] }))
      .filter(group => group.related.length > 0);
    if (own === undefined) return null;
    return {
      leaving: detached.get(own.setIds[0]) ?? new Set(),
      setIds: own.setIds,
      parts: rest.map(part => ({ ...part, globalId: mintGlobalId(part) })),
    };
  }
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
 * writes the same one; a name `taken` by a record of the file, which can be
 * the result of an earlier split, is passed over.
 */
function splitGlobalIds(taken: () => Iterable<string | null>): (original: string, part: DefinedRelation) => string {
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

/** The text an authored value is written as: a plain string, or one marked as literal text (`stepString`). */
function textOf(value: unknown): string | null {
  if (typeof value === 'string') return value;
  return value !== null && typeof value === 'object' && 'literal' in value && typeof value.literal === 'string' ? value.literal : null;
}

/**
 * {@link splitGlobalIds} beside the GlobalId of every rooted record of the
 * model (#14648) and those this export already minted. A record this export
 * withholds counts too: the set or relation that replaces it can keep its
 * GlobalId. So does a GlobalId the session gave a record, beside the one it
 * had. Reading them waits for the first relation a split adds.
 */
export function splitRelationIds(pass: ExportPass, ctx: PropertySetContext): (relId: number, part: DefinedRelation) => string {
  const globalIdOf = (id: number): string | null => {
    const created = textOf(ctx.mutationView?.getNewEntity?.(id)?.attributes[0]);
    if (created !== null) return created;
    const text = entityLineText(ctx, id);
    return text === null ? null : readLeadingGuid(text);
  };
  const editedGlobalIds = function* (id: number): Generator<string> {
    if (!pass.effective.isOverlayCreated(id) && pass.effective.hasSourceMutation?.(id) === false) return;
    const positional = ctx.mutationView?.getPositionalMutationsForEntity?.(id)?.get(0);
    const named = ctx.mutationView?.getAttributeMutationsForEntity?.(id)?.find(({ name }) => name === 'GlobalId')?.value;
    for (const value of [positional, named]) {
      const text = textOf(value);
      if (text !== null) yield text;
    }
  };
  const mint = splitGlobalIds(function* () {
    for (const [type, ids] of pass.effective.byType) if (isRootedType(type)) for (const id of ids) {
      yield globalIdOf(id);
      yield* editedGlobalIds(id);
    }
    for (const { parts } of pass.relationSplits.values()) for (const { globalId } of parts) yield globalId;
  });
  return (relId, part) => mint(globalIdOf(relId) ?? `#${relId}`, part);
}

/**
 * Give each set of a relation written to IFC2X3 a relation of its own (#14588).
 * A record that no edit and no conversion touches stays as the file has it; a
 * list that names one set only is put right by {@link narrowSplitRelation}.
 */
export function splitRelationsForIfc2x3(
  pass: ExportPass,
  options: StepExportOptions,
  ctx: PropertySetContext,
  relations: ReadonlyMap<number, DefinedRelation>,
  survives: (id: number) => boolean,
): void {
  if (pass.schema !== 'IFC2X3') return;
  const mint = splitRelationIds(pass, ctx);
  for (const [relId, relation] of relations) {
    if (relation.setIds.length < 2 || pass.relationSplits.has(relId) || pass.skipRelationshipIds.has(relId)) continue;
    const rewritten = pass.isOverlayCreated(relId)
      || (options.deltaOnly !== true && (pass.converting || pass.effective.hasSourceMutation?.(relId) === true));
    const split = rewritten ? splitRelation(relation, new Map(), survives, part => mint(relId, part), true) : null;
    if (split) pass.relationSplits.set(relId, split);
  }
}

/** The line of a relation this export rewrites: several sets in the typed form, each once, and a lone one as a reference (#14588). */
function withTypedDefinitions(line: string): string {
  if (!/IFCRELDEFINESBYPROPERTIES/i.test(line)) return line;
  const record = readStepSlots(line);
  const definition = record?.type === 'IFCRELDEFINESBYPROPERTIES' ? record.slots[RELATING_PROPERTY_DEFINITION] : undefined;
  const typed = definition === undefined ? undefined : typedPropertyDefinitions(definition);
  return typed === undefined || typed === definition ? line : replaceStepArgument(line, RELATING_PROPERTY_DEFINITION, typed) ?? line;
}

/** The relation's own line after its split; `rewritten` when the session wrote or
 * edited it. `null` when nothing would remain, which {@link splitRelation} rules
 * out for the effective relation; the caller withholds the line in that case. */
export function narrowSplitRelation(pass: ExportPass, relId: number, line: string, rewritten: boolean): string | null {
  const split = pass.relationSplits.get(relId);
  // IFC2X3 has no list at all, not even of one set, so a conversion to it rewrites every relation.
  if (!split) return rewritten || (pass.converting && pass.schema === 'IFC2X3') ? withTypedDefinitions(line) : line;
  const narrowed = split.leaving.size === 0 ? line : filterHiddenRefsFromRelationshipLine(line, id => split.leaving.has(id));
  if (narrowed === null) return null;
  if (split.setIds === null) return withTypedDefinitions(narrowed);
  const definition = readStepSlots(narrowed)?.slots[RELATING_PROPERTY_DEFINITION];
  return definition === undefined ? null : replaceStepArgument(narrowed, RELATING_PROPERTY_DEFINITION, withPropertyDefinitions(definition, split.setIds));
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
    args[RELATING_PROPERTY_DEFINITION] = withPropertyDefinitions(args[RELATING_PROPERTY_DEFINITION], setIds);
    const part = filterHiddenRefsFromRelationshipLine(`#${allocateExpressId()}=IFCRELDEFINESBYPROPERTIES(${args.join(',')});`, isOmittedFromOutput);
    if (part !== null) lines.push(part);
  }
  pass.newEntityCount += lines.length;
  return lines;
}

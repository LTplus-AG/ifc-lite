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
 * (`writtenSourceRecords`) and the subset export see to that (#14588, #14624).
 *
 * Every relation this export writes or rewrites spells several sets as the
 * typed `IFCPROPERTYSETDEFINITIONSET((#a,#b))` (#14588): one the session
 * created (copy, split, rooms) holds them as a plain list. IFC2X3 has no such
 * set and lets one relation at most name a set
 * (`IfcPropertySetDefinition.PropertyDefinitionOf` is `SET [0:1]`), so there
 * every relation names one set, and relations that name the same one, as a copy
 * and its source do, become one ({@link splitRelationsForIfc2x3}, #14635).
 */

import { deterministicGlobalId } from '@ifc-lite/parser';
import type { ExportPass, StepExportOptions } from './step-export-types.js';
import { isRootedType, readLeadingGuid } from './merged-guid.js';
import { entityLineText, type PropertySetContext } from './step-property-set-readers.js';
import { readStepSlots, replaceStepArgument } from './step-argument-parser.js';
import { filterHiddenRefsFromRelationshipLine } from './reference-line-filter.js';
import { writtenRelationLine } from './step-property-set-index.js';
import { warnAboutElements, warnAboutRecords } from './record-warnings.js';
import { droppedRelationEditWarning, settleSetOrder, type MergedRelation } from './step-relation-set-order.js';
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
  /** The whole list its line names instead, when it takes over elements of other relations or listed one twice (#14635); else `null`. */
  readonly related: readonly number[] | null;
  /** The sets its own line keeps, or `null` when it keeps them all. */
  readonly setIds: readonly number[] | null;
  /** The relations written beside it. */
  readonly parts: readonly RelationPart[];
}

/** The sets of `relation` this export writes. One naming nothing else keeps its line for the output filter to judge. */
function liveSets(relation: DefinedRelation, survives: (id: number) => boolean): readonly number[] {
  const all = [...new Set(relation.setIds)];
  const written = all.filter(survives);
  return written.length > 0 ? written : all;
}

/** One group per set of `relation`: the surviving elements still on it. A set with none has no group. */
function groupsBySet(
  relation: DefinedRelation,
  detached: ReadonlyMap<number, ReadonlySet<number>>,
  survives: (id: number) => boolean,
): DefinedRelation[] {
  const related = [...new Set(relation.related)].filter(survives);
  return liveSets(relation, survives)
    .map(setId => ({ related: related.filter(id => !detached.get(setId)?.has(id)), setIds: [setId] }))
    .filter(group => group.related.length > 0);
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
  if (bySet) {
    const [own, ...rest] = groupsBySet(relation, detached, survives);
    if (own === undefined) return null;
    return {
      leaving: detached.get(own.setIds[0]) ?? new Set(),
      related: null,
      setIds: own.setIds,
      parts: rest.map(part => ({ ...part, globalId: mintGlobalId(part) })),
    };
  }
  // A set that is not written is no reason to split.
  const live = liveSets(relation, survives);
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
    related: null,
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
  return (original, part) => {
    const known = (used ??= new Set(taken()));
    const globalId = splitGlobalId(id => known.has(id), original, part);
    known.add(globalId);
    return globalId;
  };
}

/**
 * The GlobalId of a relation split off `original`: named from it and from what the relation holds, so every
 * export of a model writes the same one, and passed over while `isTaken` says a record has it. The one rule
 * the merged exporter (`merged-relation-splits.ts`) and the Rust writers (`step_log::split_global_id`) share.
 */
export function splitGlobalId(isTaken: (globalId: string) => boolean, original: string, { related, setIds }: DefinedRelation): string {
  const seed = `rel-split|${original}|${related.join()}|${setIds.join()}`;
  let globalId = deterministicGlobalId(seed);
  for (let n = 1; isTaken(globalId); n++) globalId = deterministicGlobalId(`${seed}|${n}`);
  return globalId;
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
 * Settle the relations written to IFC2X3 so that each names one set (#14588)
 * and each set is named by one of them, for every element that carries it
 * (#14635). Runs after the edits are settled: an element taken off a set is
 * already out of the relation it left, so it does not come back here.
 *
 * Which relation names a set follows one rule: in the order of the file, each relation
 * takes the first of its sets that no earlier one took, and keeps its record
 * and GlobalId for it. Created relations follow in overlay order. A reader
 * takes an element's sets in that same order (#14588). A relation left without
 * a set is not written. A set left without a relation gets a new one beside the
 * first that named it. An element's sets can change places, when an
 * earlier relation takes one over. Where two of them have the same name, their
 * sets go to later relations that keep the order, if the file has them (#14834):
 * elements that carry two sets in opposite orders cannot all keep theirs with one
 * relation for each set.
 *
 * Only relations this export rewrites take part. One that no edit and no
 * conversion touches stays as the file has it, and a delta writes no source
 * relation, so there only the created ones come together. A list that names one
 * set only is put right by {@link narrowSplitRelation}.
 */
export function splitRelationsForIfc2x3(
  pass: ExportPass,
  options: StepExportOptions,
  ctx: PropertySetContext,
  relations: ReadonlyMap<number, DefinedRelation>,
  survives: (id: number) => boolean,
): void {
  if (pass.schema !== 'IFC2X3') return;
  const rewritten = [...relations].filter(([relId]) => !pass.skipRelationshipIds.has(relId) && survives(relId)
    && (pass.isOverlayCreated(relId) || (options.deltaOnly !== true
      && (pass.converting || pass.relationSplits.has(relId) || pass.effective.hasSourceMutation?.(relId) === true))));
  // A relation names each set once (`buildRelDefinesByPropertiesIndex`), so a second sighting is a second relation.
  const seen = new Set<number>(), shared = new Set<number>();
  for (const [, { setIds }] of rewritten) for (const setId of setIds) (seen.has(setId) ? shared : seen).add(setId);
  const involved = rewritten
    .filter(([, { related, setIds }]) => setIds.length > 1 || setIds.some(id => shared.has(id)) || new Set(related).size < related.length);

  const settled: Array<[number, DefinedRelation]> = [], merged: MergedRelation[] = [];
  for (const { relId, relation } of inFileOrder(pass, involved)) {
    // Nothing to write, or a line the output filter withholds for another reason, such as a deleted
    // OwnerHistory: it must not take the elements of a relation that is written.
    if (!relation.setIds.some(survives)) continue;
    const split = pass.relationSplits.get(relId);
    const groups: readonly DefinedRelation[] = split
      ? [{ related: relation.related.filter(id => survives(id) && !split.leaving.has(id)), setIds: split.setIds ?? relation.setIds }, ...split.parts]
      : groupsBySet(relation, new Map(), survives);
    if (groups.length === 0) continue;
    if (relation.setIds.some(id => shared.has(id)) && !isWritten(ctx, relId, survives)) continue;
    pass.relationSplits.delete(relId);
    settled.push([relId, relation]);
    merged.push({ relId, groups });
  }

  const { settled: { carried, setOf, added }, warnings } = settleSetOrder(ctx, merged, () => {
    const before = new Map(merged.map(relation => [relation.relId, relation]));
    const written = [...relations].filter(([relId]) => before.has(relId) || (!pass.skipRelationshipIds.has(relId) && survives(relId)
      && (options.deltaOnly !== true || pass.isOverlayCreated(relId))));
    return inFileOrder(pass, written).map(({ relId, relation }) => before.get(relId) ?? { relId, groups: [relation] });
  }, wanted => assignSets(merged, wanted));
  for (const { detail, elements } of warnings) {
    warnAboutElements(pass, elements, detail.message);
    pass.warningDetails.push(detail);
  }

  const mint = splitRelationIds(pass, ctx);
  for (const [relId, relation] of settled) {
    const setId = setOf.get(relId);
    const carriers = setId === undefined ? undefined : carried.get(setId)?.related;
    if (setId === undefined || carriers === undefined) {
      pass.skipRelationshipIds.add(relId);
      const dropped = droppedRelationEditWarning(ctx, relId);
      // The relation itself is not in the file: the line is of use while one of its elements is.
      if (dropped !== null) {
        warnAboutRecords(pass, relation.related, dropped.message);
        pass.warningDetails.push(dropped);
      }
      continue;
    }
    const listed = new Set(relation.related);
    const listIsComplete = listed.size === relation.related.length && [...carriers].every(id => listed.has(id));
    pass.relationSplits.set(relId, {
      leaving: new Set([...listed].filter(id => !carriers.has(id))),
      related: listIsComplete ? null : [...carriers],
      setIds: [setId],
      parts: (added.get(relId) ?? []).map(part => ({ ...part, globalId: mint(relId, part) })),
    });
  }
}

/** Which relation of `merged` names which set, by the rule of {@link splitRelationsForIfc2x3}; a set in `wanted` goes to that relation. */
export function assignSets(merged: readonly MergedRelation[], wanted: ReadonlyMap<number, number>) {
  /** Set → the elements that carry it, and the first relation naming it. */
  const carried = new Map<number, { readonly related: Set<number>; readonly first: number }>();
  /** Relation → the set its own line names; and every set so named. */
  const setOf = new Map<number, number>(), takenSets = new Set<number>();
  for (const { relId, groups } of merged) {
    for (const { related, setIds: [setId] } of groups) {
      let carriers = carried.get(setId);
      if (!carriers) carried.set(setId, carriers = { related: new Set(), first: wanted.get(setId) ?? relId });
      for (const id of related) carriers.related.add(id);
      if (setOf.has(relId) || takenSets.has(setId) || (wanted.get(setId) ?? relId) !== relId) continue;
      setOf.set(relId, setId);
      takenSets.add(setId);
    }
  }
  /** Relation → the relations written beside it, for the sets no relation has left to name. */
  const added = new Map<number, DefinedRelation[]>();
  for (const [setId, { related, first }] of carried) {
    if (takenSets.has(setId)) continue;
    const part = { related: [...related], setIds: [setId] };
    const parts = added.get(first);
    if (parts) parts.push(part);
    else added.set(first, [part]);
  }
  if (wanted.size > 0) for (const { relId, groups } of merged) {
    // The sets that have to go to one relation stay in the order it names them.
    const at = new Map(groups.map(({ setIds: [setId] }, i) => [setId, i]));
    added.get(relId)?.sort((a, b) => (at.get(a.setIds[0]) ?? 0) - (at.get(b.setIds[0]) ?? 0));
  }
  const home = new Map(Array.from(setOf, ([relId, setId]) => [setId, { relId, part: 0 }]));
  for (const [relId, parts] of added) parts.forEach(({ setIds: [setId] }, i) => home.set(setId, { relId, part: i + 1 }));
  return { carried, setOf, added, home };
}

/** Stable sort keeps created rows in effective.byType order, as createdRowsSnapshot writes them. */
function inFileOrder(pass: ExportPass, relations: Iterable<readonly [number, DefinedRelation]>): Array<{ relId: number; relation: DefinedRelation }> {
  return Array.from(relations, ([relId, relation]) => ({ relId, relation, at: pass.isOverlayCreated(relId) ? Infinity : pass.effective.get(relId)?.byteOffset ?? Infinity }))
    .sort((a, b) => a.at === b.at ? 0 : a.at - b.at);
}

/** Whether the output filter lets the relation's line through. */
function isWritten(ctx: PropertySetContext, relId: number, survives: (id: number) => boolean): boolean {
  const line = writtenRelationLine(ctx, relId);
  return line !== null && filterHiddenRefsFromRelationshipLine(line, id => !survives(id)) !== null;
}

const referenceList = (ids: readonly number[]): string => `(${ids.map(id => `#${id}`).join(',')})`;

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
  const narrowed = split.related !== null ? replaceStepArgument(line, RELATED_OBJECTS, referenceList(split.related))
    : split.leaving.size === 0 ? line : filterHiddenRefsFromRelationshipLine(line, id => split.leaving.has(id));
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
    args[RELATED_OBJECTS] = referenceList(related);
    args[RELATING_PROPERTY_DEFINITION] = withPropertyDefinitions(args[RELATING_PROPERTY_DEFINITION], setIds);
    const part = filterHiddenRefsFromRelationshipLine(`#${allocateExpressId()}=IFCRELDEFINESBYPROPERTIES(${args.join(',')});`, isOmittedFromOutput);
    if (part !== null) lines.push(part);
  }
  pass.newEntityCount += lines.length;
  return lines;
}

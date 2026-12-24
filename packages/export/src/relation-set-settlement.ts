/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which `IfcRelDefinesByProperties` names a property set in IFC2X3, where one
 * relation at most may (`IfcPropertySetDefinition.PropertyDefinitionOf` is
 * `SET [0:1]`, #14635). The one rule `StepExporter` and `MergedExporter` share;
 * the Rust twin is `relation_settlement.rs`.
 *
 * In the order of the file, each relation takes the first of its sets that no
 * earlier one took, and keeps its record and GlobalId for it. One left without
 * a set is not written. A set left without a relation gets a new one beside the
 * first that named it. Whatever names a set lists every element that carries it.
 */

import { deterministicGlobalId } from '@ifc-lite/parser';

/** What an `IfcRelDefinesByProperties` names. */
export interface DefinedRelation {
  readonly related: readonly number[];
  readonly setIds: readonly number[];
}

/** A relation in the order it is written, with what it names before it is settled. */
export interface NamedSets {
  readonly relId: number;
  readonly groups: readonly DefinedRelation[];
}

export interface Settlement {
  /** Relation → what its own line names. One that is not in it is not written. */
  readonly own: ReadonlyMap<number, DefinedRelation>;
  /** Relation → the relations to write right after it. */
  readonly added: ReadonlyMap<number, readonly DefinedRelation[]>;
  /** Set → the relation it stands with, and its place there. */
  readonly home: ReadonlyMap<number, { readonly relId: number; readonly part: number }>;
}

/** The sets that two of `relations` name; each relation lists a set once. */
export function sharedSets(relations: Iterable<DefinedRelation>): ReadonlySet<number> {
  const seen = new Set<number>(), shared = new Set<number>();
  for (const { setIds } of relations) for (const setId of setIds) (seen.has(setId) ? shared : seen).add(setId);
  return shared;
}

/** Whether `relation` takes part: it is over several sets, over a set another one names, or lists an element twice. */
export const isInvolved = ({ related, setIds }: DefinedRelation, shared: ReadonlySet<number>): boolean =>
  setIds.length > 1 || setIds.some(id => shared.has(id)) || new Set(related).size < related.length;

/** Settle `relations`, given in the order they are written, one group per set. */
export function settleRelations(relations: readonly NamedSets[]): Settlement {
  /** Set → the elements that carry it, and the first relation naming it. */
  const carried = new Map<number, { readonly related: Set<number>; readonly first: number }>();
  const setOf = new Map<number, number>(), takenSets = new Set<number>();
  for (const { relId, groups } of relations) {
    for (const { related, setIds: [setId] } of groups) {
      let carriers = carried.get(setId);
      if (!carriers) carried.set(setId, carriers = { related: new Set(), first: relId });
      for (const id of related) carriers.related.add(id);
      if (setOf.has(relId) || takenSets.has(setId)) continue;
      setOf.set(relId, setId);
      takenSets.add(setId);
    }
  }
  const own = new Map<number, DefinedRelation>(), added = new Map<number, DefinedRelation[]>();
  const home = new Map<number, { relId: number; part: number }>();
  for (const [relId, setId] of setOf) {
    own.set(relId, { related: [...carried.get(setId)?.related ?? []], setIds: [setId] });
    home.set(setId, { relId, part: 0 });
  }
  for (const [setId, { related, first }] of carried) {
    if (takenSets.has(setId)) continue;
    const parts = added.get(first) ?? [];
    added.set(first, parts);
    parts.push({ related: [...related], setIds: [setId] });
    home.set(setId, { relId: first, part: parts.length });
  }
  return { own, added, home };
}

/** Whether the list `related` holds every element of `own`, each once: the relation can then keep its own spelling of it. */
export function listsAll(related: readonly number[], own: DefinedRelation): boolean {
  const listed = new Set(related);
  return listed.size === related.length && own.related.every(id => listed.has(id));
}

/**
 * GlobalIds for the relations a split adds. Each is named from the original's
 * GlobalId and what the relation holds, so exporting the same model twice
 * writes the same one; a name `taken` by a record of the file, which can be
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

const NAMED_ELEMENTS = 10;

/** What a warning calls the set named `name`. */
export const setLabel = (kind: 'property' | 'quantity', name: string): string => `${kind} sets named "${name}"`;

/**
 * One warning for each name that two swapped sets of an element share. `home`
 * is the relation that names a set after the merge; one that is not in it stays
 * with the relation that names it. `all` is only called when a set has moved,
 * and gives every relation written, in file order. `labelOf` says what a set is,
 * as {@link setLabel} spells it.
 */
export function swappedSetWarnings(
  labelOf: (setId: number) => string | null,
  merged: readonly NamedSets[],
  home: ReadonlyMap<number, { readonly relId: number; readonly part: number }>,
  all: () => Iterable<NamedSets>,
): string[] {
  const affected = new Set<number>();
  for (const { relId, groups } of merged) {
    for (const { related, setIds } of groups) {
      if (setIds.some(id => (home.get(id)?.relId ?? relId) !== relId)) for (const id of related) affected.add(id);
    }
  }
  if (affected.size === 0) return [];

  const relations = [...all()];
  const position = new Map(relations.map(({ relId }, i) => [relId, i]));
  const movable = new Set(merged.map(({ relId }) => relId));
  /** Element → its sets in the order they were read, each with its place after the merge. */
  const placed = new Map<number, Map<number, readonly [relation: number, part: number]>>();
  relations.forEach(({ relId, groups }, i) => groups.forEach(({ related, setIds }, part) => {
    for (const element of related) {
      if (!affected.has(element)) continue;
      let sets = placed.get(element);
      if (!sets) placed.set(element, sets = new Map());
      setIds.forEach((setId, k) => {
        const to = movable.has(relId) ? home.get(setId) : undefined;
        const place = to ? [position.get(to.relId) ?? i, to.part] as const : [i, part + k] as const;
        const known = sets.get(setId);
        if (!known || isBefore(place, known)) sets.set(setId, place);
      });
    }
  }));

  const names = new Map<number, string | null>();
  const nameOf = (setId: number): string | null => {
    let name = names.get(setId);
    if (name === undefined) {
      name = labelOf(setId);
      names.set(setId, name);
    }
    return name;
  };
  const swapped = new Map<string, number[]>();
  for (const [element, sets] of placed) {
    if (sets.size < 2) continue;
    const last = new Map<string, readonly [number, number]>(), reported = new Set<string>();
    for (const [setId, place] of sets) {
      const name = nameOf(setId);
      if (name === null) continue;
      const previous = last.get(name);
      if (previous && isBefore(place, previous) && !reported.has(name)) {
        reported.add(name);
        const elements = swapped.get(name);
        if (elements) elements.push(element);
        else swapped.set(name, [element]);
      }
      last.set(name, place);
    }
  }
  return Array.from(swapped, ([name, elements]) => {
    const more = elements.length - NAMED_ELEMENTS;
    const list = elements.slice(0, NAMED_ELEMENTS).map(id => `#${id}`).join(', ') + (more > 0 ? ` and ${more} more` : '');
    return `IFC2X3 lets only one relation name a set, so the ${name} changed places on ${list}. All of them were written, but an edit by that name can now reach a different one.`;
  });
}

const isBefore = (a: readonly [number, number], b: readonly [number, number]): boolean =>
  a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);

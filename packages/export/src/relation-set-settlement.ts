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
import type { MergedRelation } from './step-relation-set-order.js';

/** What an `IfcRelDefinesByProperties` names. */
export interface DefinedRelation {
  readonly related: readonly number[];
  readonly setIds: readonly number[];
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

/** Which relation of `merged` names which set, with a set in `wanted` assigned to the requested relation. */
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

/** Whether the list `related` holds every element of `carriers`, each once: the relation can then keep its own spelling of it. */
export function listsAll(related: readonly number[], carriers: Iterable<number>): boolean {
  const listed = new Set(related);
  return listed.size === related.length && [...carriers].every(id => listed.has(id));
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

/** What a warning calls the set named `name`. */
export const setLabel = (kind: 'property' | 'quantity', name: string): string => `${kind} sets named "${name}"`;

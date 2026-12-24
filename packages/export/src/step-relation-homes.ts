/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MergedRelation } from './step-relation-set-order.js';

/** Where a relation names a set: its place among the relations, and that of the set in it. */
interface Naming {
  readonly relation: number;
  readonly relId: number;
  readonly index: number;
}

/** The sets with one name that elements read one after the other. */
interface Order {
  readonly before: Map<number, Set<number>>;
  readonly after: Map<number, Set<number>>;
}

/**
 * For the sets of `swaps`, and every set tied to them by a shared name on an
 * element, the relation each has to go to so that every element reads them in
 * the order of the file (#14834). Each set takes the first relation naming it
 * that comes after those of the sets read before it; if that leaves one without
 * a relation, no choice of relations works. Sets that elements carry in opposite
 * orders have no such choice either, and neither kind is in the answer.
 */
export function homesInOrder(
  swaps: readonly { readonly name: string; readonly first: number }[],
  merged: readonly MergedRelation[],
  relations: readonly MergedRelation[],
  nameOf: (setId: number) => string | null,
): Map<number, number> {
  const { order, namings } = readOrder(new Set(swaps.map(({ name }) => name)), relations, nameOf);
  const movable = new Set(merged.map(({ relId }) => relId));
  const homes = new Map<number, number>();
  const visited = new Set<number>();
  for (const { first } of swaps) {
    if (visited.has(first)) continue;
    const tied = tiedSets(first, order);
    for (const setId of tied) visited.add(setId);
    const chosen = chooseHomes(tied, order, setId => {
      const all = namings.get(setId) ?? [];
      const free = all.filter(({ relId }) => movable.has(relId));
      return free.length > 0 ? free : all.slice(0, 1);
    });
    for (const [setId, { relId }] of chosen ?? []) if (movable.has(relId)) homes.set(setId, relId);
  }
  return homes;
}

/** Which of the sets called one of `names` an element reads before which, and the relations naming each. */
function readOrder(
  names: ReadonlySet<string>,
  relations: readonly MergedRelation[],
  nameOf: (setId: number) => string | null,
): { order: Order; namings: Map<number, Naming[]> } {
  const namings = new Map<number, Naming[]>();
  const read = new Map<number, Map<string, Set<number>>>();
  relations.forEach(({ relId, groups }, relation) => {
    let index = 0;
    for (const { related, setIds } of groups) for (const setId of setIds) {
      const name = nameOf(setId);
      if (name === null || !names.has(name)) continue;
      entry(namings, setId, () => []).push({ relation, relId, index: index++ });
      for (const element of related) entry(entry(read, element, () => new Map()), name, () => new Set()).add(setId);
    }
  });
  const order: Order = { before: new Map(), after: new Map() };
  for (const byName of read.values()) for (const sets of byName.values()) {
    let previous: number | undefined;
    for (const setId of sets) {
      if (previous !== undefined) {
        entry(order.after, previous, () => new Set()).add(setId);
        entry(order.before, setId, () => new Set()).add(previous);
      }
      previous = setId;
    }
  }
  return { order, namings };
}

function tiedSets(start: number, { before, after }: Order): Set<number> {
  const tied = new Set([start]);
  // A Set visits what is added to it on the way.
  for (const setId of tied) for (const side of [before, after]) for (const other of side.get(setId) ?? []) tied.add(other);
  return tied;
}

/** The first naming of each set that comes after those of the sets before it, or `null` when a set has none. */
function chooseHomes(sets: ReadonlySet<number>, { before, after }: Order, candidates: (setId: number) => readonly Naming[]): Map<number, Naming> | null {
  const waiting = new Map(Array.from(sets, setId => [setId, before.get(setId)?.size ?? 0]));
  const ready = [...sets].filter(setId => waiting.get(setId) === 0);
  const chosen = new Map<number, Naming>();
  for (const setId of ready) {
    const earlier = [...before.get(setId) ?? []].flatMap(id => chosen.get(id) ?? []);
    const home = candidates(setId).find(({ relation, index }) =>
      earlier.every(other => other.relation < relation || (other.relation === relation && other.index < index)));
    if (!home) return null;
    chosen.set(setId, home);
    for (const next of after.get(setId) ?? []) {
      const left = (waiting.get(next) ?? 0) - 1;
      waiting.set(next, left);
      if (left === 0) ready.push(next);
    }
  }
  // Sets in a circle never become ready.
  return chosen.size === sets.size ? chosen : null;
}

function entry<K, V>(map: Map<K, V>, key: K, create: () => V): V {
  let value = map.get(key);
  if (value === undefined) map.set(key, value = create());
  return value;
}

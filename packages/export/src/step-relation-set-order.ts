/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What bringing the relations of one set together for IFC2X3 can cost, said in
 * the export's warnings (#14635): two sets of an element that have the same name
 * change places (a reader takes the sets in the order of their relations, and an
 * edit by name reaches the first one), or a relation goes that the session edited.
 */

import { getCurrentQuantitySetName, getPropertySetName, type PropertySetContext } from './step-property-set-readers.js';
import { attributeEdit } from './step-native-set-record.js';
import type { DefinedRelation } from './step-relation-splits.js';

/** A relation in the order it is written, with what it named before the merge. */
export interface MergedRelation {
  readonly relId: number;
  readonly groups: readonly DefinedRelation[];
}

const NAMED_ELEMENTS = 10;

/**
 * One warning for each name that two swapped sets of an element share, with
 * all elements it is about. `home`
 * is the relation that names a set after the merge; one that is not in it stays
 * with the relation that names it. `all` is only called when a set has moved,
 * and gives every relation written, in file order.
 */
export function swappedSetWarnings(
  ctx: PropertySetContext,
  merged: readonly MergedRelation[],
  home: ReadonlyMap<number, { readonly relId: number; readonly part: number }>,
  all: () => Iterable<MergedRelation>,
): { message: string; elements: readonly number[] }[] {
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
      const property = getPropertySetName(ctx, setId);
      const quantity = property === null ? getCurrentQuantitySetName(ctx, setId) : null;
      name = property !== null ? `property sets named "${property}"` : quantity !== null ? `quantity sets named "${quantity}"` : null;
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
    const message = `IFC2X3 lets only one relation name a set, so the ${name} changed places on ${list}. All of them were written, but an edit by that name can now reach a different one.`;
    return { message, elements };
  });
}

const isBefore = (a: readonly [number, number], b: readonly [number, number]): boolean =>
  a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);

/** The warning for relation `relId`, which is not written, when that loses a Name or Description the session gave it; else `null`. */
export function droppedRelationEditWarning(ctx: PropertySetContext, relId: number): string | null {
  const view = ctx.mutationView;
  if (view === null) return null;
  const lost = ([[2, 'Name'], [3, 'Description']] as const).flatMap(([slot, name]) => {
    const value = attributeEdit(view, relId, slot, name);
    return typeof value === 'string' && value !== '' ? [`${name} ${JSON.stringify(value)}`] : [];
  });
  return lost.length === 0 ? null
    : `IFC2X3 lets only one relation name a set, so #${relId} was joined with another relation. Its edited ${lost.join(' and ')} ${lost.length > 1 ? 'were' : 'was'} not written.`;
}

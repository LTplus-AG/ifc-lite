/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The row keys of `Q:Extra` start like those of `Q`, so undoing an edit of `Q`
 * must leave them alone (#14584). `Q` with the member `Extra:A` has the very key
 * of `Q:Extra` with `A`: there the owner is not certain, and the row counts as
 * one of `Q`.
 */

import type { QuantitySet } from '@ifc-lite/data';
import { sameOverlayValue } from './overlay-value-equality.js';
import type { Mutation, QuantityMutation, SetOverlaySnapshot } from './types.js';

interface QuantityRows {
  quantityTargets: ReadonlyMap<string, readonly [string, string]>;
  quantityKeysByEntity: ReadonlyMap<number, ReadonlySet<string>>;
  newQsets: ReadonlyMap<number, ReadonlyMap<string, QuantitySet>>;
}

/** The keys that start like the rows of `setName` and certainly belong to another set: they were
 * last written for it, and no set of this name in the file, the session or the snapshot has such a member.
 * A saved session forgets whose a removed row was. Then the mark of the snapshot counts for a row that a
 * set with a longer name can have. */
export function rowsOfOtherSets(
  { quantityTargets, quantityKeysByEntity, newQsets }: QuantityRows,
  { kind, entityId, setName, otherSets = [], created }: Pick<SetOverlaySnapshot, 'kind' | 'entityId' | 'setName'> & Partial<Pick<SetOverlaySnapshot, 'otherSets' | 'created'>>,
  fileSets: () => readonly QuantitySet[],
): Set<string> {
  if (kind === 'property') return new Set(); // Property rows are found by the set they were written for.
  const prefix = `${entityId}:${setName}:`;
  const marked = new Set(otherSets.map(([key]) => key));
  const others = new Set([...(quantityKeysByEntity.get(entityId) ?? []), ...marked]
    .filter(key => key.startsWith(prefix) && (quantityTargets.has(key)
      ? quantityTargets.get(key)![0] !== setName
      : marked.has(key) && key.includes(':', prefix.length))));
  if (!others.size) return others;
  for (const set of [...fileSets(), newQsets.get(entityId)?.get(setName), created]) {
    if (set && set.name === setName && 'quantities' in set) for (const { name } of set.quantities) others.delete(prefix + name);
  }
  return others;
}

/** Tells whether the snapshot found a row at another set. One that a host has changed since is a row of its own. */
export function otherSetRowsOf({ otherSets }: SetOverlaySnapshot): (key: string, row: unknown) => boolean {
  const found = new Map(otherSets);
  return (key, row) => found.has(key) && sameOverlayValue(found.get(key), row);
}

/** Both sides of an edit. Only the rows that it left with the other set stay marked: undo brings back one that it took. */
export function recordedSides({ otherSets, ...before }: SetOverlaySnapshot, after: SetOverlaySnapshot): NonNullable<Mutation['setOverlay']> {
  const left = new Set(after.otherSets?.map(([key]) => key));
  const kept = otherSets?.filter(([key]) => left.has(key)) ?? [];
  return { before: { ...before, ...(kept.length > 0 && { otherSets: kept }) } as SetOverlaySnapshot, after };
}

/** Whether another set can have the row key of `member` of `setName`: any further colon can be the one that parts them (#14841). */
export function canShareRow(setName: string, member: string): boolean {
  return setName.includes(':') || member.includes(':');
}

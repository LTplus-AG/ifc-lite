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
import type { QuantityMutation, SetOverlaySnapshot } from './types.js';

interface QuantityRows {
  quantityTargets: ReadonlyMap<string, readonly [string, string]>;
  quantityKeysByEntity: ReadonlyMap<number, ReadonlySet<string>>;
  newQsets: ReadonlyMap<number, ReadonlyMap<string, QuantitySet>>;
}

/** The keys that start like the rows of `setName` and certainly belong to another set: they were
 * last written for it, and no set of this name in the file, the session or the snapshot has such a member. */
export function rowsOfOtherSets(
  { quantityTargets, quantityKeysByEntity, newQsets }: QuantityRows,
  { kind, entityId, setName, otherSets = [], created }: Pick<SetOverlaySnapshot, 'kind' | 'entityId' | 'setName'> & Partial<Pick<SetOverlaySnapshot, 'otherSets' | 'created'>>,
  fileSets: () => readonly QuantitySet[],
): Set<string> {
  if (kind === 'property') return new Set(); // Property rows are found by the set they were written for.
  const prefix = `${entityId}:${setName}:`;
  const others = new Set([...(quantityKeysByEntity.get(entityId) ?? []), ...otherSets.map(([key]) => key)]
    .filter(key => key.startsWith(prefix) && (quantityTargets.get(key)?.[0] ?? setName) !== setName));
  if (!others.size) return others;
  for (const set of [...fileSets(), newQsets.get(entityId)?.get(setName), created]) {
    if (set && set.name === setName && 'quantities' in set) for (const { name } of set.quantities) others.delete(prefix + name);
  }
  return others;
}

/** Whether the snapshot found this row at another set. One that a host has changed since is a row of its own. */
export function isOtherSetRow({ otherSets }: SetOverlaySnapshot, key: string, row: QuantityMutation): boolean {
  return otherSets?.some(([other, found]) => other === key && sameOverlayValue(found, row)) ?? false;
}

/** Whether another set can have the row key of `member` of `setName`: any further colon can be the one that parts them (#14841). */
export function canShareRow(setName: string, member: string): boolean {
  return setName.includes(':') || member.includes(':');
}

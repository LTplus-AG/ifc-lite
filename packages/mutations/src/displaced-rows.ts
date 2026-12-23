/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `P` with the member `Extra:A` and `P:Extra` with `A` share one row key, so an
 * edit of the one set can take the row of the other. The edit then keeps that
 * row, and undo puts it back (#14584).
 */

import { targetsSet } from './same-name-set-claims.js';
import type { PropertyMutation, QuantityMutation, SetOverlaySnapshot } from './types.js';

type DisplacedRow = NonNullable<SetOverlaySnapshot['displaced']>[number];
type Row = PropertyMutation | QuantityMutation;
type Targets = ReadonlyMap<string, readonly [string, string]>;
interface OverlayRows {
  propertyMutations: ReadonlyMap<string, Row>; propertyTargets: Targets; propertyKeysByEntity: ReadonlyMap<number, ReadonlySet<string>>;
  quantityMutations: ReadonlyMap<string, Row>; quantityTargets: Targets; quantityKeysByEntity: ReadonlyMap<number, ReadonlySet<string>>;
}

function rowsOf(state: OverlayRows, kind: SetOverlaySnapshot['kind']) {
  return kind === 'property'
    ? { rows: state.propertyMutations, targets: state.propertyTargets, keys: state.propertyKeysByEntity }
    : { rows: state.quantityMutations, targets: state.quantityTargets, keys: state.quantityKeysByEntity };
}

/** The rows of other sets that an edit of this set could take. */
export function rowsInReach(state: OverlayRows, kind: SetOverlaySnapshot['kind'], entityId: number, setName: string): Pick<SetOverlaySnapshot, 'displaced'> {
  const { rows, targets, keys } = rowsOf(state, kind), prefix = `${entityId}:${setName}:`;
  const displaced: DisplacedRow[] = [];
  for (const key of keys.get(entityId) ?? []) {
    const row = rows.get(key), target = targets.get(key);
    if (row && target && target[0] !== setName && key.startsWith(prefix)) displaced.push([key, row, [...target]]);
  }
  return displaced.length ? { displaced } : {};
}

/** Both sides of an edit with only the rows that it did take: `before` has them, `after` says that they are gone. */
export function withDisplaced(before: SetOverlaySnapshot, after: SetOverlaySnapshot): Record<'before' | 'after', SetOverlaySnapshot> {
  const left = new Set(after.displaced?.map(([key]) => key));
  const taken = before.displaced?.filter(([key]) => !left.has(key)) ?? [];
  delete before.displaced;
  delete after.displaced;
  if (taken.length) {
    before.displaced = taken;
    after.displaced = taken.map(([key, , target]) => [key, null, target]);
  }
  return { before, after };
}

/** Bring back the rows that another set lost, or take them again. One that was edited since stays. */
export function restoreDisplaced(state: OverlayRows, { kind, setName, displaced = [] }: SetOverlaySnapshot,
  set: (key: string, row: Row, target: readonly [string, string]) => void, remove: (key: string) => void): void {
  const { rows, targets } = rowsOf(state, kind);
  for (const [key, row, target] of displaced) {
    if (row) { if (!rows.has(key)) set(key, row, target); }
    else if (rows.has(key) && !targetsSet(targets, key, setName)) remove(key);
  }
}

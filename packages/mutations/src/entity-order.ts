/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Creation order of added records, as one number per record that never changes.
 * A record returns to its place by its own number, so neighbours may be missing
 * and no other record is visited (#14449).
 *
 * The allocator hands out express ids in creation order, so a record's position
 * normally IS its express id. Only the exceptions are stored.
 */
export class EntityOrder {
  private readonly exceptions = new Map<number, number>();
  /** Records were added out of order, so the owner has to sort before an ordered read. */
  displaced = false;

  /** No record is placed after it. Deleting the last record leaves it too high, which is safe. */
  last: number;

  constructor(last = 0) { this.last = last; }

  /** Without a position, the record goes after all others. */
  add(id: number, position = Math.max(id, this.last + 1)): void {
    if (position === id) this.exceptions.delete(id);
    else this.exceptions.set(id, position);
    if (position < this.last) this.displaced = true;
    else this.last = position;
  }

  remove(id: number): void { this.exceptions.delete(id); }

  /** Only meaningful for a record that is present. */
  positionOf(id: number): number { return this.exceptions.get(id) ?? id; }

  /** The given ids, which must be all of them, in order. */
  sort(ids: number[]): number[] {
    ids.sort((a, b) => this.positionOf(a) - this.positionOf(b));
    this.last = ids.length ? this.positionOf(ids[ids.length - 1]) : 0;
    this.displaced = false;
    return ids;
  }
}

/**
 * Positions for a list that came without them (a state saved before positions
 * were stored), where they differ from the express id. A deleted record then
 * sorts after the last record with a lower id, the best guess ids allow.
 * Positions stay below the next express id, also when they are fractions.
 */
export function positionsFromListOrder(ids: readonly number[]): Map<number, number> {
  const positions = new Map<number, number>();
  for (let end = ids.length - 1; end >= 0;) {
    // Records before a lower id share the gap directly above that id.
    let start = end;
    while (start > 0 && ids[start - 1] > ids[end]) start--;
    const size = end - start + 1;
    for (let i = start; i <= end; i++) {
      const position = ids[end] + (i - start) / size;
      if (position !== ids[i]) positions.set(ids[i], position);
    }
    end = start - 1;
  }
  return positions;
}

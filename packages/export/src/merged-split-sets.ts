/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The sets that emitted multi-set `IfcRelDefinesByProperties` relations name,
 * reserved against a later `IfcRelOverridesProperties` (#14665).
 *
 * Until the merge settles them, such a relation is written cut to its first
 * set. A cascade over that text drops the whole relation when only its first
 * set is omitted, yet settlement still writes one relation for each other set.
 * So a reservation does not follow the cut relation: it ends when its own set
 * is omitted, or when no relation that names the set can be written. The Rust
 * merge keeps the same rule in `merged/split_sets.rs`.
 */

/** What a relation needs besides a set, by final id. */
export interface SplitDefiner {
  /** Required in IFC2X3; `undefined` when the relation names none. */
  readonly ownerHistory: number | undefined;
  readonly objects: readonly number[];
}

/** Whether the relation is still written for a set that is. */
function isWritten({ ownerHistory, objects }: SplitDefiner, omitted: ReadonlySet<number>): boolean {
  if (ownerHistory !== undefined && omitted.has(ownerHistory)) return false;
  return objects.length === 0 || objects.some(id => !omitted.has(id));
}

export class SplitSets {
  /** Set → the multi-set relations that name it. */
  private readonly relations = new Map<number, Set<number>>();
  private readonly definers = new Map<number, SplitDefiner>();

  reserve(rel: number, definer: SplitDefiner, sets: readonly number[]): void {
    this.definers.set(rel, definer);
    for (const set of sets) {
      const relations = this.relations.get(set);
      if (relations === undefined) this.relations.set(set, new Set([rel]));
      else relations.add(rel);
    }
  }

  has(set: number): boolean {
    return this.relations.has(set);
  }

  /** End the reservation of each omitted set, and of each set that no relation can be written for any more. */
  release(omitted: ReadonlySet<number>): void {
    for (const [rel, definer] of this.definers) if (!isWritten(definer, omitted)) this.definers.delete(rel);
    for (const [set, relations] of this.relations) {
      for (const rel of relations) if (!this.definers.has(rel)) relations.delete(rel);
      if (omitted.has(set) || relations.size === 0) this.relations.delete(set);
    }
  }
}

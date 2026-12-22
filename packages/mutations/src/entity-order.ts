/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The records directly before and after a record; null at either end. */
export interface EntityNeighbours { previous: number | null; next: number | null }

/** Creation order of the overlay's added records, as links between express ids.
 * Putting a deleted record back relinks it without visiting the others (#14449). */
export class EntityOrder {
  private readonly links = new Map<number, EntityNeighbours & { position: number }>();
  private tail: number | null = null;
  /** Highest position handed out. Positions only rise, so deletions leave gaps. */
  end = 0;

  static from(ids: Iterable<number>): EntityOrder {
    const order = new EntityOrder();
    for (const id of ids) order.append(id);
    return order;
  }

  append(id: number): void {
    if (this.links.has(id)) return;
    this.links.set(id, { position: ++this.end, previous: this.tail, next: null });
    if (this.tail !== null) this.links.get(this.tail)!.next = id;
    this.tail = id;
  }

  remove(id: number): void {
    const link = this.links.get(id);
    if (!link) return;
    this.connect(link.previous, link.next);
    this.links.delete(id);
  }

  get last(): number | null { return this.tail; }

  positionOf(id: number): number { return this.links.get(id)?.position ?? Infinity; }

  neighboursOf(id: number): EntityNeighbours | undefined {
    const link = this.links.get(id);
    return link && { previous: link.previous, next: link.next };
  }

  /**
   * Move `id` back between the neighbours it had when it was deleted. Returns
   * whether the order changed, in which case positions are stale until the
   * owner renumbers them.
   *
   * Undo in reverse order finds both neighbours adjacent. Otherwise a neighbour
   * can be missing, or records can sit between them: those were deleted first
   * and are already back, or were added since. Express ids are allocated in
   * creation order, so they decide on which side of such a record `id` belongs.
   */
  place(id: number, { previous, next }: EntityNeighbours): boolean {
    const link = this.links.get(id);
    if (!link) return false;
    this.connect(link.previous, link.next);
    let before: number | null;
    if (previous !== null && this.links.has(previous)) {
      before = this.links.get(previous)!.next;
      while (before !== null && before !== next && before < id) before = this.links.get(before)!.next;
    } else {
      before = next !== null && this.links.has(next) ? next : null;
      let candidate = before === null ? this.tail : this.links.get(before)!.previous;
      while (candidate !== null && candidate > id) {
        before = candidate;
        candidate = this.links.get(candidate)!.previous;
      }
    }
    if (before === link.next) { // It never left this place.
      this.connect(link.previous, id);
      this.connect(id, before);
      return false;
    }
    this.connect(before === null ? this.tail : this.links.get(before)!.previous, id);
    this.connect(id, before);
    return true;
  }

  /** Every id in order. */
  ids(): number[] {
    const ids: number[] = [];
    for (let id = this.tail; id !== null; id = this.links.get(id)!.previous) ids.push(id);
    return ids.reverse();
  }

  private connect(previous: number | null, next: number | null): void {
    if (previous !== null) this.links.get(previous)!.next = next;
    if (next !== null) this.links.get(next)!.previous = previous;
    else this.tail = previous;
  }
}

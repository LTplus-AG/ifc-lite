/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Only displaced keys need links. Each run ends at a retained native key
 * (or undefined for the tail). Overlay keys are strings or numbers. */
export class KeyOrder<K> {
  private readonly next = new Map<K, K | undefined>();
  private readonly previous = new Map<K | undefined, K>();
  private deletions?: Set<Set<K>>;

  private link(key: K, before: K | undefined) {
    this.next.set(key, before);
    this.previous.set(before, key);
  }

  append(key: K) {
    const tail = this.previous.get(undefined);
    if (tail === undefined) return;
    this.previous.delete(undefined);
    this.link(tail, key);
  }

  remove(key: K, nativeKeys: () => Iterable<K>) {
    if (this.deletions) for (const set of this.deletions) set.add(key);
    const previous = this.previous.get(key);
    const next = this.next.get(key);
    if (this.next.delete(key)) {
      this.previous.delete(next);
      if (previous !== undefined) this.link(previous, next);
    } else if (previous !== undefined) {
      // Deleting a retained anchor leaves its run at the same position.
      // Only this case needs to find the next retained native key.
      let found = false;
      let successor: K | undefined;
      for (const current of nativeKeys()) {
        if (found && !this.next.has(current)) { successor = current; break; }
        if (current === key) found = true;
      }
      while (this.previous.has(successor)) successor = this.previous.get(successor);
      this.link(previous, successor);
    }
    this.previous.delete(key);
  }

  place(key: K, before: K | undefined, nativeKeys: () => Iterable<K>) {
    if (key === before) return;
    this.remove(key, nativeKeys);
    if (this.deletions) for (const set of this.deletions) set.delete(key);
    const previous = this.previous.get(before);
    if (previous !== undefined) this.link(previous, key);
    this.link(key, before);
  }

  private runKeys(before: K | undefined): K[] {
    const reversed: K[] = [];
    for (let key = this.previous.get(before); key !== undefined; key = this.previous.get(key)) reversed.push(key);
    return reversed.reverse();
  }

  private *run(before: K | undefined, has: (key: K) => boolean, visited: Set<K>, deleted: Set<K>): Generator<K> {
    for (const key of this.runKeys(before)) {
      if (deleted.has(key) || visited.has(key) || !has(key)) continue;
      visited.add(key);
      yield key;
    }
  }

  *keys(nativeKeys: Iterable<K>, has: (key: K) => boolean = () => true): MapIterator<K> {
    const visited = new Set<K>();
    const deleted = new Set<K>();
    (this.deletions ??= new Set()).add(deleted);
    try {
      for (const key of nativeKeys) {
        if (this.next.has(key)) continue;
        deleted.delete(key);
        if (this.previous.has(key)) yield* this.run(key, has, visited, deleted);
        if (!deleted.has(key) && !visited.has(key) && has(key) && !this.next.has(key)) {
          visited.add(key);
          yield key;
        }
      }
      yield* this.run(undefined, has, visited, deleted);
    } finally {
      this.deletions?.delete(deleted);
      if (this.deletions?.size === 0) this.deletions = undefined;
    }
  }

  publish(target: OrderedOverlayMap<K, unknown>) {
    for (const anchor of this.previous.keys()) {
      if (anchor !== undefined && this.next.has(anchor)) continue;
      for (const key of this.runKeys(anchor)) target.place(key, anchor);
    }
  }
}

/** Keep Map lookup and storage native. Undo splices only displaced keys
 * into iteration order, without copying other owners into the draft. */
export class OrderedOverlayMap<K, V> extends Map<K, V> {
  private order?: KeyOrder<K>;
  static from<K, V>(rows: Map<K, V>): OrderedOverlayMap<K, V> {
    return rows instanceof OrderedOverlayMap ? rows : new OrderedOverlayMap(rows);
  }

  place(key: K, before: K | undefined) {
    if (!this.has(key) || (before !== undefined && !this.has(before))) return;
    (this.order ??= new KeyOrder()).place(key, before, () => super.keys());
  }

  override set(key: K, value: V): this {
    if (this.order && !this.has(key)) this.order.append(key);
    return super.set(key, value);
  }
  override delete(key: K) {
    if (!this.has(key)) return false;
    this.order?.remove(key, () => super.keys());
    return super.delete(key);
  }
  override clear() { this.order = undefined; super.clear(); }
  override keys() { return this.order?.keys(super.keys(), key => this.has(key)) ?? super.keys(); }
  // Without displaced keys, native order is already right.
  override values(): MapIterator<V> { return this.order ? this.orderedValues() : super.values(); }
  override entries(): MapIterator<[K, V]> { return this.order ? this.orderedEntries() : super.entries(); }
  override [Symbol.iterator]() { return this.entries(); }
  override forEach(callback: (value: V, key: K, map: Map<K, V>) => void, self?: unknown) {
    if (!this.order) return super.forEach(callback, self);
    for (const [key, value] of this) callback.call(self, value, key, this);
  }
  private *orderedValues(): MapIterator<V> { for (const key of this.keys()) yield this.get(key)!; }
  private *orderedEntries(): MapIterator<[K, V]> { for (const key of this.keys()) yield [key, this.get(key)!]; }
}

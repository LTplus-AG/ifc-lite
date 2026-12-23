/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Most steps one id may take from its own slot. */
const MAX_PROBES = 256;

/**
 * Row of each express id, for an entity table whose ids are not ascending.
 *
 * Open addressing over one `Uint32Array`. A `Map` answers the same question,
 * but filling one with a large model's ids takes tens of milliseconds on the
 * main thread, at the first name lookup after a load.
 *
 * A file can choose ids that all hash to one place. Past `MAX_PROBES` steps for
 * one id, a `Map` takes over, so such a file cannot stall the page.
 */
export function idRowLookup(ids: Uint32Array, count: number): (id: number) => number {
  let capacity = 16;
  while (capacity < count * 2) capacity *= 2;
  const mask = capacity - 1;
  /** Row + 1; 0 marks a free slot. */
  const slots = new Uint32Array(capacity);
  // Fibonacci hashing: neighbouring ids, the common case, land far apart.
  const slotOf = (id: number): number => (Math.imul(id, 0x9e3779b1) >>> 7) & mask;
  for (let row = 0; row < count; row++) {
    const id = ids[row];
    let slot = slotOf(id);
    for (let probe = 0; slots[slot] !== 0 && ids[slots[slot] - 1] !== id; slot = (slot + 1) & mask) {
      if (++probe > MAX_PROBES) return mapRowLookup(ids, count);
    }
    slots[slot] = row + 1; // the last row wins for a repeated id, as `Map.set` would
  }
  return (id) => {
    let slot = slotOf(id);
    // Every stored id sits within MAX_PROBES steps, so an absent one needs no more either.
    for (let probe = 0; probe <= MAX_PROBES && slots[slot] !== 0; probe++) {
      if (ids[slots[slot] - 1] === id) return slots[slot] - 1;
      slot = (slot + 1) & mask;
    }
    return -1;
  };
}

function mapRowLookup(ids: Uint32Array, count: number): (id: number) => number {
  const rows = new Map<number, number>();
  for (let row = 0; row < count; row++) rows.set(ids[row], row);
  return (id) => rows.get(id) ?? -1;
}

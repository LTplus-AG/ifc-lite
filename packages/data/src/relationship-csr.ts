/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Bound both the scan and the scratch space, even for file-supplied ids.
// At most 16 bytes per edge and 64 MiB per direction, regardless of the id base.
const MAX_SLOTS = 1 << 24;

/** Count compact ranges in place, then reuse the histogram as scatter cursors. */
function denseRows(n: number, keys: number[] | Uint32Array) {
  if (!Number.isInteger(n) || n <= 0 || n > 0xffff_ffff) return undefined;
  const limit = Math.min(n * 4, MAX_SLOTS);
  let first = 0xffff_ffff;
  let last = 0;
  for (let i = 0; i < n; i++) {
    const key = keys[i];
    if (!Number.isInteger(key) || key < 0 || key > 0xffff_ffff) return undefined;
    if (key < first) first = key;
    if (key > last) last = key;
    if (last - first >= limit) return undefined;
  }

  const cursors = new Uint32Array(last - first + 1);
  for (let i = 0; i < n; i++) cursors[keys[i] - first]++;

  const counts = new Map<number, number>();
  const offsets = new Map<number, number>();
  let offset = 0;
  for (let slot = 0; slot < cursors.length; slot++) {
    const count = cursors[slot];
    if (count === 0) continue;
    const key = first + slot;
    counts.set(key, count);
    offsets.set(key, offset);
    cursors[slot] = offset;
    offset += count;
  }
  return { counts, offsets, first, cursors };
}

/** Both maps iterate in ascending id order. Sparse ids borrow offsets for scatter. */
export function prepareCsrRows(n: number, keys: number[] | Uint32Array) {
  const dense = denseRows(n, keys);
  if (dense) return dense;

  const counts = new Map<number, number>();
  let ordered = true;
  let last = -1;
  for (let i = 0; i < n; i++) {
    const k = keys[i];
    const count = counts.get(k);
    // Map iteration follows first appearances. Later edges may revisit any row.
    if (ordered && count === undefined) {
      ordered = Number.isInteger(k) && k > last && k <= 0xffff_ffff;
      last = k;
    }
    counts.set(k, (count ?? 0) + 1);
  }

  const offsets = new Map<number, number>();
  let offset = 0;
  if (ordered) {
    counts.forEach((count, key) => {
      offsets.set(key, offset);
      offset += count;
    });
  } else {
    // Preserve the existing numeric sort for out-of-order and non-u32 keys.
    const uniqueKeys = Array.from(counts.keys()).sort((a, b) => a - b);
    const keyCounts = uniqueKeys.map((key) => counts.get(key)!);
    counts.clear();
    for (let i = 0; i < uniqueKeys.length; i++) {
      counts.set(uniqueKeys[i], keyCounts[i]);
      offsets.set(uniqueKeys[i], offset);
      offset += keyCounts[i];
    }
  }
  return { counts, offsets, first: 0, cursors: undefined };
}

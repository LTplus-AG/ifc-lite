/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Put the median at `target`, with every smaller item before it. Checkpoints
 * let the browser builder yield without keeping a second selection algorithm.
 * A work cap turns adversarial quickselect inputs into bounded heapsort work.
 */
export function* selectMedian(
  indices: number[], start: number, end: number, target: number,
  compare: (a: number, b: number) => number,
  maxPartitionWork = 8 * (end - start),
): Generator<void> {
  let work = 0;
  let checkpoint = 0;
  while (end - start > 1) {
    if (work >= maxPartitionWork) {
      yield* heapSort(indices, start, end, compare);
      return;
    }
    const length = end - start;
    const last = end - 1;
    if (length === 2) {
      if (compare(indices[start], indices[last]) > 0) swap(indices, start, last);
      return;
    }

    let lower = start, upper = end;
    let pivot: number;
    if (length < 128) {
      // Order the sample once. The endpoints already belong on their
      // respective sides, and a three-item slice is now completely sorted.
      const mid = start + Math.floor(length / 2);
      if (compare(indices[start], indices[mid]) > 0) swap(indices, start, mid);
      if (compare(indices[mid], indices[last]) > 0) {
        swap(indices, mid, last);
        if (compare(indices[start], indices[mid]) > 0) swap(indices, start, mid);
      }
      if (length === 3) return;
      pivot = indices[mid];
      lower++;
      upper--;
    } else {
      pivot = samplePivot(indices, start, end, target, compare);
    }

    // [start, lower) <= pivot, [lower, cursor) equal, [upper, end) >= pivot.
    // Each scan consumes one unclassified item per comparison. Skip high
    // tails in place instead of swapping them back through the left cursor.
    work += length;
    let cursor = lower;
    partition: while (cursor < upper) {
      let value = indices[cursor];
      let order = compare(value, pivot);
      if (++checkpoint === 1024) {
        checkpoint = 0;
        yield;
      }
      if (order > 0) {
        const high = value;
        do {
          if (--upper === cursor) break partition;
          value = indices[upper];
          order = compare(value, pivot);
          if (++checkpoint === 1024) {
            checkpoint = 0;
            yield;
          }
        } while (order > 0);
        indices[upper] = high;
        indices[cursor] = value;
      }
      if (order < 0) {
        if (lower !== cursor) {
          indices[cursor] = indices[lower];
          indices[lower] = value;
        }
        lower++;
      }
      cursor++;
    }
    if (target < lower) end = lower;
    else if (target >= upper) start = upper;
    else return;
  }
}

/** Use a ninther on large slices. When a previous split has put the target
 * near an edge, use the nearest of the three sample medians instead. */
function samplePivot(
  indices: number[], start: number, end: number, target: number,
  compare: (a: number, b: number) => number,
): number {
  const length = end - start;
  const step = Math.floor(length / 8);
  const mid = start + Math.floor(length / 2);
  const last = end - 1;
  const a = medianOfThree(indices[start], indices[start + step], indices[start + 2 * step], compare);
  const b = medianOfThree(indices[mid - step], indices[mid], indices[mid + step], compare);
  const c = medianOfThree(indices[last - 2 * step], indices[last - step], indices[last], compare);
  if (target - start < length / 4) {
    const low = compare(a, b) < 0 ? a : b;
    return compare(low, c) < 0 ? low : c;
  }
  if (last - target < length / 4) {
    const high = compare(a, b) > 0 ? a : b;
    return compare(high, c) > 0 ? high : c;
  }
  return medianOfThree(a, b, c, compare);
}

function medianOfThree(a: number, b: number, c: number, compare: (a: number, b: number) => number): number {
  return compare(a, b) < 0
    ? (compare(b, c) < 0 ? b : compare(a, c) < 0 ? c : a)
    : (compare(a, c) < 0 ? a : compare(b, c) < 0 ? c : b);
}

function swap(indices: number[], a: number, b: number): void {
  const tmp = indices[a];
  indices[a] = indices[b];
  indices[b] = tmp;
}

/** In-place O(n log n) fallback; every long sift has a scheduling checkpoint. */
function* heapSort(
  indices: number[], start: number, end: number,
  compare: (a: number, b: number) => number,
): Generator<void> {
  const length = end - start;
  let checkpoint = 0;
  function* siftDown(root: number, heapLength: number): Generator<void> {
    while (2 * root + 1 < heapLength) {
      const left = 2 * root + 1;
      let larger = left;
      if (left + 1 < heapLength && compare(indices[start + left], indices[start + left + 1]) < 0) {
        larger = left + 1;
      }
      if (compare(indices[start + root], indices[start + larger]) >= 0) return;
      swap(indices, start + root, start + larger);
      root = larger;
      if (++checkpoint === 1024) {
        checkpoint = 0;
        yield;
      }
    }
  }
  for (let root = Math.floor(length / 2) - 1; root >= 0; root--) {
    yield* siftDown(root, length);
    if (++checkpoint === 1024) { checkpoint = 0; yield; }
  }
  for (let tail = length - 1; tail > 0; tail--) {
    swap(indices, start, start + tail);
    yield* siftDown(0, tail);
    if (++checkpoint === 1024) { checkpoint = 0; yield; }
  }
}

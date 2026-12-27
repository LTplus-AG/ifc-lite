/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export const BLOCKS_PER_LOOKUP_GROUP = 8;

export interface BlockLookupTree {
  groupCount: number;
  maxIds: Uint32Array;
  minStarts: Float64Array;
  maxStarts: Float64Array;
}

export function buildBlockLookupTree(
  len: number,
  maxIdsIn: Uint32Array,
  rowStart: (row: number) => number,
): BlockLookupTree {
  let groupCount = 1;
  while (groupCount * BLOCKS_PER_LOOKUP_GROUP < len) groupCount *= 2;
  const maxIds = new Uint32Array(groupCount * 2);
  const minStarts = new Float64Array(groupCount * 2).fill(Infinity);
  const maxStarts = new Float64Array(groupCount * 2).fill(-Infinity);
  for (let i = 0; i < len; i++) {
    const leaf = groupCount + Math.floor(i / BLOCKS_PER_LOOKUP_GROUP);
    maxIds[leaf] = Math.max(maxIds[leaf]!, maxIdsIn[i]!);
    const start = rowStart(i);
    if (start < minStarts[leaf]!) minStarts[leaf] = start;
    if (start > maxStarts[leaf]!) maxStarts[leaf] = start;
  }
  for (let i = groupCount - 1; i >= 1; i--) {
    maxIds[i] = Math.max(maxIds[2 * i]!, maxIds[2 * i + 1]!);
    minStarts[i] = Math.min(minStarts[2 * i]!, minStarts[2 * i + 1]!);
    maxStarts[i] = Math.max(maxStarts[2 * i]!, maxStarts[2 * i + 1]!);
  }
  return { groupCount, maxIds, minStarts, maxStarts };
}

interface HeapItem {
  key: number;
  /** Non-negative for a matched leaf block row; -1 for an unexpanded tree node. */
  row: number;
  node: number;
  first: number;
  count: number;
}

function comesBefore(a: HeapItem, b: HeapItem): boolean {
  return a.key !== b.key ? a.key < b.key : (a.row >= 0 && b.row < 0);
}

function heapPush(heap: HeapItem[], item: HeapItem): void {
  let i = heap.length;
  heap.push(item);
  while (i > 0) {
    const parent = (i - 1) >> 1;
    if (!comesBefore(item, heap[parent]!)) break;
    heap[i] = heap[parent]!;
    i = parent;
  }
  heap[i] = item;
}

function heapPop(heap: HeapItem[]): HeapItem {
  const top = heap[0]!;
  const last = heap.pop()!;
  if (heap.length > 0) {
    let i = 0;
    for (;;) {
      const left = i * 2 + 1;
      const right = left + 1;
      let best = i;
      if (left < heap.length && comesBefore(heap[left]!, last)) best = left;
      if (right < heap.length && comesBefore(heap[right]!, best === i ? last : heap[left]!)) best = right;
      if (best === i) break;
      heap[i] = heap[best]!;
      i = best;
    }
    heap[i] = last;
  }
  return top;
}

function lowerBound(sortedIds: Uint32Array, id: number, start: number, end: number): number {
  while (start < end) {
    const mid = (start + end) >>> 1;
    if (sortedIds[mid]! < id) start = mid + 1;
    else end = mid;
  }
  return start;
}

/**
 * Best-first lazy generator yielding candidate row indices in exact ascending (`'asc'`) or descending (`'desc'`)
 * file byte-offset order, pruning every expanded subtree against the caller's live `getSortedIds()`.
 */
export function* searchLookupTreeByStart(
  tree: BlockLookupTree,
  len: number,
  minIds: Uint32Array,
  maxIdsArr: Uint32Array,
  prefixMaxIds: Uint32Array,
  rowStart: (row: number) => number,
  getSortedIds: () => Uint32Array,
  direction: 'asc' | 'desc',
  probes?: { remaining: number },
): Iterable<number> {
  const initialIds = getSortedIds();
  if (!initialIds.length || !len || prefixMaxIds[len - 1]! < initialIds[0]!) return;
  const charge = () => {
    if (probes && --probes.remaining < 0) throw new RangeError('IFC block lookup budget exceeded');
  };
  const { groupCount, maxIds, minStarts, maxStarts } = tree;
  const nodeKey = (node: number) => (direction === 'asc' ? minStarts[node]! : -maxStarts[node]!);
  const rowKey = (row: number) => (direction === 'asc' ? rowStart(row) : -rowStart(row));

  const heap: HeapItem[] = [];
  heapPush(heap, { key: nodeKey(1), row: -1, node: 1, first: 0, count: groupCount * BLOCKS_PER_LOOKUP_GROUP });
  while (heap.length > 0) {
    const item = heapPop(heap);
    if (item.row >= 0) {
      yield item.row;
      continue;
    }
    const sortedIds = getSortedIds();
    if (!sortedIds.length) return;
    const { node, first, count } = item;
    charge();
    if (first >= len || maxIds[node]! < sortedIds[0]!) continue;
    const lower = lowerBound(sortedIds, minIds[first]!, 0, sortedIds.length);
    if (lower === sortedIds.length || sortedIds[lower]! > maxIds[node]!) continue;
    if (count > BLOCKS_PER_LOOKUP_GROUP) {
      const half = count / 2;
      const leftFirst = first;
      const rightFirst = first + half;
      if (leftFirst < len && maxIds[node * 2]! >= sortedIds[lower]!) {
        heapPush(heap, { key: nodeKey(node * 2), row: -1, node: node * 2, first: leftFirst, count: half });
      }
      if (rightFirst < len && maxIds[node * 2 + 1]! >= sortedIds[lower]!) {
        heapPush(heap, { key: nodeKey(node * 2 + 1), row: -1, node: node * 2 + 1, first: rightFirst, count: half });
      }
      continue;
    }
    for (let i = Math.min(len, first + count) - 1; i >= first; i--) {
      const hit = lowerBound(sortedIds, minIds[i]!, lower, sortedIds.length);
      if (hit === sortedIds.length || sortedIds[hit]! > prefixMaxIds[i]!) continue;
      charge();
      if (sortedIds[hit]! <= maxIdsArr[i]!) {
        heapPush(heap, { key: rowKey(i), row: i, node: 0, first: 0, count: 0 });
      }
    }
  }
}

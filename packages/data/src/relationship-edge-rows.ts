/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Row lookup for one half of a `RelationshipGraph`, as two typed columns.
 *
 * `RelationshipEdges.offsets` / `counts` are `Map`s with one entry per entity
 * that has an edge. Structured clone rebuilds a `Map` entry by entry on the
 * receiving thread, which on a large model costs more than every typed column
 * of the graph together. These columns transfer instead, and answer the same
 * lookups; the `Map`s are built only for a caller that reads them.
 */

export interface RelationshipEdgeRows {
  /** Entity ids that have an edge, strictly ascending. */
  ids: Uint32Array;
  /** Length `ids.length + 1`; the edges of `ids[i]` are `[starts[i], starts[i + 1])`. */
  starts: Uint32Array;
}

/** Where one entity's edges start and end; `start` is -1 for an entity without edges. */
export interface EdgeRowLookup {
  start(entityId: number): number;
  end(entityId: number): number;
}

function isU32(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 0xffff_ffff;
}

/**
 * The rows of a half whose maps are in the canonical form `buildCSR` writes
 * (ascending ids, contiguous edges). `undefined` for any other shape, so the
 * caller keeps sending the maps.
 */
export function packEdgeRows(
  offsets: ReadonlyMap<number, number>,
  counts: ReadonlyMap<number, number>,
  edgeCount: number,
): RelationshipEdgeRows | undefined {
  if (counts.size !== offsets.size) return undefined;
  const ids = new Uint32Array(offsets.size);
  const starts = new Uint32Array(offsets.size + 1);
  let row = 0;
  let next = 0;
  let previous = -1;
  for (const [id, offset] of offsets) {
    const count = counts.get(id);
    if (!isU32(id) || id <= previous || offset !== next || count === undefined || !isU32(count)) return undefined;
    ids[row] = id;
    starts[row++] = offset;
    next = offset + count;
    previous = id;
  }
  if (next !== edgeCount) return undefined;
  starts[row] = next;
  return { ids, starts };
}

export function edgeRowLookup(rows: RelationshipEdgeRows, edgeCount: number): EdgeRowLookup {
  const { ids, starts } = rows;
  if (starts.length !== ids.length + 1 || starts[0] !== 0 || starts[ids.length] !== edgeCount) {
    throw new Error('Invalid relationship edge rows');
  }
  const rowOf = (entityId: number): number => {
    let lo = 0;
    let hi = ids.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const id = ids[mid];
      if (id === entityId) return mid;
      if (id < entityId) lo = mid + 1; else hi = mid - 1;
    }
    return -1;
  };
  return {
    start: (entityId) => { const row = rowOf(entityId); return row < 0 ? -1 : starts[row]; },
    end: (entityId) => { const row = rowOf(entityId); return row < 0 ? -1 : starts[row + 1]; },
  };
}

export function edgeMapLookup(offsets: ReadonlyMap<number, number>, counts: ReadonlyMap<number, number>): EdgeRowLookup {
  return {
    start: (entityId) => offsets.get(entityId) ?? -1,
    end: (entityId) => { const start = offsets.get(entityId); return start === undefined ? -1 : start + counts.get(entityId)!; },
  };
}

/** The maps the rows stand for, in the insertion order `buildCSR` gives them. */
export function edgeRowMaps(rows: RelationshipEdgeRows): { offsets: Map<number, number>; counts: Map<number, number> } {
  const offsets = new Map<number, number>();
  const counts = new Map<number, number>();
  for (let row = 0; row < rows.ids.length; row++) {
    offsets.set(rows.ids[row], rows.starts[row]);
    counts.set(rows.ids[row], rows.starts[row + 1] - rows.starts[row]);
  }
  return { offsets, counts };
}

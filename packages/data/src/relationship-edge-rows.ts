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

import { idRowLookup } from './id-row-lookup.js';

export interface RelationshipEdgeRows {
  /** Entity ids that have an edge, strictly ascending. */
  ids: Uint32Array;
  /** Length `ids.length + 1`; the edges of `ids[i]` are `[starts[i], starts[i + 1])`. */
  starts: Uint32Array;
}

/** Finds an entity's row once, then where its edges start and end. */
export interface EdgeRowLookup {
  /** A row token for `start` / `end`; `undefined` for an entity without edges. */
  row(entityId: number): number | undefined;
  start(row: number): number;
  end(row: number): number;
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
  if (
    !Number.isInteger(edgeCount) ||
    edgeCount < 0 ||
    starts.length !== ids.length + 1 ||
    starts[0] !== 0 ||
    starts[ids.length] !== edgeCount
  ) {
    throw new Error('Invalid relationship edge rows');
  }
  for (let i = 0; i < ids.length; i++) {
    if (!(starts[i] <= starts[i + 1]) || starts[i] > edgeCount) {
      throw new Error('Invalid relationship edge rows');
    }
  }
  let rowOf: ((id: number) => number) | null = null; // built by the first lookup
  return {
    row: (entityId) => {
      const row = (rowOf ??= idRowLookup(ids, ids.length))(entityId);
      return row < 0 ? undefined : row;
    },
    start: (row) => starts[row],
    end: (row) => starts[row + 1],
  };
}

/** The same lookup over the maps; the entity id is its own row token. */
export function edgeMapLookup(offsets: ReadonlyMap<number, number>, counts: ReadonlyMap<number, number>): EdgeRowLookup {
  return {
    row: (entityId) => (offsets.has(entityId) ? entityId : undefined),
    start: (entityId) => offsets.get(entityId)!,
    end: (entityId) => offsets.get(entityId)! + counts.get(entityId)!,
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

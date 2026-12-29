/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** One worker's shard-resolved styled-item slice (`resolveStyledItemsShard`). */
export interface StylesSlice {
  orphanIds: Uint32Array; orphanColors: Float32Array;
  geomIds: Uint32Array; geomColors: Float32Array;
  /** #5582 `[metallic, roughness]` per geometry id; absent from an older wasm. */
  geomFinishes?: Float32Array;
  error?: string;
}

/** The merged columns `finalizePrepassStyles` consumes. */
export interface MergedShardStyles {
  orphanIds: Uint32Array; orphanColors: Float32Array;
  geomIds: Uint32Array; geomColors: Float32Array;
  /** Two floats per `geomIds` entry, NaN where a slice carried no finish. */
  geomFinishes: Float32Array;
}

interface StyleRun {
  slice: StylesSlice;
  start: number;
  end: number;
}

// Within one shard, every duplicate breaks the consecutive range we can copy.
function collectRuns(slice: StylesSlice, ids: Uint32Array, seen: Set<number>, runs: StyleRun[]): void {
  let start = 0;
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    if (seen.has(id)) {
      if (start < i) runs.push({ slice, start, end: i });
      start = i + 1;
    } else {
      seen.add(id);
    }
  }
  if (start < ids.length) runs.push({ slice, start, end: ids.length });
}

/**
 * Merge the shard-resolved style maps IN SLICE ORDER with first-wins per id,
 * reproducing the serial resolver's file-order precedence. A geometry id's
 * finish comes from the same slice as its colour, so the winner's colour and
 * finish can never come from two different styled items.
 */
export function mergeShardStyleSlices(slices: readonly (StylesSlice | null)[]): MergedShardStyles {
  const orphanSeen = new Set<number>();
  const geomSeen = new Set<number>();
  const orphanRuns: StyleRun[] = [];
  const geomRuns: StyleRun[] = [];
  for (const slice of slices) {
    if (!slice) continue;
    if (slice.error) console.warn(`[stream][shard] style slice failed (degraded colours possible): ${slice.error}`);
    collectRuns(slice, slice.orphanIds, orphanSeen, orphanRuns);
    collectRuns(slice, slice.geomIds, geomSeen, geomRuns);
  }

  const orphanIds = new Uint32Array(orphanSeen.size);
  const orphanColors = new Float32Array(orphanSeen.size * 4);
  let orphanOffset = 0;
  for (const { slice, start, end } of orphanRuns) {
    if (end === start + 1) orphanIds[orphanOffset] = slice.orphanIds[start];
    else orphanIds.set(slice.orphanIds.subarray(start, end), orphanOffset);
    orphanColors.set(slice.orphanColors.subarray(start * 4, end * 4), orphanOffset * 4);
    orphanOffset += end - start;
  }

  const geomIds = new Uint32Array(geomSeen.size);
  const geomColors = new Float32Array(geomSeen.size * 4);
  const geomFinishes = new Float32Array(geomSeen.size * 2).fill(NaN);
  let geomOffset = 0;
  for (const { slice, start, end } of geomRuns) {
    if (end === start + 1) geomIds[geomOffset] = slice.geomIds[start];
    else geomIds.set(slice.geomIds.subarray(start, end), geomOffset);
    geomColors.set(slice.geomColors.subarray(start * 4, end * 4), geomOffset * 4);
    // Copy complete finish pairs only. Both lanes of a partial pair stay NaN.
    const finishes = slice.geomFinishes;
    if (finishes) {
      const finishEnd = Math.min(end, Math.floor(finishes.length / 2));
      if (start < finishEnd) geomFinishes.set(finishes.subarray(start * 2, finishEnd * 2), geomOffset * 2);
    }
    geomOffset += end - start;
  }
  return { orphanIds, orphanColors, geomIds, geomColors, geomFinishes };
}

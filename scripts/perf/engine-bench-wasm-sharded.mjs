/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Sharded parallel WASM pre-pass helpers for `engine-bench-ifclite-wasm.mjs`.
 * Mirrors the browser geometry pool (`packages/geometry/src/shard-stitch.ts`,
 * `shard-style-merge.ts`, and `geometry-parallel.ts`): stitches N worker
 * `scanEntityIndexShardFromSource` results into SAB-backed columns, extracts
 * prepass span lists by class code, and merges `resolveStyledItemsShardFromSource`
 * slices in file order with first-wins precedence.
 */

// Match `packages/geometry/src/geometry-parallel.ts` (`SHARD_MIN_BYTES = 8 MiB`)
// so small/medium files skip multi-round-trip worker shard IPC overhead.
export const SHARD_MIN_BYTES = 8 * 1024 * 1024;

const PREPASS_CLASS_CODE_MASK = 0x3f;
export const PREPASS_CLASS_STYLED_ITEM = 4;
export const PREPASS_CLASS_INDEXED_COLOUR_MAP = 5;
export const PREPASS_CLASS_MATERIAL_DEF_REPR = 6;
export const PREPASS_CLASS_REL_ASSOCIATES_MATERIAL = 7;
export const PREPASS_CLASS_REL_VOIDS = 8;
export const PREPASS_CLASS_REL_FILLS = 9;
export const PREPASS_CLASS_REL_AGGREGATES = 10;

const SPAN_CODES = [
  PREPASS_CLASS_STYLED_ITEM,
  PREPASS_CLASS_INDEXED_COLOUR_MAP,
  PREPASS_CLASS_MATERIAL_DEF_REPR,
  PREPASS_CLASS_REL_ASSOCIATES_MATERIAL,
  PREPASS_CLASS_REL_VOIDS,
  PREPASS_CLASS_REL_FILLS,
  PREPASS_CLASS_REL_AGGREGATES,
];

/**
 * Stitch N speculative worker shard scans into one file-ordered SAB-backed
 * entity index + class column. Returns null if any handoff misses (caller
 * falls back to serial `buildPrePassStreaming`).
 */
export function stitchShards(shards) {
  const n = shards.length;
  if (n === 0) return null;
  const sliceFrom = new Array(n).fill(0);
  let used = 1;
  let total = shards[0].ids.length;
  let expectedStart = shards[0].handoff;
  for (let i = 1; i < n; i++) {
    if (expectedStart < 0) break;
    const starts = shards[i].starts;
    let lo = 0;
    let hi = starts.length - 1;
    let p = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const v = starts[mid];
      if (v === expectedStart) { p = mid; break; }
      if (v < expectedStart) lo = mid + 1;
      else hi = mid - 1;
    }
    if (p < 0) return null;
    sliceFrom[i] = p;
    total += starts.length - p;
    expectedStart = shards[i].handoff;
    used = i + 1;
  }
  if (total === 0) return null;

  const idsSab = new SharedArrayBuffer(total * 4);
  const startsSab = new SharedArrayBuffer(total * 4);
  const lengthsSab = new SharedArrayBuffer(total * 4);
  const ids = new Uint32Array(idsSab);
  const starts = new Uint32Array(startsSab);
  const lengths = new Uint32Array(lengthsSab);
  const classes = new Uint8Array(total);
  let off = 0;
  for (let i = 0; i < used; i++) {
    const s = shards[i];
    const p = sliceFrom[i];
    ids.set(p === 0 ? s.ids : s.ids.subarray(p), off);
    starts.set(p === 0 ? s.starts : s.starts.subarray(p), off);
    lengths.set(p === 0 ? s.lengths : s.lengths.subarray(p), off);
    classes.set(p === 0 ? s.classes : s.classes.subarray(p), off);
    off += s.ids.length - p;
  }
  return { ids, starts, lengths, classes, idsSab, startsSab, lengthsSab };
}

/**
 * Extract `[id, start, len]` span triple arrays for each prepass support class
 * in exact file order from the stitched class column.
 */
export function extractPrepassSpanLists(classes, ids, starts, lengths) {
  const counts = new Int32Array(16);
  const n = classes.length;
  for (let i = 0; i < n; i++) {
    const code = classes[i] & PREPASS_CLASS_CODE_MASK;
    if (code >= 4 && code <= 10) counts[code]++;
  }
  const lists = new Map();
  const cursors = new Int32Array(16);
  for (const code of SPAN_CODES) {
    lists.set(code, new Uint32Array(counts[code] * 3));
  }
  for (let i = 0; i < n; i++) {
    const code = classes[i] & PREPASS_CLASS_CODE_MASK;
    if (code < 4 || code > 10) continue;
    const out = lists.get(code);
    const pos = cursors[code];
    out[pos] = ids[i];
    out[pos + 1] = starts[i];
    out[pos + 2] = lengths[i];
    cursors[code] = pos + 3;
  }
  return lists;
}

/**
 * Merge shard-resolved styled-item slices in slice (= file) order with
 * first-wins precedence per entity id.
 */
export function mergeShardStyleSlices(slices) {
  const orphanSeen = new Set();
  const geomSeen = new Set();
  const orphanWin = [];
  const geomWin = [];
  for (const slice of slices) {
    if (!slice) continue;
    for (let i = 0; i < slice.orphanIds.length; i++) {
      const id = slice.orphanIds[i];
      if (!orphanSeen.has(id)) {
        orphanSeen.add(id);
        orphanWin.push([id, slice, i]);
      }
    }
    for (let i = 0; i < slice.geomIds.length; i++) {
      const id = slice.geomIds[i];
      if (!geomSeen.has(id)) {
        geomSeen.add(id);
        geomWin.push([id, slice, i]);
      }
    }
  }
  const orphanIds = new Uint32Array(orphanWin.length);
  const orphanColors = new Float32Array(orphanWin.length * 4);
  for (let k = 0; k < orphanWin.length; k++) {
    const [id, slice, i] = orphanWin[k];
    orphanIds[k] = id;
    orphanColors.set(slice.orphanColors.subarray(i * 4, i * 4 + 4), k * 4);
  }
  const geomIds = new Uint32Array(geomWin.length);
  const geomColors = new Float32Array(geomWin.length * 4);
  for (let k = 0; k < geomWin.length; k++) {
    const [id, slice, i] = geomWin[k];
    geomIds[k] = id;
    geomColors.set(slice.geomColors.subarray(i * 4, i * 4 + 4), k * 4);
  }
  return { orphanIds, orphanColors, geomIds, geomColors };
}

/**
 * Orchestrate the full sharded parallel pre-pass across `pool.workers`:
 * 1) install `sourceSab` once on every worker,
 * 2) parallel `scanEntityIndexShardFromSource` + stitch into SAB index columns,
 * 3) install entity index on every worker + parallel `resolveStyledItemsShardFromSource`
 *    overlapped with main-thread `buildPrePassStreamingSharded`,
 * 4) `finalizePrepassStylesFromSource` on worker 0.
 * Returns null if shard stitching misses (caller falls back to serial prepass).
 */
export async function runShardedPrepass(api, pool, bytes, excludeTypesUpper, onEventFactory) {
  const workers = pool.workers;
  const n = workers.length;
  const len = bytes.byteLength;
  const sourceSab = new SharedArrayBuffer(len);
  new Uint8Array(sourceSab).set(bytes);

  await Promise.all(
    workers.map((w) => pool.callWorker(w, { type: 'set-source', sourceSab, sourceByteLength: len })),
  );

  const shardResults = await Promise.all(
    workers.map((w, i) => {
      const rangeStart = Math.floor((i * len) / n);
      const rangeEnd = i + 1 === n ? len : Math.floor(((i + 1) * len) / n);
      return pool.callWorker(w, { type: 'scan-shard', rangeStart, rangeEnd });
    }),
  );

  const stitched = stitchShards(shardResults);
  if (!stitched) {
    await Promise.all(workers.map((w) => pool.callWorker(w, { type: 'clear' })));
    return null;
  }

  const indexMsg = {
    type: 'set-index',
    indexIdsSab: stitched.idsSab,
    indexStartsSab: stitched.startsSab,
    indexLengthsSab: stitched.lengthsSab,
    indexLen: stitched.ids.length,
  };
  await Promise.all(workers.map((w) => pool.callWorker(w, indexMsg)));

  const spanLists = extractPrepassSpanLists(stitched.classes, stitched.ids, stitched.starts, stitched.lengths);
  const styledSpans = spanLists.get(PREPASS_CLASS_STYLED_ITEM);
  const styledCount = styledSpans.length / 3;
  const sliceCount = Math.min(n * 2, Math.max(1, styledCount));
  const stylePromises = [];
  for (let i = 0; i < sliceCount; i++) {
    const from = Math.floor((i * styledCount) / sliceCount) * 3;
    const to = i + 1 === sliceCount ? styledCount * 3 : Math.floor(((i + 1) * styledCount) / sliceCount) * 3;
    const slice = styledSpans.slice(from, to);
    stylePromises.push(
      pool.callWorker(workers[i % n], { type: 'resolve-styles-shard', spans: slice }, [slice.buffer]),
    );
  }

  // Run sharded discovery on main thread while workers resolve style slices in parallel.
  const collected = onEventFactory();
  try {
    api.buildPrePassStreamingSharded(
      bytes,
      collected.onEvent,
      1_000_000,
      excludeTypesUpper,
      true,
      stitched.ids,
      stitched.starts,
      stitched.lengths,
      stitched.classes,
    );
  } finally {
    api.clearPrePassCache();
  }

  const styleSlices = await Promise.all(stylePromises);
  const merged = mergeShardStyleSlices(styleSlices);
  const fin = await pool.callWorker(
    workers[0],
    {
      type: 'finalize-styles',
      orphanIds: merged.orphanIds,
      orphanColors: merged.orphanColors,
      geomIds: merged.geomIds,
      geomColors: merged.geomColors,
      colourMapSpans: spanLists.get(PREPASS_CLASS_INDEXED_COLOUR_MAP),
      materialDefSpans: spanLists.get(PREPASS_CLASS_MATERIAL_DEF_REPR),
      relMaterialSpans: spanLists.get(PREPASS_CLASS_REL_ASSOCIATES_MATERIAL),
      voidSpans: spanLists.get(PREPASS_CLASS_REL_VOIDS),
      fillsSpans: spanLists.get(PREPASS_CLASS_REL_FILLS),
      aggregateSpans: spanLists.get(PREPASS_CLASS_REL_AGGREGATES),
      planeAngleToRadians: collected.state.meta?.planeAngleToRadians ?? 1.0,
    },
    [
      merged.orphanIds.buffer,
      merged.orphanColors.buffer,
      merged.geomIds.buffer,
      merged.geomColors.buffer,
    ],
  );

  return {
    meta: collected.state.meta,
    columns: collected.state.columns,
    jobChunks: collected.state.jobChunks,
    affinityChunks: collected.state.affinityChunks,
    styles: fin.styles,
    workersPrepared: true,
  };
}

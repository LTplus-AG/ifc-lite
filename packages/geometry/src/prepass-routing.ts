/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure planning helpers of the parallel pipeline (moved out of
 * `geometry-parallel.ts`, which re-exports them): the pre-pass class-byte span
 * lists and content-affinity job routing.
 */

/**
 * Prepass class-byte layout, mirroring the `PREPASS_CLASS_*` definitions in
 * `rust/processing/src/shard_classes.rs` (the source of truth — these are
 * pinned to it by `prepass-class-spans.test.ts`).
 *
 * The producer packs a named code in the LOW bits and composes FLAG bits on
 * top (`PREPASS_CLASS_FLAG_GEOMETRY_JOB` 0x80, `..._FLAG_TYPE_CANDIDATE`
 * 0x40), so a consumer must mask before comparing — the Rust consumer does
 * (`gpu_meshes/prepass_discovery.rs`), and so does {@link extractPrepassSpanLists}.
 */
export const PREPASS_CLASS_CODE_MASK = 0x3f;
/** `IFCSTYLEDITEM`. */
export const PREPASS_CLASS_STYLED_ITEM = 4;
/** `IFCINDEXEDCOLOURMAP`. */
export const PREPASS_CLASS_INDEXED_COLOUR_MAP = 5;
/** `IFCMATERIALDEFINITIONREPRESENTATION`. */
export const PREPASS_CLASS_MATERIAL_DEF_REPR = 6;
/** `IFCRELASSOCIATESMATERIAL`. */
export const PREPASS_CLASS_REL_ASSOCIATES_MATERIAL = 7;
/** `IFCRELVOIDSELEMENT`. */
export const PREPASS_CLASS_REL_VOIDS = 8;
/** `IFCRELFILLSELEMENT`. */
export const PREPASS_CLASS_REL_FILLS = 9;
/** `IFCRELAGGREGATES`. */
export const PREPASS_CLASS_REL_AGGREGATES = 10;
/** `IFCRELDEFINESBYTYPE`. */
export const PREPASS_CLASS_REL_DEFINES_BY_TYPE = 12;
/** `IFCBLOBTEXTURE`. */
export const PREPASS_CLASS_BLOB_TEXTURE = 14;

/** True when any record in `classes` carries the given masked prepass class code. */
export function hasPrepassClass(classes: Uint8Array, code: number): boolean {
  for (let i = 0; i < classes.length; i++) {
    if ((classes[i] & PREPASS_CLASS_CODE_MASK) === code) return true;
  }
  return false;
}

/** The classes the host builds span lists for (every other code is ignored). */
const HOST_SPAN_CLASSES = [
  PREPASS_CLASS_STYLED_ITEM,
  PREPASS_CLASS_INDEXED_COLOUR_MAP,
  PREPASS_CLASS_MATERIAL_DEF_REPR,
  PREPASS_CLASS_REL_ASSOCIATES_MATERIAL,
  PREPASS_CLASS_REL_VOIDS,
  PREPASS_CLASS_REL_FILLS,
  PREPASS_CLASS_REL_AGGREGATES,
  PREPASS_CLASS_REL_DEFINES_BY_TYPE,
] as const;

/**
 * Build one `(id, start, length)` span list per host-consumed prepass class
 * from the stitched shard columns, in FILE ORDER. Every comparison goes
 * through {@link PREPASS_CLASS_CODE_MASK}, so a record that carries a flag bit
 * alongside its named code still lands in its list instead of being dropped.
 * Returns exact-size arrays (one entry per class in `HOST_SPAN_CLASSES`,
 * empty when the file has none).
 */
export function extractPrepassSpanLists(
  classes: Uint8Array,
  ids: Uint32Array,
  starts: Uint32Array,
  lengths: Uint32Array,
): Map<number, Uint32Array> {
  // Sized by the code mask rather than by the highest class the host consumes:
  // a masked code is always < 64, so a class added on the Rust side cannot
  // write out of bounds here (typed arrays discard such writes silently).
  const counts = new Uint32Array(PREPASS_CLASS_CODE_MASK + 1);
  for (let i = 0; i < classes.length; i++) counts[classes[i] & PREPASS_CLASS_CODE_MASK]++;
  const slots = new Map<number, { arr: Uint32Array; w: number }>();
  for (const k of HOST_SPAN_CLASSES) slots.set(k, { arr: new Uint32Array(counts[k] * 3), w: 0 });
  for (let i = 0; i < classes.length; i++) {
    const slot = slots.get(classes[i] & PREPASS_CLASS_CODE_MASK);
    if (!slot) continue;
    slot.arr[slot.w] = ids[i];
    slot.arr[slot.w + 1] = starts[i];
    slot.arr[slot.w + 2] = lengths[i];
    slot.w += 3;
  }
  const spans = new Map<number, Uint32Array>();
  for (const [k, slot] of slots) spans.set(k, slot.arr);
  return spans;
}

/** Persistent stream accounting for bounded affinity ownership (#8451). */
export interface AffinityRoutingState {
  readonly keyUses: Map<number, number>;
  readonly workerJobs: number[];
}

/** Jobs of one key kept on its current worker before reconsidering ownership. */
const MAX_STICKY_KEY_JOBS = 4096;

/** Keep small keys sticky, but share a hot key with an underloaded worker.
 * Pass one state across all chunks of a stream. The round-robin assignment of
 * new keys and routing below the cap remain identical to the original planner. */
export function planAffinityRouting(
  affinity: Uint32Array,
  totalJobs: number,
  workerCount: number,
  keyToWorker: Map<number, number>,
  startWorker: number,
  state: AffinityRoutingState = { keyUses: new Map(), workerJobs: [] },
): { buckets: number[][]; nextWorker: number } {
  const buckets: number[][] = Array.from({ length: workerCount }, () => []);
  for (let i = 0; i < workerCount; i++) state.workerJobs[i] ??= 0;
  let nextWorker = startWorker % workerCount;
  for (let j = 0; j < totalJobs; j++) {
    const key = affinity[j];
    let w = keyToWorker.get(key);
    let uses = state.keyUses.get(key) ?? 0;
    if (w === undefined) {
      w = nextWorker;
      nextWorker = (nextWorker + 1) % workerCount;
      keyToWorker.set(key, w);
    } else if (uses >= MAX_STICKY_KEY_JOBS) {
      w = 0;
      for (let i = 1; i < workerCount; i++) {
        if (state.workerJobs[i] < state.workerJobs[w]) w = i;
      }
      keyToWorker.set(key, w);
      uses = 0;
    }
    state.keyUses.set(key, uses + 1);
    state.workerJobs[w]++;
    buckets[w].push(j);
  }
  return { buckets, nextWorker };
}

/** Threshold above which multi-worker whole-file chunks use the demand-driven work queue. */
export const WHOLE_FILE_QUEUE_MIN_JOBS = 1024;

const WHOLE_FILE_MIN_SLICE_JOBS = 128;
const WHOLE_FILE_MAX_SLICE_JOBS = 512;

/**
 * Target slice size for whole-file demand-driven work-stealing. Caps at 512
 * (matching `DEFAULT_BATCH_SIZING.maxJobs` so large loads incur zero extra WASM
 * calls) while giving medium multi-worker loads enough slices (~3 per worker,
 * floored at 128) for fast workers to steal around CSG stragglers.
 */
export function wholeFileSliceJobs(totalJobs: number, workerCount: number): number {
  if (workerCount <= 1 || totalJobs <= 0) return WHOLE_FILE_MAX_SLICE_JOBS;
  return Math.max(
    WHOLE_FILE_MIN_SLICE_JOBS,
    Math.min(WHOLE_FILE_MAX_SLICE_JOBS, Math.ceil(totalJobs / (workerCount * 3))),
  );
}

/**
 * Partition a whole-file chunk's jobs into repeated/known sticky affinity jobs
 * (kept on one worker for per-batch instancing and mapped-item cache reuse) and
 * unique one-off jobs (routed through the shared demand-driven work queue so
 * fast workers dynamically steal around dense CSG clusters).
 */
export function partitionWholeFileAffinityChunk(
  jobs: Uint32Array,
  affinity: Uint32Array,
  knownKeys: ReadonlyMap<number, number>,
): { stickyJobs: Uint32Array | null; stickyAffinity: Uint32Array | null; uniqueJobs: Uint32Array | null } {
  const totalSubJobs = Math.floor(jobs.length / 3);
  const seen = new Set<number>();
  const repeated = new Set<number>();
  for (let j = 0; j < totalSubJobs; j++) {
    const key = affinity[j];
    if (key === 0) continue;
    if (knownKeys.has(key) || seen.has(key)) repeated.add(key);
    else seen.add(key);
  }
  let stickyCount = 0;
  if (repeated.size > 0) {
    for (let j = 0; j < totalSubJobs; j++) {
      if (repeated.has(affinity[j])) stickyCount++;
    }
  }
  if (stickyCount === 0) return { stickyJobs: null, stickyAffinity: null, uniqueJobs: jobs };
  if (stickyCount === totalSubJobs) return { stickyJobs: jobs, stickyAffinity: affinity, uniqueJobs: null };

  const uniqueCount = totalSubJobs - stickyCount;
  const stickyJobs = new Uint32Array(stickyCount * 3);
  const stickyAffinity = new Uint32Array(stickyCount);
  const uniqueJobs = new Uint32Array(uniqueCount * 3);
  for (let j = 0, sj = 0, uj = 0; j < totalSubJobs; j++) {
    const key = affinity[j], src = j * 3;
    if (repeated.has(key)) {
      const dst = sj * 3;
      stickyJobs[dst] = jobs[src];
      stickyJobs[dst + 1] = jobs[src + 1];
      stickyJobs[dst + 2] = jobs[src + 2];
      stickyAffinity[sj++] = key;
    } else {
      const dst = uj * 3;
      uniqueJobs[dst] = jobs[src];
      uniqueJobs[dst + 1] = jobs[src + 1];
      uniqueJobs[dst + 2] = jobs[src + 2];
      uj++;
    }
  }
  return { stickyJobs, stickyAffinity, uniqueJobs };
}

/** Split a sparse chunk into non-zero mapped affinity jobs and 0-affinity unique jobs. */
export function partitionZeroAffinityChunk(
  jobs: Uint32Array,
  affinity: Uint32Array,
): { mappedJobs: Uint32Array | null; mappedAffinity: Uint32Array | null; localJobs: Uint32Array | null } {
  const totalSubJobs = Math.floor(jobs.length / 3);
  let zeroCount = 0;
  for (let j = 0; j < totalSubJobs; j++) if (affinity[j] === 0) zeroCount++;
  if (zeroCount === totalSubJobs) return { mappedJobs: null, mappedAffinity: null, localJobs: jobs };
  if (zeroCount === 0) return { mappedJobs: jobs, mappedAffinity: affinity, localJobs: null };
  const mappedCount = totalSubJobs - zeroCount;
  const mappedJobs = new Uint32Array(mappedCount * 3);
  const mappedAffinity = new Uint32Array(mappedCount);
  const localJobs = new Uint32Array(zeroCount * 3);
  for (let j = 0, mj = 0, lj = 0; j < totalSubJobs; j++) {
    const key = affinity[j], src = j * 3;
    if (key !== 0) {
      const dst = mj * 3;
      mappedJobs[dst] = jobs[src]; mappedJobs[dst + 1] = jobs[src + 1]; mappedJobs[dst + 2] = jobs[src + 2];
      mappedAffinity[mj++] = key;
    } else {
      const dst = lj * 3;
      localJobs[dst] = jobs[src]; localJobs[dst + 1] = jobs[src + 1]; localJobs[dst + 2] = jobs[src + 2];
      lj++;
    }
  }
  return { mappedJobs, mappedAffinity, localJobs };
}

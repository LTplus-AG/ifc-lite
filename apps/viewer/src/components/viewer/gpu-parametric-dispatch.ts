/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Byte-budget chunking and per-kind isolated compute dispatch for decoded `IFGP`
 * colour buckets (`useGpuParametricDrain`).
 *
 * Splits each of the 5 geometry kinds against `device.limits.maxStorageBufferBindingSize`
 * (using vertex/index byte budgets rather than a fixed item count so large swept disks
 * never exceed the 128 MiB storage-binding limit), falls back to binary splitting if a
 * dispatch still hits a storage limit, and isolates errors per kind so one failure never
 * discards handles from the other kinds in the same colour bucket.
 */

import type {
  DecodedGpuParametricBucket,
  GpuDispatchHandle,
  GpuTessellator,
} from '@ifc-lite/renderer/gpu-tessellation';

type GpuTessModule = typeof import('@ifc-lite/renderer/gpu-tessellation');

const DEFAULT_MAX_STORAGE_BYTES = 128 * 1024 * 1024;
const MAX_ITEMS_PER_DISPATCH = 2048;
const VERTEX_BYTES = 28;
const INDEX_BYTES = 4;

export interface DispatchLimits {
  readonly maxStorageBytes: number;
  readonly maxItems: number;
}

export function resolveDispatchLimits(device: Pick<GPUDevice, 'limits'> | null | undefined): DispatchLimits {
  const raw = device?.limits?.maxStorageBufferBindingSize;
  const maxStorageBytes = typeof raw === 'number' && Number.isFinite(raw) && raw > 0
    ? Math.floor(Math.min(raw, DEFAULT_MAX_STORAGE_BYTES) * 0.75)
    : Math.floor(DEFAULT_MAX_STORAGE_BYTES * 0.75);
  return { maxStorageBytes, maxItems: MAX_ITEMS_PER_DISPATCH };
}

/** Scan local entity IDs from an IFGP v1 blob synchronously (works even when lazy shader import fails). */
export function extractIfgpLocalEntityIds(bytes: ArrayBuffer): number[] {
  if (bytes.byteLength < 12) return [];
  const dv = new DataView(bytes);
  if (dv.getUint32(0, true) !== 0x5047_4649 || dv.getUint32(4, true) !== 1) return [];
  const count = dv.getUint32(8, true);
  const out: number[] = [];
  let off = 12;
  for (let i = 0; i < count && off + 124 <= dv.byteLength; i++) {
    const localId = dv.getUint32(off + 4, true);
    const next = off + 124 + dv.getUint32(off + 120, true);
    out.push(localId);
    if (next > dv.byteLength) break;
    off = next;
  }
  return out;
}

/** Partition `items` into contiguous slices whose cumulative estimated buffer bytes stay within `limits`. */
export function chunkByByteBudget<T>(
  items: readonly T[],
  estimateBytes: (item: T) => number,
  limits: DispatchLimits,
): (readonly T[])[] {
  if (items.length === 0) return [];
  const chunks: (readonly T[])[] = [];
  let start = 0;
  let bytes = 0;
  for (let i = 0; i < items.length; i++) {
    const itemBytes = Math.max(1, estimateBytes(items[i]!));
    if (i > start && (i - start >= limits.maxItems || bytes + itemBytes > limits.maxStorageBytes)) {
      chunks.push(items.slice(start, i));
      start = i;
      bytes = 0;
    }
    bytes += itemBytes;
  }
  chunks.push(start === 0 ? items : items.slice(start));
  return chunks;
}

interface PackedSummary {
  readonly count: number;
  readonly totalVertices: number;
  readonly totalIndices: number;
  readonly fallbackIndices: readonly number[];
}

function exceedsStorageLimit(packed: PackedSummary, maxStorageBytes: number): boolean {
  return packed.totalVertices * VERTEX_BYTES > maxStorageBytes
    || packed.totalIndices * INDEX_BYTES > maxStorageBytes;
}

export interface ColorBucketDispatchResult {
  readonly handles: GpuDispatchHandle[];
  /** Entity IDs submitted in each corresponding handle (parallel to `handles`, used if a handle resolves with zero spans/indices). */
  readonly handleEntityIds: readonly (readonly number[])[];
  /** Global entity IDs rejected by a GPU packer or failed during dispatch (need CPU fallback). */
  readonly fallbackEntityIds: number[];
}

/** Pack and dispatch one kind with automatic binary splitting when a packed buffer exceeds storage limits. */
function dispatchKindWithSplit<T extends { readonly entityId: number }, P extends PackedSummary>(
  items: readonly T[],
  estimateBytes: (item: T) => number,
  pack: (slice: readonly T[]) => P,
  dispatch: (packed: P) => GpuDispatchHandle,
  kindLabel: string,
  limits: DispatchLimits,
  outHandles: GpuDispatchHandle[],
  outHandleEntityIds: number[][],
  outFallbackIds: number[],
): void {
  const runSlice = (slice: readonly T[]): void => {
    if (slice.length === 0) return;
    let packed: P;
    try {
      packed = pack(slice);
    } catch (err) {
      console.warn(`[useGpuParametricDrain] ${kindLabel} GPU pack failed:`, err);
      for (const item of slice) outFallbackIds.push(item.entityId);
      return;
    }
    if (packed.count > 0 && exceedsStorageLimit(packed, limits.maxStorageBytes) && slice.length > 1) {
      const mid = Math.ceil(slice.length / 2);
      runSlice(slice.slice(0, mid));
      runSlice(slice.slice(mid));
      return;
    }
    const recordRejected = () => {
      if (packed.fallbackIndices.length === 0) return;
      console.warn(`[useGpuParametricDrain] ${packed.fallbackIndices.length} ${kindLabel} item(s) rejected by GPU packer`);
      for (const idx of packed.fallbackIndices) {
        const item = slice[idx];
        if (item) outFallbackIds.push(item.entityId);
      }
    };
    if (packed.count === 0) {
      recordRejected();
      return;
    }
    const rejectedSet = packed.fallbackIndices.length > 0 ? new Set(packed.fallbackIndices) : null;
    try {
      const submittedIds: number[] = [];
      for (let i = 0; i < slice.length; i++) {
        if (!rejectedSet?.has(i)) submittedIds.push(slice[i]!.entityId);
      }
      outHandles.push(dispatch(packed));
      outHandleEntityIds.push(submittedIds);
      recordRejected();
    } catch (err) {
      if (slice.length > 1) {
        const mid = Math.ceil(slice.length / 2);
        runSlice(slice.slice(0, mid));
        runSlice(slice.slice(mid));
        return;
      }
      recordRejected();
      console.warn(`[useGpuParametricDrain] ${kindLabel} GPU dispatch threw:`, err);
      for (let i = 0; i < slice.length; i++) {
        if (!rejectedSet?.has(i)) outFallbackIds.push(slice[i]!.entityId);
      }
    }
  };
  for (const chunk of chunkByByteBudget(items, estimateBytes, limits)) {
    runSlice(chunk);
  }
}

export function dispatchColorBucket(
  bucket: DecodedGpuParametricBucket,
  mod: Pick<
    GpuTessModule,
    | 'packParametricExtrusions'
    | 'packArbitraryExtrusions'
    | 'packSweptDisks'
    | 'packRevolvedSolids'
    | 'packSurfaceCurveSweeps'
  >,
  tessellator: Pick<
    GpuTessellator,
    | 'dispatchParametricExtrusions'
    | 'dispatchArbitraryExtrusions'
    | 'dispatchSweptDisks'
    | 'dispatchRevolvedSolids'
    | 'dispatchSurfaceCurveSweeps'
  >,
  limits: DispatchLimits,
): ColorBucketDispatchResult {
  const handles: GpuDispatchHandle[] = [];
  const handleEntityIds: number[][] = [];
  const fallbackEntityIds: number[] = [];
  if (bucket.parametric.length > 0) {
    dispatchKindWithSplit(
      bucket.parametric,
      () => 256 * VERTEX_BYTES,
      (s) => mod.packParametricExtrusions(s),
      (p) => tessellator.dispatchParametricExtrusions(p, { readFallbackFlags: true }),
      'parametric',
      limits,
      handles,
      handleEntityIds,
      fallbackEntityIds,
    );
  }
  if (bucket.arbitrary.length > 0) {
    dispatchKindWithSplit(
      bucket.arbitrary,
      (it) => Math.max(16, (it.outer.length / 2) * 8) * VERTEX_BYTES,
      (s) => mod.packArbitraryExtrusions(s),
      (p) => tessellator.dispatchArbitraryExtrusions(p, { readFallbackFlags: true }),
      'arbitrary',
      limits,
      handles,
      handleEntityIds,
      fallbackEntityIds,
    );
  }
  if (bucket.sweptDisk.length > 0) {
    dispatchKindWithSplit(
      bucket.sweptDisk,
      (it) => Math.max(1, it.points.length / 3) * Math.max(3, it.segments) * (it.innerRadius ? 2 : 1) * VERTEX_BYTES,
      (s) => mod.packSweptDisks(s),
      (p) => tessellator.dispatchSweptDisks(p, { readFallbackFlags: true }),
      'swept-disk',
      limits,
      handles,
      handleEntityIds,
      fallbackEntityIds,
    );
  }
  if (bucket.revolved.length > 0) {
    dispatchKindWithSplit(
      bucket.revolved,
      (it) => Math.max(3, it.segments) * Math.max(3, it.outer.length / 2) * 4 * VERTEX_BYTES,
      (s) => mod.packRevolvedSolids(s),
      (p) => tessellator.dispatchRevolvedSolids(p, { readFallbackFlags: true }),
      'revolved',
      limits,
      handles,
      handleEntityIds,
      fallbackEntityIds,
    );
  }
  if (bucket.surfaceSweep.length > 0) {
    dispatchKindWithSplit(
      bucket.surfaceSweep,
      (it) => Math.max(2, it.points.length / 3) * Math.max(3, it.outer.length / 2) * 4 * VERTEX_BYTES,
      (s) => mod.packSurfaceCurveSweeps(s),
      (p) => tessellator.dispatchSurfaceCurveSweeps(p, { readFallbackFlags: true }),
      'surface-sweep',
      limits,
      handles,
      handleEntityIds,
      fallbackEntityIds,
    );
  }
  return { handles, handleEntityIds, fallbackEntityIds };
}

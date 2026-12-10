/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Spatial coalescing for anchored RTE line-overlay partitions (#13050).
 *
 * Keeps `section-2d-line-buffer.ts` focused on GPU buffer ownership and
 * dynamic uniform binding while this pure-CPU module groups spatially nearby
 * anchors within ±{@link MAX_RTE_LOCAL_METRES} in O(N) time. Because each
 * coalesced batch keeps vertices within ±8,192 m of its anchor, draw-time
 * eye-envelope gating (±1,000,000 m) matches the same partition granularity
 * already produced by viewer-side `anchorWorldLineVertices`.
 */

import { MAX_RTE_LOCAL_METRES } from './relative-to-eye.js';

/** Cap per-cell candidate probes so pathological full-span overlaps stay O(N). */
const MAX_CELL_PROBES = 8;
/** Visit the exact cell before its 26 neighbours so same-site anchors match on probe 1. */
const CELL_OFFSETS = [0, -1, 1] as const;

export interface ValidatedLineInput {
  data: Float32Array;
  anchor: readonly [number, number, number] | null;
}

export interface CoalescedLinePart {
  data: Float32Array;
  origin: readonly [number, number, number] | null;
}

export interface CoalescedLineBatch {
  anchor: readonly [number, number, number] | null;
  parts: CoalescedLinePart[];
  totalFloats: number;
}

function fitsCoalescedAxis(min: number, max: number, delta: number): boolean {
  return Math.abs(Math.fround(min + delta)) <= MAX_RTE_LOCAL_METRES
    && Math.abs(Math.fround(max + delta)) <= MAX_RTE_LOCAL_METRES;
}

function localBounds(data: Float32Array): readonly [number, number, number, number, number, number] {
  let minX = data[0], maxX = data[0];
  let minY = data[1], maxY = data[1];
  let minZ = data[2], maxZ = data[2];
  for (let i = 3; i < data.length; i += 3) {
    const x = data[i], y = data[i + 1], z = data[i + 2];
    if (x < minX) minX = x; else if (x > maxX) maxX = x;
    if (y < minY) minY = y; else if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; else if (z > maxZ) maxZ = z;
  }
  return [minX, maxX, minY, maxY, minZ, maxZ];
}

export function coalesceValidatedLineInputs(
  inputs: readonly ValidatedLineInput[],
  maxVertexBufferBytes: number,
): CoalescedLineBatch[] {
  const batches: CoalescedLineBatch[] = [];
  const buckets = new Map<string, CoalescedLineBatch[]>();

  for (const input of inputs) {
    const { anchor, data } = input;
    if (!anchor) {
      // Legacy world-f32 partitions bind the world clip block and never merge with RTE partitions.
      batches.push({ anchor: null, parts: [{ data, origin: null }], totalFloats: data.length });
      continue;
    }

    const [minX, maxX, minY, maxY, minZ, maxZ] = localBounds(data);
    const cx = Math.floor(anchor[0] / MAX_RTE_LOCAL_METRES);
    const cy = Math.floor(anchor[1] / MAX_RTE_LOCAL_METRES);
    const cz = Math.floor(anchor[2] / MAX_RTE_LOCAL_METRES);

    let target: CoalescedLineBatch | null = null;
    search: for (const ox of CELL_OFFSETS) {
      for (const oy of CELL_OFFSETS) {
        for (const oz of CELL_OFFSETS) {
          const candidates = buckets.get(`${cx + ox},${cy + oy},${cz + oz}`);
          if (!candidates) continue;
          const limit = Math.min(candidates.length, MAX_CELL_PROBES);
          for (let i = 0; i < limit; i++) {
            const candidate = candidates[i];
            if ((candidate.totalFloats + data.length) * Float32Array.BYTES_PER_ELEMENT > maxVertexBufferBytes) {
              continue;
            }
            const origin = candidate.anchor!;
            if (
              fitsCoalescedAxis(minX, maxX, anchor[0] - origin[0])
              && fitsCoalescedAxis(minY, maxY, anchor[1] - origin[1])
              && fitsCoalescedAxis(minZ, maxZ, anchor[2] - origin[2])
            ) {
              target = candidate;
              break search;
            }
          }
        }
      }
    }

    if (target) {
      target.parts.push({ data, origin: anchor });
      target.totalFloats += data.length;
    } else {
      const batch: CoalescedLineBatch = { anchor, parts: [{ data, origin: anchor }], totalFloats: data.length };
      batches.push(batch);
      const key = `${cx},${cy},${cz}`;
      const list = buckets.get(key);
      if (list) list.push(batch); else buckets.set(key, [batch]);
    }
  }

  return batches;
}

export function materializeLineBatch(batch: CoalescedLineBatch): Float32Array {
  if (batch.parts.length === 1) return batch.parts[0].data;
  const merged = new Float32Array(batch.totalFloats);
  const origin = batch.anchor!;
  let writeOffset = 0;
  for (const part of batch.parts) {
    const dx = part.origin![0] - origin[0];
    const dy = part.origin![1] - origin[1];
    const dz = part.origin![2] - origin[2];
    const src = part.data;
    if (dx === 0 && dy === 0 && dz === 0) {
      merged.set(src, writeOffset);
      writeOffset += src.length;
    } else {
      for (let i = 0; i < src.length; i += 3) {
        merged[writeOffset++] = src[i] + dx;
        merged[writeOffset++] = src[i + 1] + dy;
        merged[writeOffset++] = src[i + 2] + dz;
      }
    }
  }
  return merged;
}

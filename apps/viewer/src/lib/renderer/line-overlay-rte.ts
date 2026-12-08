/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared render-boundary conversion for viewer-produced world-space line
 * overlays. World values remain JavaScript f64 until this function subtracts
 * a source anchor; only the small local residual is materialised as f32.
 */

import type { Renderer } from '@ifc-lite/renderer';

/** Exact payload accepted by Renderer.setLineOverlay; never a look-alike. */
export type RendererLineVertices = Exclude<Parameters<Renderer['setLineOverlay']>[1], null>;
export type AnchoredRendererLineVertices = Extract<RendererLineVertices, { localVertices: Float32Array }>;

const EMPTY_F32 = new Float32Array(0);
/** One RTE partition's local f32 extent; larger line segments are split. */
export const MAX_ANCHORED_LINE_EXTENT_METRES = 8_192;
/** Cap per-cell probes so overlapping full-extent inputs stay O(N). */
const MAX_CELL_PROBES = 8;
/** Cap one viewer-coalesced partition well below WebGPU's 256 MiB min `maxBufferSize`. */
const MAX_COALESCED_VERTEX_BYTES = 16 * 1024 * 1024;
/** Visit the exact cell before its 26 neighbours so same-site geometry matches immediately. */
const CELL_OFFSETS = [0, -1, 1] as const;

interface MutablePartition {
  index: number;
  origin: readonly [number, number, number];
  values: number[];
  owners: number[];
}

function segmentFitsOrigin(
  origin: readonly [number, number, number],
  sx: number, sy: number, sz: number,
  ex: number, ey: number, ez: number,
): boolean {
  return Math.abs(sx - origin[0]) <= MAX_ANCHORED_LINE_EXTENT_METRES
    && Math.abs(sy - origin[1]) <= MAX_ANCHORED_LINE_EXTENT_METRES
    && Math.abs(sz - origin[2]) <= MAX_ANCHORED_LINE_EXTENT_METRES
    && Math.abs(ex - origin[0]) <= MAX_ANCHORED_LINE_EXTENT_METRES
    && Math.abs(ey - origin[1]) <= MAX_ANCHORED_LINE_EXTENT_METRES
    && Math.abs(ez - origin[2]) <= MAX_ANCHORED_LINE_EXTENT_METRES;
}

/** Convert non-empty f64 world line data into the renderer-owned RTE payload. */
export function anchorWorldLineVertices(vertices: readonly number[], ownerIds?: readonly number[]): RendererLineVertices {
  if (vertices.length === 0) return EMPTY_F32;
  for (const coordinate of vertices) {
    if (!Number.isFinite(coordinate)) {
      throw new RangeError(`World line overlay coordinates must be finite; received ${coordinate}.`);
    }
  }
  if (vertices.length < 3) return new Float32Array(vertices);
  const partitions: MutablePartition[] = [];
  const buckets = new Map<string, MutablePartition[]>();

  const append = (
    sx: number, sy: number, sz: number,
    ex: number, ey: number, ez: number,
    ownerId: number,
  ): void => {
    // A partition is a spatial batch, rather than a segment. Picking the earliest
    // fitting anchor in the 3x3x3 cell neighbourhood preserves source order while
    // keeping thousands of distant partitions O(N) instead of O(N^2) (#13050).
    const cx = Math.floor(sx / MAX_ANCHORED_LINE_EXTENT_METRES);
    const cy = Math.floor(sy / MAX_ANCHORED_LINE_EXTENT_METRES);
    const cz = Math.floor(sz / MAX_ANCHORED_LINE_EXTENT_METRES);
    let partition: MutablePartition | null = null;
    for (const ox of CELL_OFFSETS) {
      for (const oy of CELL_OFFSETS) {
        for (const oz of CELL_OFFSETS) {
          const candidates = buckets.get(`${cx + ox},${cy + oy},${cz + oz}`);
          if (!candidates) continue;
          const limit = Math.min(candidates.length, MAX_CELL_PROBES);
          for (let i = 0; i < limit; i++) {
            const candidate = candidates[i];
            if (partition && candidate.index >= partition.index) break;
            if (segmentFitsOrigin(candidate.origin, sx, sy, sz, ex, ey, ez)) {
              partition = candidate;
              break;
            }
          }
        }
      }
    }
    if (!partition) {
      partition = { index: partitions.length, origin: [sx, sy, sz], values: [], owners: [] };
      partitions.push(partition);
      const key = `${cx},${cy},${cz}`;
      const list = buckets.get(key);
      if (list) list.push(partition); else buckets.set(key, [partition]);
    }
    partition.owners.push(ownerId);
    const [ox, oy, oz] = partition.origin;
    partition.values.push(sx - ox, sy - oy, sz - oz, ex - ox, ey - oy, ez - oz);
  };

  for (let index = 0; index + 5 < vertices.length; index += 6) {
    const sx = vertices[index], sy = vertices[index + 1], sz = vertices[index + 2];
    const ex = vertices[index + 3], ey = vertices[index + 4], ez = vertices[index + 5];
    const dx = ex - sx, dy = ey - sy, dz = ez - sz;
    const pieces = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) / MAX_ANCHORED_LINE_EXTENT_METRES));
    const ownerId = ownerIds?.[index / 6] ?? 0;
    if (pieces === 1) {
      append(sx, sy, sz, ex, ey, ez, ownerId);
    } else {
      for (let piece = 0; piece < pieces; piece++) {
        const t0 = piece / pieces, t1 = (piece + 1) / pieces;
        append(
          sx + dx * t0, sy + dy * t0, sz + dz * t0,
          sx + dx * t1, sy + dy * t1, sz + dz * t1,
          ownerId,
        );
      }
    }
  }
  const result: AnchoredRendererLineVertices[] = partitions.map(({ origin, values, owners }) => ({
    origin,
    localVertices: new Float32Array(values),
    ...(ownerIds ? { ownerIds: new Uint32Array(owners) } : {}),
  }));
  if (result.length === 1) return result[0];
  return result;
}

function partitionBounds(v: Float32Array): readonly [number, number, number, number, number, number] {
  let minX = v[0], maxX = v[0];
  let minY = v[1], maxY = v[1];
  let minZ = v[2], maxZ = v[2];
  for (let i = 3; i < v.length; i += 3) {
    const x = v[i], y = v[i + 1], z = v[i + 2];
    if (x < minX) minX = x; else if (x > maxX) maxX = x;
    if (y < minY) minY = y; else if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; else if (z > maxZ) maxZ = z;
  }
  return [minX, maxX, minY, maxY, minZ, maxZ];
}

function axisFits(min: number, max: number, delta: number): boolean {
  return Math.abs(Math.fround(min + delta)) <= MAX_ANCHORED_LINE_EXTENT_METRES
    && Math.abs(Math.fround(max + delta)) <= MAX_ANCHORED_LINE_EXTENT_METRES;
}

/**
 * Coalesce multiple independently-anchored payloads (e.g. multiple DXF underlays
 * on the same building site) into shared spatial partitions within
 * ±{@link MAX_ANCHORED_LINE_EXTENT_METRES} (#13050).
 */
export function coalesceAnchoredLinePartitions(
  partitions: readonly AnchoredRendererLineVertices[],
  maxPartitionBytes: number = MAX_COALESCED_VERTEX_BYTES,
): RendererLineVertices {
  if (partitions.length === 0) return EMPTY_F32;
  if (partitions.length === 1) return partitions[0];

  interface Group {
    origin: readonly [number, number, number];
    parts: AnchoredRendererLineVertices[];
    totalFloats: number;
    hasOwners: boolean;
  }

  const groups: Group[] = [];
  const buckets = new Map<string, Group[]>();

  for (const part of partitions) {
    if (part.localVertices.length < 3) continue;
    const [minX, maxX, minY, maxY, minZ, maxZ] = partitionBounds(part.localVertices);
    const cx = Math.floor(part.origin[0] / MAX_ANCHORED_LINE_EXTENT_METRES);
    const cy = Math.floor(part.origin[1] / MAX_ANCHORED_LINE_EXTENT_METRES);
    const cz = Math.floor(part.origin[2] / MAX_ANCHORED_LINE_EXTENT_METRES);

    let target: Group | null = null;
    search: for (const ox of CELL_OFFSETS) {
      for (const oy of CELL_OFFSETS) {
        for (const oz of CELL_OFFSETS) {
          const candidates = buckets.get(`${cx + ox},${cy + oy},${cz + oz}`);
          if (!candidates) continue;
          const limit = Math.min(candidates.length, MAX_CELL_PROBES);
          for (let i = 0; i < limit; i++) {
            const candidate = candidates[i];
            if ((candidate.totalFloats + part.localVertices.length) * Float32Array.BYTES_PER_ELEMENT > maxPartitionBytes) {
              continue;
            }
            if (
              axisFits(minX, maxX, part.origin[0] - candidate.origin[0])
              && axisFits(minY, maxY, part.origin[1] - candidate.origin[1])
              && axisFits(minZ, maxZ, part.origin[2] - candidate.origin[2])
            ) {
              target = candidate;
              break search;
            }
          }
        }
      }
    }

    if (target) {
      target.parts.push(part);
      target.totalFloats += part.localVertices.length;
      if (part.ownerIds) target.hasOwners = true;
    } else {
      const group: Group = {
        origin: part.origin,
        parts: [part],
        totalFloats: part.localVertices.length,
        hasOwners: Boolean(part.ownerIds),
      };
      groups.push(group);
      const key = `${cx},${cy},${cz}`;
      const list = buckets.get(key);
      if (list) list.push(group); else buckets.set(key, [group]);
    }
  }

  if (groups.length === 0) return EMPTY_F32;

  const result: AnchoredRendererLineVertices[] = groups.map((group) => {
    if (group.parts.length === 1) return group.parts[0];
    const localVertices = new Float32Array(group.totalFloats);
    const ownerIds = group.hasOwners ? new Uint32Array(Math.floor(group.totalFloats / 6)) : undefined;
    let vertexOffset = 0;
    let ownerOffset = 0;
    for (const part of group.parts) {
      const dx = part.origin[0] - group.origin[0];
      const dy = part.origin[1] - group.origin[1];
      const dz = part.origin[2] - group.origin[2];
      const src = part.localVertices;
      if (dx === 0 && dy === 0 && dz === 0) {
        localVertices.set(src, vertexOffset);
        vertexOffset += src.length;
      } else {
        for (let i = 0; i < src.length; i += 3) {
          localVertices[vertexOffset++] = src[i] + dx;
          localVertices[vertexOffset++] = src[i + 1] + dy;
          localVertices[vertexOffset++] = src[i + 2] + dz;
        }
      }
      if (ownerIds) {
        const segs = Math.floor(src.length / 6);
        if (part.ownerIds) ownerIds.set(part.ownerIds.subarray(0, segs), ownerOffset);
        ownerOffset += segs;
      }
    }
    return ownerIds ? { origin: group.origin, localVertices, ownerIds } : { origin: group.origin, localVertices };
  });

  return result.length === 1 ? result[0] : result;
}

/** Return local float data for empty checks and test inspection. */
export function rendererLineVertexData(vertices: RendererLineVertices): Float32Array {
  if (vertices instanceof Float32Array) return vertices;
  if ('localVertices' in vertices) return vertices.localVertices;
  const length = vertices.reduce((sum, partition) => sum + partition.localVertices.length, 0);
  const joined = new Float32Array(length);
  let offset = 0;
  for (const partition of vertices) {
    joined.set(partition.localVertices, offset);
    offset += partition.localVertices.length;
  }
  return joined;
}

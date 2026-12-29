/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { UNBOUNDED_INSTANCE_STRIDE, type UnboundedHlodBoxRecord, type UnboundedTileLayer } from '@ifc-lite/renderer/unbounded';
import type { UnboundedPrototypePayload, UnboundedTileMeta, UnboundedTilePayload } from './tile-codec.js';
import { protoHashKey } from './unbounded-mesher-pack.js';

export interface DemandLayer {
  signal: AbortSignal;
  onWarning: (error: Error) => void;
  layer: Pick<UnboundedTileLayer, 'hasTile' | 'evictTile' | 'uploadTile' | 'fitsBeside' | 'isFull' | 'memoryFreed'>
    & Partial<Pick<UnboundedTileLayer, 'setHlodBoxes'>>;
  hlod?: {
    boxes: UnboundedTileMeta[];
    origin: readonly [number, number, number];
    modelBounds?: Parameters<UnboundedTileLayer['setHlodBoxes']>[2];
    redraw: () => void;
  };
}

type Point = [number, number, number];
type Box = Omit<UnboundedHlodBoxRecord, 'min' | 'max'> & { min: Point; max: Point };

// Bound both the work per refusal and the extra leaves retained for the session.
const MAX_SAMPLES = 4096;
const MAX_EXTRA = 8192;
const CELL = 8;
/** A longer shape can have a gap of its own, so it is boxed triangle by triangle. */
const MAX_WHOLE = 32;
const TRIANGLES_PER_SHAPE = 64;
const PROTOTYPE_VERTEX_BYTES = 16;

/** Extend the box of this product in the cell around the middle of `min` and `max`. */
function cover(boxes: Map<string, Box>, limit: number, tileId: number, id: number, rgba8: number, min: Point, max: Point): void {
  if (!min.every(Number.isFinite) || !max.every(Number.isFinite)) return;
  const key = id + ':' + min.map((lo, axis) => Math.floor((lo + max[axis]!) / 2 / CELL)).join(',');
  let box = boxes.get(key);
  if (!box) {
    if (boxes.size >= limit) return;
    box = { tileId, sampleProductId: id, rgba8, min: [...min], max: [...max] };
    boxes.set(key, box);
  }
  // Give planar geometry a nonzero thickness for the HLOD octree.
  for (const axis of [0, 1, 2] as const) {
    box.min[axis] = Math.min(box.min[axis], min[axis] - 0.01);
    box.max[axis] = Math.max(box.max[axis], max[axis] + 0.01);
  }
}

/** File order gives no spatial locality, even within a product. Bound only
 * indexed points of the same product in the same eight-metre cell. */
function flatBoxes(tile: UnboundedTilePayload, boxes: Map<string, Box>, limit: number): void {
  const pages = [...tile.opaquePages, ...tile.transparentPages];
  const step = Math.max(1, Math.ceil(pages.reduce((n, p) => n + p.indices.length, 0) / MAX_SAMPLES));
  let next = 0;
  for (const { vertices, indices, vertexCount } of pages) {
    if (vertices.byteLength !== vertexCount * 20) continue;
    const data = new DataView(vertices.buffer, vertices.byteOffset, vertices.byteLength);
    for (; next < indices.length; next += step) {
      const index = indices[next]!;
      if (index >= vertexCount) continue;
      const offset = index * 20, slot = data.getUint32(offset + 16, true);
      const id = tile.productIds[slot], rgba8 = tile.productColors[slot];
      if (!id || rgba8 === undefined) continue;
      const point: Point = [
        tile.originYup[0] + data.getFloat32(offset, true),
        tile.originYup[1] + data.getFloat32(offset + 4, true),
        tile.originYup[2] + data.getFloat32(offset + 8, true),
      ];
      cover(boxes, limit, tile.tileId, id, rgba8, point, point);
    }
    next -= indices.length;
  }
}

interface Group { rows: DataView; count: number; shape: UnboundedPrototypePayload }

/** The instances whose shape came with the tile. */
function instancedGroups(tile: UnboundedTilePayload): Group[] {
  const shapes = new Map(tile.prototypes.map(shape => [protoHashKey(shape.hashLo, shape.hashHi), shape]));
  return tile.instancedGroups.flatMap(({ hashLo, hashHi, instances }) => {
    const shape = hashLo === undefined || hashHi === undefined ? undefined : shapes.get(protoHashKey(hashLo, hashHi));
    if (!shape || instances.byteLength % UNBOUNDED_INSTANCE_STRIDE) return [];
    const rows = new DataView(instances.buffer, instances.byteOffset, instances.byteLength);
    return [{ rows, count: instances.byteLength / UNBOUNDED_INSTANCE_STRIDE, shape }];
  });
}

/** Where the instance at `at` puts the box from `lo` to `hi` of its shape. Its first 48 bytes are three rows of a 3 x 4 matrix. */
function placed(rows: DataView, at: number, origin: UnboundedTilePayload['originYup'], lo: ArrayLike<number>, hi: ArrayLike<number>): [Point, Point] {
  const min: Point = [...origin], max: Point = [...origin];
  for (const axis of [0, 1, 2] as const) {
    const row = at + axis * 16, shift = rows.getFloat32(row + 12, true);
    min[axis] += shift;
    max[axis] += shift;
    for (const column of [0, 1, 2] as const) {
      const scale = rows.getFloat32(row + column * 4, true);
      min[axis] += Math.min(scale * lo[column]!, scale * hi[column]!);
      max[axis] += Math.max(scale * lo[column]!, scale * hi[column]!);
    }
  }
  return [min, max];
}

const isLong = (min: Point, max: Point): boolean => min.some((lo, axis) => max[axis]! - lo > MAX_WHOLE);

/** One box around each instance. Take them from all over the tile first, so
 * that the limit does not leave out everything after the first products. */
function instancedBoxes(tile: UnboundedTilePayload, groups: readonly Group[], total: number, boxes: Map<string, Box>, limit: number): void {
  const step = Math.max(1, Math.ceil(total / (limit - boxes.size)));
  const long: Array<{ rows: DataView; at: number; shape: UnboundedPrototypePayload }> = [];
  let samples = 0;
  const add = (rows: DataView, at: number, lo: ArrayLike<number>, hi: ArrayLike<number>): boolean => {
    const [min, max] = placed(rows, at, tile.originYup, lo, hi);
    if (isLong(min, max)) return false;
    const id = rows.getUint32(at + 52, true);
    if (id) cover(boxes, limit, tile.tileId, id, rows.getUint32(at + 48, true), min, max);
    return true;
  };
  for (let first = 0; first < step && samples < MAX_SAMPLES; first++) {
    let next = first;
    for (const { rows, count, shape } of groups) {
      const lo = shape.localBounds.subarray(0, 3), hi = shape.localBounds.subarray(3, 6);
      for (; next < count && samples < MAX_SAMPLES; next += step, samples++) {
        const at = next * UNBOUNDED_INSTANCE_STRIDE;
        if (!add(rows, at, lo, hi)) long.push({ rows, at, shape });
      }
      next -= count;
    }
  }
  // One triangle of each long shape in turn, so that the first does not use up the limit.
  samples = 0;
  for (let turn = 0; turn < TRIANGLES_PER_SHAPE; turn++) {
    for (const { rows, at, shape: { vertices, indices } } of long) {
      if (samples++ >= MAX_SAMPLES) return;
      const triangles = Math.floor(indices.length / 3);
      if (turn >= triangles) continue;
      const start = Math.floor(turn * Math.max(1, triangles / TRIANGLES_PER_SHAPE)) * 3;
      const data = new DataView(vertices.buffer, vertices.byteOffset, vertices.byteLength);
      const corners = [...indices.subarray(start, start + 3)].map(index => index * PROTOTYPE_VERTEX_BYTES);
      if (corners.some(offset => offset + PROTOTYPE_VERTEX_BYTES > data.byteLength)) continue;
      const points = corners.map((offset): Point => [data.getFloat32(offset, true), data.getFloat32(offset + 4, true), data.getFloat32(offset + 8, true)]);
      const side = (pick: (...values: number[]) => number) => [0, 1, 2].map(axis => pick(...points.map(point => point[axis]!)));
      // The box of a long triangle would cover too much, so mark its corners only.
      if (!add(rows, at, side(Math.min), side(Math.max))) for (const point of points) add(rows, at, point, point);
    }
  }
}

function spatialBoxes(tile: UnboundedTilePayload, limit: number): Box[] {
  const boxes = new Map<string, Box>(), groups = instancedGroups(tile);
  const instances = groups.reduce((sum, { count }) => sum + count, 0);
  // Flat geometry leaves up to half of the boxes to instances.
  flatBoxes(tile, boxes, limit - Math.min(instances, limit / 2));
  if (instances) instancedBoxes(tile, groups, instances, boxes, limit);
  return [...boxes.values()];
}

/** Keep the real tile id so residency hides every leaf and eviction restores it. */
export class DemandProxies {
  private readonly samples = new Map<number, Box[]>();
  private readonly refusedIds = new Set<number>();
  private readonly extra: Box[] = [];
  private readonly empty = new Set<number>();
  private readonly retired = new Set<number>();
  private changed = false;

  constructor(private readonly tiles: readonly UnboundedTileMeta[], private readonly options: DemandLayer) {
    options.signal.addEventListener('abort', () => {
      this.samples.clear();
      this.refusedIds.clear();
      this.extra.length = 0;
      this.empty.clear();
      this.retired.clear();
    }, { once: true });
  }

  /** Only called for open tiles and their open split parts, before placement
   * clears unplaced. Ordinary padded spatial siblings never enter this path. */
  sample(tile: UnboundedTileMeta, payload: UnboundedTilePayload): void {
    if (!tile.suppressHlod || !this.options.layer.setHlodBoxes || this.extra.length >= MAX_EXTRA) return;
    const boxes = spatialBoxes(payload, 64);
    if (!boxes.length) return;
    // Keep at most 128 placement summaries, including those still loading.
    if (this.samples.size >= 128) {
      const oldest = this.samples.keys().next().value!;
      this.samples.delete(oldest);
      this.refusedIds.delete(oldest);
    }
    this.samples.set(tile.tileId, boxes);
  }

  /** A base box represents every split sibling. Incomplete and failed reads
   * cannot prove it empty. Rebuild both draw and pick lists once at idle. */
  completeEmpty(tile: UnboundedTileMeta, parts?: readonly UnboundedTileMeta[]): void {
    const root = parts?.[0] ?? tile;
    if (root.suppressHlod || !this.options.layer.setHlodBoxes) return;
    if (parts) {
      this.empty.add(tile.tileId);
      if (!parts.every(part => this.empty.has(part.tileId))) return;
      for (const part of parts) this.empty.delete(part.tileId);
    }
    this.retired.add(root.tileId);
    this.changed = true;
  }

  refused(id: number): void {
    if (this.samples.has(id)) this.refusedIds.add(id);
  }

  /** After a complete idle scheduling pass a sampled tile has a known size.
   * An unattempted nonresident target was skipped by inOrder for lack of room.
   * Attempted tiles require an explicit full-pool refusal. */
  settle(targets: readonly UnboundedTileMeta[], attempted: ReadonlySet<number>, unread: ReadonlySet<number>, failed: ReadonlySet<number>): void {
    const { layer, hlod } = this.options;
    if (!this.samples.size && !this.changed) return;
    const before = this.extra.length;
    for (const { tileId: id } of targets) {
      const boxes = this.samples.get(id);
      if (!boxes || layer.hasTile(id) || unread.has(id) || failed.has(id)) continue;
      if (attempted.has(id) && !this.refusedIds.has(id)) continue;
      if (this.extra.length + boxes.length > MAX_EXTRA) continue;
      this.extra.push(...boxes);
      this.samples.delete(id);
    }
    this.refusedIds.clear();
    if (this.extra.length === before && !this.changed) return;
    this.changed = false;
    const base = hlod?.boxes ?? this.tiles.filter(t => !t.suppressHlod);
    try {
      layer.setHlodBoxes?.([...base.filter(box => !this.retired.has(box.tileId)), ...this.extra], hlod?.origin ?? [0, 0, 0], hlod?.modelBounds);
    } catch (error) {
      // A rejected proxy list must not interrupt demand or retry on every pump.
      this.extra.length = before;
      this.options.onWarning(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    hlod?.redraw();
  }
}

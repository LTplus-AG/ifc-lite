/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { UNBOUNDED_INSTANCE_STRIDE, type UnboundedHlodBoxRecord, type UnboundedTileLayer } from '@ifc-lite/renderer/unbounded';
import type { UnboundedPrototypePayload, UnboundedTileMeta, UnboundedTilePayload } from './tile-codec.js';
import { protoHashKey } from './unbounded-mesher-pack.js';

/** Synchronous layers have no GPU readiness callback. Require an indexed page or a verifiable prototype. */
export function hasTileGeometry(payload: UnboundedTilePayload): boolean {
  const indexed = (page: UnboundedTilePayload['opaquePages'][number]) => page.vertices.byteLength > 0 && page.indices.length >= 3;
  return (payload.productIds.length > 0 && (payload.opaquePages.some(indexed) || payload.transparentPages.some(indexed)))
    || payload.instancedGroups.some(({ instances, hashLo, hashHi }) => {
      if (!instances.byteLength || instances.byteLength % UNBOUNDED_INSTANCE_STRIDE || hashLo === undefined || hashHi === undefined) return false;
      const shape = payload.prototypes.find(p => p.hashLo === hashLo && p.hashHi === hashHi);
      return !!shape && shape.vertices.byteLength > 0 && shape.indices.length >= 3;
    });
}

export interface DemandLayer {
  signal: AbortSignal;
  onWarning: (error: Error) => void;
  layer: Pick<UnboundedTileLayer, 'hasTile' | 'evictTile' | 'uploadTile' | 'fitsBeside' | 'isFull' | 'memoryFreed'>
    & Partial<Pick<UnboundedTileLayer, 'setHlodBoxes' | 'isTileReady'>>;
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
/** SpatialTileBinner caps spatial voxels at 512 m and pads each side by 1.5 m. */
const MAX_SPATIAL_VOXEL_SPAN = 515;
/** A placed tile whose drawn mesh sits beyond this margin from its scan box is displaced. */
const DISPLACED_MARGIN = 16;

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

/** Merge up to `maxAdded` new boxes from `source` into `target`, expanding matching keys in place. */
function mergeBoxes(target: Map<string, Box>, source: ReadonlyMap<string, Box>, maxAdded: number, limit: number): void {
  let added = 0;
  for (const [key, box] of source) {
    const existing = target.get(key);
    if (existing) {
      for (const axis of [0, 1, 2] as const) {
        existing.min[axis] = Math.min(existing.min[axis], box.min[axis]);
        existing.max[axis] = Math.max(existing.max[axis], box.max[axis]);
      }
      continue;
    }
    if (added >= maxAdded || target.size >= limit) continue;
    target.set(key, box);
    added++;
  }
}

/** Bound a sampled face, even when its corners occupy separate cells. As for
 * mapped shapes, keep only corners for long spans. Never join products. */
function coverFace(boxes: Map<string, Box>, limit: number, tileId: number,
  corners: { id: number; rgba8: number; point: Point }[]): void {
  const first = corners[0];
  if (first && corners.length === 3 && corners.every(c => c.id === first.id && c.point.every(Number.isFinite))) {
    const min: Point = [...first.point], max: Point = [...first.point];
    for (const { point } of corners) {
      for (const axis of [0, 1, 2] as const) {
        min[axis] = Math.min(min[axis], point[axis]);
        max[axis] = Math.max(max[axis], point[axis]);
      }
    }
    if (!isLong(min, max)) {
      cover(boxes, limit, tileId, first.id, first.rgba8, min, max);
      return;
    }
  }
  for (const { id, rgba8, point } of corners) cover(boxes, limit, tileId, id, rgba8, point, point);
}

/** Stride complete triangles across the whole tile first so early products
 * do not use up the limit and fan centers do not alias out perimeter vertices. */
function flatBoxes(tile: UnboundedTilePayload, boxes: Map<string, Box>, limit: number): void {
  const valid = [...tile.opaquePages, ...tile.transparentPages]
    .filter(({ vertices, indices, vertexCount }) => indices.length >= 3 && vertices.byteLength === vertexCount * 20)
    .map(page => ({
      ...page,
      triangles: Math.floor(page.indices.length / 3),
      data: new DataView(page.vertices.buffer, page.vertices.byteOffset, page.vertices.byteLength),
    }));
  const total = valid.reduce((n, p) => n + p.triangles, 0);
  const room = limit - boxes.size;
  if (!total || room <= 0) return;
  const maxTriangles = Math.floor(MAX_SAMPLES / 3);
  const minStep = Math.max(1, Math.ceil(total / maxTriangles));
  // The corners of one triangle can lie in three cells, so leave room for three boxes each.
  const coarse = Math.max(minStep, Math.ceil(3 * total / room));
  let sampled = 0;
  for (let first = 0; first < coarse && sampled < maxTriangles; first += minStep) {
    let next = first;
    for (const { data, indices, vertexCount, triangles } of valid) {
      if (sampled >= maxTriangles) break;
      for (; next < triangles && sampled < maxTriangles; next += coarse, sampled++) {
        const base = next * 3;
        const corners = [];
        for (let corner = 0; corner < 3; corner++) {
          const index = indices[base + corner]!;
          if (index >= vertexCount) continue;
          const offset = index * 20, slot = data.getUint32(offset + 16, true);
          const id = tile.productIds[slot], rgba8 = tile.productColors[slot];
          if (!id || rgba8 === undefined) continue;
          const point: Point = [
            tile.originYup[0] + data.getFloat32(offset, true),
            tile.originYup[1] + data.getFloat32(offset + 4, true),
            tile.originYup[2] + data.getFloat32(offset + 8, true),
          ];
          corners.push({ id, rgba8, point });
        }
        coverFace(boxes, limit, tile.tileId, corners);
      }
      next -= triangles;
    }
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
 * that the limit does not leave out everything after the first products, and
 * reserve up to half of the instanced slots for long shapes such as towers. */
function instancedBoxes(tile: UnboundedTilePayload, groups: readonly Group[], total: number, boxes: Map<string, Box>, limit: number): void {
  const room = limit - boxes.size;
  if (room <= 0) return;
  const step = Math.max(1, Math.ceil(total / room));
  const shortBoxes = new Map<string, Box>();
  const long: Array<{ rows: DataView; at: number; shape: UnboundedPrototypePayload }> = [];
  let samples = 0;
  const addTo = (dest: Map<string, Box>, rows: DataView, at: number, lo: ArrayLike<number>, hi: ArrayLike<number>): boolean => {
    const [min, max] = placed(rows, at, tile.originYup, lo, hi);
    if (isLong(min, max)) return false;
    const id = rows.getUint32(at + 52, true);
    if (id) cover(dest, room, tile.tileId, id, rows.getUint32(at + 48, true), min, max);
    return true;
  };
  for (let first = 0; first < step && samples < MAX_SAMPLES; first++) {
    let next = first;
    for (const { rows, count, shape } of groups) {
      if (samples >= MAX_SAMPLES) break;
      const lo = shape.localBounds.subarray(0, 3), hi = shape.localBounds.subarray(3, 6);
      for (; next < count && samples < MAX_SAMPLES; next += step, samples++) {
        const at = next * UNBOUNDED_INSTANCE_STRIDE;
        if (!addTo(shortBoxes, rows, at, lo, hi)) long.push({ rows, at, shape });
      }
      next -= count;
    }
  }
  if (!long.length) {
    mergeBoxes(boxes, shortBoxes, room, limit);
    return;
  }
  // One triangle of each long shape in turn, so that the first does not use up the reserved share.
  const longBoxes = new Map<string, Box>();
  samples = 0;
  for (let turn = 0; turn < TRIANGLES_PER_SHAPE && samples < MAX_SAMPLES; turn++) {
    for (const { rows, at, shape: { vertices, indices } } of long) {
      if (samples++ >= MAX_SAMPLES) break;
      const triangles = Math.floor(indices.length / 3);
      if (turn >= triangles) continue;
      const start = Math.floor(turn * Math.max(1, triangles / TRIANGLES_PER_SHAPE)) * 3;
      const data = new DataView(vertices.buffer, vertices.byteOffset, vertices.byteLength);
      const corners = [...indices.subarray(start, start + 3)].map(index => index * PROTOTYPE_VERTEX_BYTES);
      if (corners.some(offset => offset + PROTOTYPE_VERTEX_BYTES > data.byteLength)) continue;
      const points = corners.map((offset): Point => [data.getFloat32(offset, true), data.getFloat32(offset + 4, true), data.getFloat32(offset + 8, true)]);
      const side = (pick: (...values: number[]) => number) => [0, 1, 2].map(axis => pick(...points.map(point => point[axis]!)));
      // The box of a long triangle would cover too much, so mark its corners only.
      if (!addTo(longBoxes, rows, at, side(Math.min), side(Math.max))) {
        for (const point of points) addTo(longBoxes, rows, at, point, point);
      }
    }
  }
  const longShare = Math.min(longBoxes.size, Math.max(Math.floor(room / 2), room - shortBoxes.size));
  mergeBoxes(boxes, longBoxes, longShare, limit);
  mergeBoxes(boxes, shortBoxes, limit - boxes.size, limit);
  if (boxes.size < limit) mergeBoxes(boxes, longBoxes, limit - boxes.size, limit);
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
  private readonly committed = new Set<number>();
  private readonly unplacedRoots: Set<number>;
  private readonly extra: Box[] = [];
  private readonly empty = new Set<number>();
  private readonly retired = new Set<number>();
  private changed = false;

  constructor(private readonly tiles: readonly UnboundedTileMeta[], private readonly options: DemandLayer) {
    this.unplacedRoots = new Set(tiles.filter(tile => tile.unplaced).map(tile => tile.tileId));
    options.signal.addEventListener('abort', () => {
      this.samples.clear();
      this.refusedIds.clear();
      this.committed.clear();
      this.extra.length = 0;
      this.empty.clear();
      this.retired.clear();
    }, { once: true });
  }

  /** File-order tiles (unplaced, wider than a padded 512 m voxel, or drawn far
   * outside their scan box) need sampled stand-ins; ordinary spatial siblings do not. */
  private needsProxy(tile: UnboundedTileMeta, payload: UnboundedTilePayload, rootId: number): boolean {
    if (tile.unplaced || this.unplacedRoots.has(rootId)) return true;
    for (const axis of [0, 1, 2] as const) {
      if (tile.max[axis] - tile.min[axis] > MAX_SPATIAL_VOXEL_SPAN) return true;
      if (payload.boundsMax[axis] - payload.boundsMin[axis] > MAX_SPATIAL_VOXEL_SPAN) return true;
      if (payload.boundsMin[axis] < tile.min[axis] - DISPLACED_MARGIN || payload.boundsMax[axis] > tile.max[axis] + DISPLACED_MARGIN) return true;
    }
    return false;
  }

  /** Choose a sample-cache victim at capacity, protecting active targets, in-flight loads, and refused tiles. */
  private evictionVictim(targets: readonly UnboundedTileMeta[], running?: ReadonlySet<number>): number {
    const active = new Set<number>(running);
    for (const target of targets) active.add(target.tileId);
    let staleRefused: number | undefined;
    let staleResident: number | undefined;
    let staleAny: number | undefined;
    let activeResident: number | undefined;
    let activeOther: number | undefined;
    let nonRefused: number | undefined;
    for (const key of this.samples.keys()) {
      const isActive = active.has(key);
      const isRefused = this.refusedIds.has(key);
      const isResident = this.options.layer.hasTile(key);
      if (!isActive && !isRefused && !isResident) return key;
      if (!isActive && !isResident) staleRefused ??= key;
      else if (!isActive && !isRefused) staleResident ??= key;
      else if (!isActive) staleAny ??= key;
      else if (!isRefused && !running?.has(key) && isResident) activeResident ??= key;
      else if (!isRefused && !running?.has(key)) activeOther ??= key;
      if (!isRefused) nonRefused ??= key;
    }
    return staleRefused ?? staleResident ?? staleAny ?? activeResident ?? activeOther ?? nonRefused ?? this.samples.keys().next().value!;
  }

  /** Record sampled stand-ins for suppressed tiles that lack a small spatial sibling box. */
  sample(
    tile: UnboundedTileMeta,
    payload: UnboundedTilePayload,
    rootId = tile.tileId,
    targets: readonly UnboundedTileMeta[] = [],
    running?: ReadonlySet<number>,
  ): void {
    if (!tile.suppressHlod || !this.options.layer.setHlodBoxes || this.extra.length >= MAX_EXTRA) return;
    if (this.committed.has(tile.tileId) || this.samples.has(tile.tileId)) return;
    if (!this.needsProxy(tile, payload, rootId)) return;
    const boxes = spatialBoxes(payload, 64);
    if (!boxes.length) return;
    // Keep at most 128 placement summaries; protect pending/target and refused tiles over stale entries.
    if (this.samples.size >= 128) {
      const victim = this.evictionVictim(targets, running);
      this.samples.delete(victim);
      this.refusedIds.delete(victim);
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
   * After eviction the scan can be below threshold while the measured mesh remains
   * in view. Give current targets first use of the remaining stand-in budget. */
  settle(
    targets: readonly UnboundedTileMeta[], attempted: ReadonlySet<number>, unread: ReadonlySet<number>,
    failed: ReadonlySet<number>, visibleMeshes: readonly UnboundedTileMeta[],
  ): void {
    const { layer, hlod } = this.options;
    if (!this.samples.size && !this.changed) return;
    const before = this.extra.length;
    const addedIds: number[] = [];
    const commit = ({ tileId: id }: UnboundedTileMeta) => {
      const boxes = this.samples.get(id);
      if (!boxes || layer.hasTile(id) || unread.has(id) || failed.has(id)) return;
      if (this.extra.length + boxes.length > MAX_EXTRA) return;
      this.extra.push(...boxes);
      addedIds.push(id);
      this.samples.delete(id);
    };
    for (const tile of targets) {
      if (!attempted.has(tile.tileId) || this.refusedIds.has(tile.tileId)) commit(tile);
    }
    // Measured meshes were previously uploaded or explicitly refused. A cancelled read alone never qualifies.
    for (const tile of visibleMeshes) commit(tile);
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
    for (const id of addedIds) this.committed.add(id);
    hlod?.redraw();
  }
}

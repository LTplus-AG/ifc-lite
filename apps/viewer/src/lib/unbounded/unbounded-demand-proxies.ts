/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { UnboundedHlodBoxRecord, UnboundedTileLayer } from '@ifc-lite/renderer/unbounded';
import type { UnboundedTileMeta, UnboundedTilePayload } from './tile-codec.js';

export interface DemandLayer {
  signal: AbortSignal;
  onWarning: (error: Error) => void;
  layer: Pick<UnboundedTileLayer, 'hasTile' | 'evictTile' | 'uploadTile' | 'fitsBeside' | 'isFull' | 'memoryFreed'>
    & Partial<Pick<UnboundedTileLayer, 'setHlodBoxes'>>;
  hlod?: { boxes: UnboundedTileMeta[]; origin: readonly [number, number, number]; redraw: () => void };
}

type Point = [number, number, number];
type Box = Omit<UnboundedHlodBoxRecord, 'min' | 'max'> & { min: Point; max: Point };

// Bound both the work per refusal and the extra leaves retained for the session.
const MAX_SAMPLES = 4096;
const MAX_EXTRA = 8192;
const CELL = 8;

/** File order gives no spatial locality, even within a product. Bound only
 * indexed points of the same product in the same eight-metre cell. */
function spatialBoxes(tile: UnboundedTilePayload, limit: number): Box[] {
  const boxes = new Map<string, Box>();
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
      if (!point.every(Number.isFinite)) continue;
      const key = id + ':' + point.map(v => Math.floor(v / CELL)).join(',');
      let box = boxes.get(key);
      if (!box) {
        if (boxes.size >= limit) continue;
        box = { tileId: tile.tileId, sampleProductId: id, rgba8, min: [...point], max: [...point] };
        boxes.set(key, box);
      }
      // Give planar geometry a nonzero thickness for the HLOD octree.
      for (const axis of [0, 1, 2] as const) {
        box.min[axis] = Math.min(box.min[axis], point[axis] - 0.01);
        box.max[axis] = Math.max(box.max[axis], point[axis] + 0.01);
      }
    }
    next -= indices.length;
  }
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
      layer.setHlodBoxes?.([...base.filter(box => !this.retired.has(box.tileId)), ...this.extra], hlod?.origin ?? [0, 0, 0]);
    } catch (error) {
      // A rejected proxy list must not interrupt demand or retry on every pump.
      this.extra.length = before;
      this.options.onWarning(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    hlod?.redraw();
  }
}

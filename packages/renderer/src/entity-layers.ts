/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-entity opacity for colour batches that cannot be cut into sub-batches
 * (#14772).
 *
 * X-Ray and colour promotion split a batch into one sub-batch per opacity,
 * built from its CPU pieces (`partial-batch-requests.ts`). A model reopened
 * from its stored copy has no CPU pieces, so its batches used to be drawn
 * whole at the lowest opacity in them, and the chosen elements faded with the
 * rest. Here such a batch is drawn once per subset instead, each time whole
 * from its own GPU buffers, and the fragment stage keeps the subset's
 * entities. That is the hide/isolate test (`entity-visibility-table.ts`) with
 * a table of the layer's own bound in place of the shared one, so no shader,
 * and no other draw, knows about layers. The subsets come from the same split
 * as the sub-batches and are drawn in the same place, so the picture is the
 * same; only a batch with mixed opacities pays for it.
 *
 * A layer borrows its batch's buffers and owns only a mesh uniform slot, which
 * it returns once the scene no longer draws the batch.
 */

import { batchEntities, batchEntryStamp } from './batch-entities.js';
import type { PartlyVisibleBatch } from './batch-visibility.js';
import { batchEntityIdAnchor } from './entity-color-table.js';
import { entityVisibilityImage } from './entity-visibility-table.js';
import { meshUniformArena, type MeshUniformSlot } from './mesh-uniform-arena.js';
import type { PartialBatchRequests } from './partial-batch-requests.js';
import type { RenderPipeline } from './pipeline.js';
import type { BatchedMesh } from './types.js';
import type { AlphaBatchLike } from './xray-alpha.js';

/** One draw of `batch` that keeps the entities of `part`. */
export interface EntityLayer {
  readonly batch: BatchedMesh;
  /** The entities it draws: they decide its opacity, ghosting and routing. Stable, so X-Ray's per-object caches hit. */
  readonly part: AlphaBatchLike;
  /** Its hide/isolate table in the uploaded image (bytes), placed by {@link EntityLayers.commit}. */
  readonly table: { offset: number; readonly size: number };
  readonly slot: MeshUniformSlot;
  readonly bindGroup: GPUBindGroup;
}

interface Split {
  readonly batch: BatchedMesh;
  /** The visible part and the batch's id stamp it was decided for. */
  readonly part: PartlyVisibleBatch | null;
  readonly stamp: number;
  /** Null when one draw is enough. */
  readonly layers: readonly EntityLayer[] | null;
  /** The layers' tables, one after the other, each at a bindable offset. */
  readonly image: Uint32Array;
  /** Where `image` starts in the uploaded one (words); the layers' offsets include it. */
  base: number;
}

/** Where the tables go (`sectionExclusions`). */
export interface EntityLayerTable {
  writeLayers(image: Uint32Array): boolean;
  clearLayers(): void;
  readonly layersPending: Promise<boolean> | null;
}

const NO_IMAGE = new Uint32Array(0);
/** WebGPU's default `minStorageBufferOffsetAlignment`, in words. */
const TABLE_ALIGN = 64;

/** The hide/isolate table that keeps only `subset` of `all`, by the shorter list: fading a model but a few elements uploads those few twice, not the model. */
export function layerTable(subset: ReadonlySet<number>, all: readonly number[]): Uint32Array {
  return subset.size * 2 <= all.length
    ? entityVisibilityImage(null, subset)
    : entityVisibilityImage(new Set(all.filter((id) => !subset.has(id))), null);
}

/** `images` one after the other, each at a bindable offset (words). */
function concatTables(images: readonly Uint32Array[]): { image: Uint32Array; offsets: number[] } {
  let words = 0;
  const offsets = images.map((image) => {
    const at = words;
    words += Math.ceil(image.length / TABLE_ALIGN) * TABLE_ALIGN;
    return at;
  });
  const image = new Uint32Array(words);
  images.forEach((table, i) => image.set(table, offsets[i]!));
  return { image, offsets };
}

/** The layers of one renderer, kept while the X-Ray, colour and visibility state holds. */
export class EntityLayers {
  private device: GPUDevice | null = null;
  private epoch = -1;
  private cache = new WeakMap<BatchedMesh, Split>();
  private splits: Split[] = [];
  private image: Uint32Array | null = null;
  private table: EntityLayerTable | null = null;
  private awaited: Promise<boolean> | null = null;
  /**
   * Null when this frame has every layer it asked for. Otherwise batches were
   * drawn whole, too faint: settles true once their tables fit, false when
   * they never will.
   */
  missing: Promise<boolean> | null = null;

  /**
   * Start a frame that draws from `live`. Drops everything decided under
   * another `epoch` (the partial sub-batch epoch) or for another device, and
   * the layers of batches the scene let go of: evicted, taken apart or closed.
   */
  begin(device: GPUDevice, epoch: number, live: readonly BatchedMesh[]): void {
    this.missing = null;
    if (device === this.device && epoch === this.epoch) {
      if (this.splits.length === 0) return;
      const drawn = new Set(live);
      this.release((split) => split.batch.gpuResident === false || !drawn.has(split.batch));
      return;
    }
    this.clear();
    this.device = device;
    this.epoch = epoch;
  }

  /**
   * The layers that draw `batch` (or its visible `part`), or null when one
   * whole draw is right or the vertex lanes cannot name its entities.
   */
  split(
    batch: BatchedMesh,
    part: PartlyVisibleBatch | null,
    requests: PartialBatchRequests,
    isTransparent: boolean,
    pipeline: Pick<RenderPipeline, 'getUniformBufferSize' | 'getBindGroupLayout'>,
  ): readonly EntityLayer[] | null {
    if (!requests.maySplit(isTransparent)) return null;
    const stamp = batchEntryStamp(batch);
    const known = this.cache.get(batch);
    if (known && known.stamp === stamp && known.part === part) return known.layers;
    if (known?.layers) this.release((split) => split === known);

    // Secondary lane ids are drawn too, so they need a layer as well (#10653).
    const ids = part?.visibleIds ?? (batch.laneIds ? new Set(batchEntities(batch)) : null);
    const subsets = batchEntityIdAnchor(batch) === null ? null : requests.subsets(batch, isTransparent, ids);
    const all = subsets && [...new Set(batchEntities(batch))]; // hidden ones too: a layer's table replaces the shared one
    const tables = subsets?.map((subset) => layerTable(subset, all!));
    const packed = tables && concatTables(tables);
    const layers = subsets?.map((subset, i) =>
      this.layer(batch, subset, { offset: packed!.offsets[i]! * 4, size: tables![i]!.byteLength }, pipeline)) ?? null;
    const split: Split = { batch, part, stamp, layers, image: packed?.image ?? NO_IMAGE, base: 0 };
    this.cache.set(batch, split);
    if (layers) { this.splits.push(split); this.image = null; }
    return layers;
  }

  /**
   * Upload every layer's table for this frame. False when it cannot yet: the
   * caller then draws those batches whole, at their lowest opacity, `onReady`
   * asks for the frame that has the table, and {@link missing} says so.
   */
  commit(table: EntityLayerTable, onReady: () => void): boolean {
    if (!this.image) {
      const image = new Uint32Array(this.splits.reduce((n, split) => n + split.image.length, 0));
      let at = 0;
      for (const split of this.splits) {
        image.set(split.image, at);
        for (const layer of split.layers!) layer.table.offset += (at - split.base) * 4;
        split.base = at;
        at += split.image.length;
      }
      this.image = image;
    }
    this.table = table;
    if (table.writeLayers(this.image)) return true;
    const pending = table.layersPending;
    this.missing = pending ?? Promise.resolve(false);
    if (pending && pending !== this.awaited) {
      this.awaited = pending;
      void pending.then((ready) => { if (ready) onReady(); });
    }
    return false;
  }

  /** Return every uniform slot. The batches' own buffers are never freed here. */
  clear(): void {
    this.release(() => true);
    this.cache = new WeakMap();
    this.image = null;
    this.awaited = null;
  }

  private release(gone: (split: Split) => boolean): void {
    if (!this.splits.some(gone)) return;
    this.splits = this.splits.filter((split) => {
      if (!gone(split)) return true;
      for (const layer of split.layers!) layer.slot.release();
      this.cache.delete(split.batch);
      return false;
    });
    this.image = null;
    if (this.splits.length === 0) this.table?.clearLayers();
  }

  private layer(batch: BatchedMesh, subset: ReadonlySet<number>, table: EntityLayer['table'], pipeline: Pick<RenderPipeline, 'getUniformBufferSize' | 'getBindGroupLayout'>): EntityLayer {
    const slot = meshUniformArena(this.device!, pipeline.getUniformBufferSize()).allocate();
    const bindGroup = this.device!.createBindGroup({
      layout: pipeline.getBindGroupLayout(),
      entries: [{ binding: 0, resource: { buffer: slot.buffer, offset: slot.offset, size: slot.size } }],
    });
    return { batch, part: { expressIds: [...subset], color: batch.color }, table, slot, bindGroup };
  }
}

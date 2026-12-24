/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { decodeTilePayload, type UnboundedTileMeta } from './tile-codec.js';
import type { EncodedTile, RecyclingMesherPool } from './unbounded-mesher-pool.js';
import type { TileTask } from './unbounded-sparse-tile.js';
import { center, hasProductGeometry } from './unbounded-tile-mesh.js';

type Point = readonly [number, number, number];
export interface ProductBounds { min: Point; max: Point }
/** `box` is null when none of the elements read has geometry. */
export interface MeasuredBounds { box: ProductBounds | null; unread: number }
interface ProbeJob {
  signal: AbortSignal;
  run(): Promise<void>;
  cancel(): void;
}

/** Meshes elements only to learn where they are, and never uploads or caches these meshes. One job runs at a time, in
 * a place that it takes from the tiles, and one more can wait. */
export class BoundsProbe {
  private queued?: ProbeJob;
  private busy = false;

  /** `pump` is called when a job waits, and when its place is free again. */
  constructor(private readonly meshers: Pick<RecyclingMesherPool, 'mesh'>, private readonly session: AbortSignal, private readonly pump: () => void) {}

  /** How many places are taken. */
  get running(): number { return Number(this.busy); }

  startNext(): void {
    const job = this.queued;
    if (!job || this.busy) return;
    this.queued = undefined;
    job.signal.removeEventListener('abort', job.cancel);
    this.busy = true;
    void job.run().finally(() => {
      this.busy = false;
      this.pump();
    });
  }

  ofProduct(tile: UnboundedTileMeta, id: number, signal: AbortSignal): Promise<ProductBounds> {
    const task = { tileId: tile.tileId, originYup: center(tile.min, tile.max), productIds: Uint32Array.of(id) };
    return this.queue(task, signal, result => {
      const payload = decodeTilePayload(result.buffer);
      if (!payload || payload.tileId !== tile.tileId || !hasProductGeometry(payload, id)) {
        throw new Error('Streaming product ' + id + ' has no mesh bounds');
      }
      return { min: payload.boundsMin, max: payload.boundsMax };
    });
  }

  /** The box around several products, and how many of them could not be read. Works before their
   * tiles are loaded (#14750). */
  ofProducts(productIds: Uint32Array, originYup: Point, signal: AbortSignal): Promise<MeasuredBounds> {
    const task = { tileId: 0, originYup: [...originYup] as [number, number, number], productIds };
    return this.queue(task, signal, result => {
      const payload = decodeTilePayload(result.buffer);
      if (!payload) throw new Error('Invalid IFC mesh response for product bounds');
      // With a reference to a record the file does not have, any of them can lack a part or all of its geometry.
      const unread = result.missingDependencies ? productIds.length : result.missingProducts.length + result.failedProducts.length;
      const hasGeometry = payload.flatTriangles > 0 || payload.instanceCount > 0;
      return { box: hasGeometry ? { min: payload.boundsMin, max: payload.boundsMax } : null, unread };
    });
  }

  private queue<T>(task: TileTask, signal: AbortSignal, read: (result: EncodedTile) => T): Promise<T> {
    const abort = AbortSignal.any([signal, this.session]);
    if (abort.aborted) return Promise.reject(abort.reason);
    if (this.queued) return Promise.reject(new Error('A streaming bounds probe is waiting'));
    return new Promise((resolve, reject) => {
      const job: ProbeJob = {
        signal: abort,
        cancel: () => {
          if (this.queued === job) this.queued = undefined;
          reject(abort.reason);
        },
        run: async () => {
          try {
            resolve(read(await this.meshers.mesh(task, abort)));
          } catch (error) {
            reject(error);
          }
        },
      };
      this.queued = job;
      abort.addEventListener('abort', job.cancel, { once: true });
      this.pump();
    });
  }
}

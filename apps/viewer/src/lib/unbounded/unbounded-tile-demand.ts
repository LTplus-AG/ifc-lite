/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { UNBOUNDED_INSTANCE_STRIDE, type UnboundedTileLayer } from '@ifc-lite/renderer/unbounded';
import type { OpfsStorageClient } from './opfs-storage-client.js';
import { decodeTilePayload, type UnboundedTileMeta, type UnboundedTilePayload } from './tile-codec.js';
import {
  DEFAULT_MAX_CONCURRENT_DEMAND, DEFAULT_MAX_RESIDENT_TILES, selectDemandTiles,
} from './unbounded-demand-scheduler.js';
import type { EncodedTile, RecyclingMesherPool } from './unbounded-mesher-pool.js';

type Point = readonly [number, number, number];
interface ProductBounds { min: Point; max: Point }
interface ProbeJob {
  signal: AbortSignal;
  run(): Promise<void>;
  cancel(): void;
}
type TileCache = Pick<OpfsStorageClient, 'readCachedTile' | 'writeCachedTile' | 'readTileProducts'>;
type TileLayer = Pick<UnboundedTileLayer, 'hasTile' | 'evictTile' | 'uploadTile'>;

export function center(min: Point, max: Point): [number, number, number] {
  return [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
}

export function completeTile(result: EncodedTile): boolean {
  return !result.missingDependencies && !result.missingProducts.length && !result.failedProducts.length;
}

/** The diagnostic mesh has one requested root. Flat pages use the product
 * table, but mapped occurrences carry their own little-endian u32 Express ID
 * after the transform and colour. A shared prototype cannot identify a pick. */
function hasProductGeometry(tile: UnboundedTilePayload, id: number): boolean {
  if (tile.flatTriangles && tile.productIds.includes(id)) return true;
  if (!tile.instanceCount) return false;
  let count = 0;
  for (const { instances } of tile.instancedGroups) {
    if (instances.byteLength % UNBOUNDED_INSTANCE_STRIDE !== 0) return false;
    const view = new DataView(instances.buffer, instances.byteOffset, instances.byteLength);
    for (let end = UNBOUNDED_INSTANCE_STRIDE; end <= view.byteLength; end += UNBOUNDED_INSTANCE_STRIDE) {
      if (view.getUint32(end - Uint32Array.BYTES_PER_ELEMENT, true) !== id) return false;
      count++;
    }
  }
  return count === tile.instanceCount;
}

interface DemandOptions {
  /** The uploaded geometry extends beyond an index made from one placement. */
  sharedAnchor?: boolean;
  cache: TileCache;
  meshers: Pick<RecyclingMesherPool, 'mesh'>;
  layer: TileLayer;
  signal: AbortSignal;
  onWarning: (error: Error) => void;
  onUpload: (tile: UnboundedTilePayload) => void;
}

/** Recompute the working set on view changes. At most two reads/meshes
 * are in flight. Never cycle through evicted tiles for a stationary view. */
export class TileDemand {
  private readonly resident = new Set<number>();
  private readonly running = new Set<number>();
  private readonly attempted = new Set<number>();
  private cameraTargets: UnboundedTileMeta[] = [];
  private targets: UnboundedTileMeta[] = [];
  private probeTile?: UnboundedTileMeta;
  private queuedProbe?: ProbeJob;
  private probing = false;
  private last?: { eye: Point; height: number; forward?: Point };
  private lastRefresh = -Infinity;
  private pending?: ReturnType<typeof setTimeout>;
  private latest?: { eye: Point; height: number; forward?: Point };

  constructor(private readonly tiles: UnboundedTileMeta[], private readonly options: DemandOptions) {
    options.signal.addEventListener('abort', () => clearTimeout(this.pending), { once: true });
  }

  update(eye: Point, height: number, now = performance.now(), forward?: Point): void {
    if (this.options.signal.aborted) return;
    // There is no spatial ordering to recompute for coincident anchors.
    // Restarting the same requests every frame churns the byte-limited pool.
    if (this.options.sharedAnchor && this.last) return;
    const delay = 100 - (now - this.lastRefresh);
    if (delay > 0) {
      this.latest = { eye: [...eye], height, forward };
      this.pending ??= setTimeout(() => {
        this.pending = undefined;
        if (this.latest) this.update(this.latest.eye, this.latest.height, performance.now(), this.latest.forward);
      }, delay);
      return;
    }
    clearTimeout(this.pending);
    this.pending = undefined;
    this.latest = undefined;
    const last = this.last;
    if (last && last.height === height && eye.every((v, i) => v === last.eye[i]) &&
      (forward === last.forward || forward?.every((v, i) => v === last.forward?.[i]))) return;
    this.last = { eye: [...eye], height, forward };
    this.lastRefresh = now;
    // Include residents in the ranking. Otherwise a full pool locks the
    // camera to its initial tiles, or refetches lower-ranked tiles forever.
    // At a city-wide fit, a shared placement projects to a fraction of a
    // pixel irrespective of the real geometry. Sample across the file rather
    // than starving later layers behind the first resident window.
    if (this.options.sharedAnchor) {
      const count = Math.min(DEFAULT_MAX_RESIDENT_TILES, this.tiles.length);
      if (count < this.tiles.length) {
        this.options.onWarning(new Error('Partial view. Products share one placement, so only a sample of the geometry is visible.'));
      }
      this.cameraTargets = Array.from({ length: count }, (_, i) =>
        this.tiles[Math.round(i * (this.tiles.length - 1) / Math.max(1, count - 1))]!);
    } else this.cameraTargets = selectDemandTiles({
      tiles: this.tiles, eye, forward, vpH: height, residentTiles: 0, inFlightCount: 0,
      maxConcurrent: DEFAULT_MAX_RESIDENT_TILES, hasTile: () => false, isInFlight: () => false,
    });
    this.refreshTargets();
  }

  /** Keep a requested probe tile first under the same read and residency budgets. */
  setProbeTile(tile?: UnboundedTileMeta): void {
    if (this.probeTile === tile || this.options.signal.aborted) return;
    this.probeTile = tile;
    this.refreshTargets();
  }

  /** Mesh only the requested product to recover its bounds. It shares the
   * tile worker limit and never uploads or caches this diagnostic mesh. */
  probeProductBounds(tile: UnboundedTileMeta, id: number, signal: AbortSignal): Promise<ProductBounds> {
    const { meshers, signal: session } = this.options;
    const abort = AbortSignal.any([signal, session]);
    if (abort.aborted) return Promise.reject(abort.reason);
    if (this.queuedProbe || this.probing) return Promise.reject(new Error('A streaming bounds probe is active'));
    return new Promise((resolve, reject) => {
      const job: ProbeJob = {
        signal: abort,
        cancel: () => {
          if (this.queuedProbe === job) this.queuedProbe = undefined;
          reject(abort.reason);
        },
        run: async () => {
          try {
            const result = await meshers.mesh({
              tileId: tile.tileId, originYup: center(tile.min, tile.max), productIds: Uint32Array.of(id),
            }, abort);
            const payload = decodeTilePayload(result.buffer);
            if (!payload || payload.tileId !== tile.tileId || !hasProductGeometry(payload, id)) {
              throw new Error('Streaming product ' + id + ' has no mesh bounds');
            }
            resolve({ min: payload.boundsMin, max: payload.boundsMax });
          } catch (error) {
            reject(error);
          }
        },
      };
      this.queuedProbe = job;
      abort.addEventListener('abort', job.cancel, { once: true });
      this.pump();
    });
  }

  private refreshTargets(): void {
    const probe = this.probeTile;
    this.targets = probe
      ? [probe, ...this.cameraTargets.filter(tile => tile.tileId !== probe.tileId)].slice(0, DEFAULT_MAX_RESIDENT_TILES)
      : this.cameraTargets;
    if (!this.options.sharedAnchor) this.attempted.clear();
    else if (probe) this.attempted.delete(probe.tileId);
    this.pump();
  }

  private pump(): void {
    const { layer, signal, onWarning } = this.options;
    if (signal.aborted) return;
    const probe = this.queuedProbe;
    if (probe && this.running.size < DEFAULT_MAX_CONCURRENT_DEMAND) {
      this.queuedProbe = undefined;
      probe.signal.removeEventListener('abort', probe.cancel);
      this.probing = true;
      void probe.run().finally(() => {
        this.probing = false;
        this.pump();
      });
    }
    for (const tile of this.targets) {
      if (this.running.size + Number(this.probing) >= DEFAULT_MAX_CONCURRENT_DEMAND) break;
      const id = tile.tileId;
      if (this.running.has(id) || this.attempted.has(id) || layer.hasTile(id)) continue;
      this.running.add(id);
      this.attempted.add(id);
      void this.load(tile).catch(error => {
        if (!signal.aborted) onWarning(error instanceof Error ? error : new Error(String(error)));
      }).finally(() => {
        this.running.delete(id);
        this.pump();
      });
    }
  }

  private wanted(id: number): boolean {
    return !this.options.signal.aborted && this.targets.some(t => t.tileId === id);
  }

  private async load(tile: UnboundedTileMeta): Promise<void> {
    const { cache, meshers, layer, signal, onUpload, onWarning } = this.options;
    const id = tile.tileId;
    const cached = await cache.readCachedTile(id);
    if (!this.wanted(id)) return;
    let payload = cached && decodeTilePayload(cached);
    let save: ArrayBuffer | undefined;
    if (!payload || payload.tileId !== id) {
      const productIds = await cache.readTileProducts(id);
      if (!this.wanted(id)) return;
      if (!productIds.length || productIds.length !== tile.productCount) {
        throw new Error('Invalid IFC tile product index for tile ' + id);
      }
      const result = await meshers.mesh({
        tileId: id, productIds, originYup: center(tile.min, tile.max),
      }, signal);
      if (!this.wanted(id)) return;
      payload = decodeTilePayload(result.buffer);
      if (!payload || payload.tileId !== id) throw new Error('Invalid IFC tile response for tile ' + id);
      if (completeTile(result)) save = result.buffer;
      else onWarning(new Error('Incomplete IFC tile ' + id + ' (' + result.missingDependencies +
        ' missing references, ' + result.missingProducts.length + ' missing products, ' +
        result.failedProducts.length + ' failed products)'));
    }
    if (!this.wanted(id)) return;
    for (const existing of this.resident) {
      if (!layer.hasTile(existing)) this.resident.delete(existing);
    }
    if (this.resident.size >= DEFAULT_MAX_RESIDENT_TILES) {
      const victim = [...this.resident].find(key => !this.wanted(key));
      if (victim === undefined) return;
      layer.evictTile(victim);
      this.resident.delete(victim);
    }
    if (!layer.uploadTile(payload)) throw new Error('GPU upload refused for IFC tile ' + id);
    this.resident.add(id);
    if (layer.hasTile(0)) layer.evictTile(0);
    onUpload(payload);
    // decodeTilePayload owns its page data, so the encoded bytes can move.
    if (save && !signal.aborted) await cache.writeCachedTile(id, save, true);
  }
}

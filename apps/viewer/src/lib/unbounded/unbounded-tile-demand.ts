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

/** Places in the working set for tiles without a known position. Loading one tells where it is. */
const MAX_UNPLACED_TARGETS = 24;

type Point = readonly [number, number, number];
interface ProductBounds { min: Point; max: Point }
interface ProbeJob {
  signal: AbortSignal;
  run(): Promise<void>;
  cancel(): void;
}
type TileCache = Pick<OpfsStorageClient, 'readCachedTile' | 'writeCachedTile' | 'readTileProducts'>;
type TileLayer = Pick<UnboundedTileLayer, 'hasTile' | 'evictTile' | 'uploadTile' | 'isFull'>;

export function center(min: Point, max: Point): [number, number, number] {
  return [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
}

export function completeTile(result: EncodedTile): boolean {
  return !result.missingDependencies && !result.missingProducts.length && !result.failedProducts.length;
}

const PERMANENT_TILE_BUDGET_PATTERN = /^(?:RangeError:\s*)?(?:IFC tile mesh budget exceeded|IFC product count exceeds tile budget)$/;

function isPermanentTileBudgetError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return PERMANENT_TILE_BUDGET_PATTERN.test(message);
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
  private readonly permanentFailed = new Set<number>();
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
    this.cameraTargets = this.rankCameraTargets(eye, height, forward);
    this.refreshTargets();
  }

  private rankCameraTargets(eye: Point, height: number, forward?: Point): UnboundedTileMeta[] {
    // Include residents in the ranking. Otherwise a full pool locks the
    // camera to its initial tiles, or refetches lower-ranked tiles forever.
    // Exclude permanently failed tiles so they cannot starve healthy tiles.
    const unplaced = this.tiles.filter(tile => tile.unplaced && !this.permanentFailed.has(tile.tileId)).slice(0, MAX_UNPLACED_TARGETS);
    const placed = selectDemandTiles({
      tiles: unplaced.length ? this.tiles.filter(tile => !tile.unplaced) : this.tiles, eye, forward, vpH: height, residentTiles: 0, inFlightCount: 0,
      maxConcurrent: DEFAULT_MAX_RESIDENT_TILES - unplaced.length,
      hasTile: id => this.permanentFailed.has(id),
      isInFlight: () => false,
    });
    return [...placed, ...unplaced];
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

  private buildTargets(): UnboundedTileMeta[] {
    const probe = this.probeTile && !this.permanentFailed.has(this.probeTile.tileId) ? this.probeTile : undefined;
    return probe
      ? [probe, ...this.cameraTargets.filter(tile => tile.tileId !== probe.tileId)].slice(0, DEFAULT_MAX_RESIDENT_TILES)
      : this.cameraTargets;
  }

  private markPermanentFailure(id: number): void {
    this.permanentFailed.add(id);
    if (this.last) {
      this.cameraTargets = this.rankCameraTargets(this.last.eye, this.last.height, this.last.forward);
    }
    this.targets = this.buildTargets();
  }

  private refreshTargets(): void {
    this.targets = this.buildTargets();
    this.attempted.clear();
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
      if (this.running.has(id) || this.attempted.has(id) || this.permanentFailed.has(id) || layer.hasTile(id)) continue;
      // The rest rank lower still. Meshing them would only push out better tiles.
      if (this.mustReplace() && this.victimFor(id) === undefined) break;
      this.running.add(id);
      this.attempted.add(id);
      void this.load(tile).catch(error => {
        if (signal.aborted) return;
        const err = error instanceof Error ? error : new Error(String(error));
        if (isPermanentTileBudgetError(err)) this.markPermanentFailure(id);
        onWarning(err);
      }).finally(() => {
        this.running.delete(id);
        this.pump();
      });
    }
  }

  /** Position in this view's order. Tiles it does not want come last. */
  private rank(id: number): number {
    const index = this.targets.findIndex(tile => tile.tileId === id);
    return index < 0 ? Infinity : index;
  }

  private mustReplace(): boolean {
    const { layer } = this.options;
    for (const id of this.resident) {
      if (!layer.hasTile(id)) this.resident.delete(id);
    }
    return this.resident.size >= DEFAULT_MAX_RESIDENT_TILES || (this.resident.size > 0 && layer.isFull());
  }

  /** The resident tile this view needs least, provided it needs `id` more. */
  private victimFor(id: number): number | undefined {
    let victim: number | undefined;
    let worst = this.rank(id);
    for (const key of this.resident) {
      const rank = this.rank(key);
      if (rank > worst) [victim, worst] = [key, rank];
    }
    return victim;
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
      else {
        const message = 'Incomplete IFC tile ' + id + ' (' + result.missingDependencies +
          ' missing references, ' + result.missingProducts.length + ' missing products, ' +
          result.failedProducts.length + ' failed products)';
        // Keep the HLOD proxy visible & pickable if an incomplete tile produced zero drawable geometry.
        if (!payload.flatTriangles && !payload.instanceCount) {
          this.markPermanentFailure(id);
          onWarning(new Error(message));
          return;
        }
        onWarning(new Error(message));
      }
    }
    if (tile.unplaced) {
      tile.min = [...payload.boundsMin];
      tile.max = [...payload.boundsMax];
      tile.unplaced = false;
    }
    if (!this.wanted(id)) return;
    while (this.mustReplace()) {
      const victim = this.victimFor(id);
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

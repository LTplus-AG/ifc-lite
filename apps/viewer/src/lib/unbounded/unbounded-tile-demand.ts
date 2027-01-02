/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { tilePoolBytes } from '@ifc-lite/renderer/unbounded';
import { browserStorageRefusalError } from '../storage/storage-refusals.js';
import type { OpfsStorageClient } from './opfs-storage-client.js';
import { decodeTilePayload, type UnboundedTileMeta, type UnboundedTilePayload } from './tile-codec.js';
import { DEFAULT_MAX_CONCURRENT_DEMAND, DEFAULT_MAX_RESIDENT_TILES, selectDemandTiles, type DemandLens } from './unbounded-demand-scheduler.js';
import { DemandProxies, hasTileGeometry, type DemandLayer } from './unbounded-demand-proxies.js';
import { BoundsProbe, type MeasuredBounds, type ProductBounds } from './unbounded-bounds-probe.js';
import type { FramedTiles } from './unbounded-framed-tiles.js';
import { MissingTiles, type DemandView } from './unbounded-missing-tiles.js';
import type { EncodedTile, RecyclingMesherPool } from './unbounded-mesher-pool.js';
import { center, completeTile, isPermanentTileBudgetError } from './unbounded-tile-mesh.js';
import { TilePlaces, type Bounds } from './unbounded-tile-places.js';
import { TileSizes } from './unbounded-tile-sizes.js';
import { awaitMemoryFreed, sameCamera, sameDemandView, TileStability } from './unbounded-tile-stability.js';
import type { UnshownObjects } from './unbounded-unshown-objects.js';

type Point = readonly [number, number, number];

/** A split tile, or all tiles with framed elements, have this many of the places at most, a quarter, while other tiles want them. Full parts this many would not fit into the GPU memory. */
const MAX_PARTS = DEFAULT_MAX_RESIDENT_TILES / 4;
/** After this many tiles without a position in a row that brought nothing into view, the search waits until the camera moves. */
const MAX_PLACED_IN_VAIN = 8;

interface DemandOptions extends DemandLayer {
  cache: Pick<OpfsStorageClient, 'readCachedTile' | 'writeCachedTile' | 'readTileProducts'>;
  meshers: Pick<RecyclingMesherPool, 'mesh'>;
  unshown?: UnshownObjects;
  onUpload: (tile: UnboundedTilePayload) => void;
  /** No placed tile can draw. Frame the first mesh found by discovery. */
  onFirstPlace?: (bounds: Bounds) => void;
  /** Whether parts of the picture stay out because there is no room for them. */
  onPartsMissing?: (missing: boolean) => void;
}

/** Recompute the working set on view changes. At most two reads/meshes
 * are in flight. Never cycle through evicted tiles for a stationary view. */
export class TileDemand {
  private readonly resident = new Set<number>();
  private readonly running = new Set<number>();
  private readonly attempted = new Set<number>();
  private readonly excluded = new Set<number>();
  /** Split parts and their product ids. The first part keeps the original tile id. */
  private readonly parts = new Map<number, UnboundedTileMeta[]>();
  private readonly split = new Map<number, Uint32Array>();
  private lastId?: number;
  private readonly sizes = new TileSizes();
  private readonly stability = new TileStability();
  private readonly places: TilePlaces;
  private placing?: number;
  private placedInVain = 0;
  private cameraTargets: UnboundedTileMeta[] = [];
  private targets: UnboundedTileMeta[] = [];
  private priorityIds = new Set<number>();
  private probeTile?: UnboundedTileMeta;
  private probeProduct?: number;
  private framed?: FramedTiles;
  /** Tiles that could not be read or uploaded this time, though there was room. */
  private readonly unread = new Set<number>();
  private readonly proxies: DemandProxies;
  private readonly missing: MissingTiles;
  private readonly bounds: BoundsProbe;
  private last?: DemandView;
  private lastRefresh = -Infinity;
  private pending?: ReturnType<typeof setTimeout>;
  private latest?: DemandView;

  constructor(tiles: readonly UnboundedTileMeta[], private readonly options: DemandOptions) {
    this.places = new TilePlaces(tiles);
    this.proxies = new DemandProxies(tiles, options);
    this.missing = new MissingTiles(options.onPartsMissing);
    this.bounds = new BoundsProbe(options.meshers, options.signal, () => this.pump());
    options.signal.addEventListener('abort', () => { clearTimeout(this.pending); this.stability.stop(); }, { once: true });
  }

  update(eye: Point, height: number, now = performance.now(), forward?: Point, lens?: DemandLens): void {
    if (this.options.signal.aborted) return;
    if (this.last && !sameCamera(this.last, eye, forward, lens)) this.places.cancelFit();
    if (this.syncLost()) this.pump();
    const delay = 100 - (now - this.lastRefresh);
    if (delay > 0) {
      this.latest = { eye: [...eye], height, forward, lens };
      this.pending ??= setTimeout(() => {
        this.pending = undefined;
        if (this.latest) this.update(this.latest.eye, this.latest.height, performance.now(), this.latest.forward, this.latest.lens);
      }, delay);
      return;
    }
    clearTimeout(this.pending); this.pending = this.latest = undefined;
    const last = this.last;
    if (sameDemandView(last, eye, height, forward, lens)) return;
    const next: DemandView = { eye: [...eye], height, forward, lens };
    this.stability.onViewChange(last, next, this.targets);
    this.last = next; this.lastRefresh = now;
    if (this.framed?.isOver(eye, height, now)) this.framed = undefined;
    this.placedInVain = 0;
    this.missing.viewChanged();
    this.stability.follow(() => this.cameraTargets, () => this.cameraTargets = this.rankCameraTargets(next), () => this.refreshTargets());
  }

  private rankCameraTargets(view: DemandView): UnboundedTileMeta[] {
    const { eye, height, forward, lens } = view;
    // Include residents in the ranking so a full pool can replace them, and exclude empty and permanently failed tiles.
    const ranked = selectDemandTiles({
      tiles: this.places.known, eye, forward, lens, vpH: height, residentTiles: 0, inFlightCount: 0,
      maxConcurrent: DEFAULT_MAX_RESIDENT_TILES,
      hasTile: id => this.parts.get(id)?.every(part => this.excluded.has(part.tileId)) ?? this.excluded.has(id),
      isInFlight: () => false,
      isLoaded: this.stability.stickyCheck(view, this.resident, this.parts, this.places.known),
    });
    this.stability.updateOutside(view, ranked, this.parts, this.places.leaves);
    if (!this.parts.size) return ranked;
    const parts = ranked.map(tile => this.places.rankParts(this.partsOf(tile), view));
    const order = [...parts.flatMap(some => some.slice(0, MAX_PARTS)), ...parts.flatMap(some => some.slice(MAX_PARTS))], beside = ({ tileId }: UnboundedTileMeta) => this.split.has(tileId) && this.stability.isOutside(tileId);
    return [...order.filter(part => !beside(part)), ...order.filter(beside)].slice(0, DEFAULT_MAX_RESIDENT_TILES);
  }

  /** No mesh can be displayed for this tile or part, even after another request. */
  hasFailed(id: number): boolean { return this.excluded.has(id); }

  /** The part of `tile` that has the product: the tile itself, unless it was split. */
  partWith(tile: UnboundedTileMeta, productId: number): UnboundedTileMeta {
    return this.parts.get(tile.tileId)?.find(part => this.split.get(part.tileId)?.includes(productId)) ?? tile;
  }

  private partsOf(tile: UnboundedTileMeta): UnboundedTileMeta[] { return (this.parts.get(tile.tileId) ?? [tile]).filter(part => !this.excluded.has(part.tileId)); }

  /** Keep a requested probe tile first under the same read and residency budgets, and of its parts the one with the product. */
  setProbeTile(asked?: UnboundedTileMeta, productId?: number): void {
    const tile = asked && this.places.own(asked);
    if ((this.probeTile === tile && this.probeProduct === productId) || this.options.signal.aborted) return;
    this.probeTile = tile; this.probeProduct = productId; this.refreshTargets();
  }

  /** Load the tiles with these elements before all others while the view is on them. Without any, all count as usual again. */
  setFramed(framed?: FramedTiles): void {
    if (this.framed === framed || this.options.signal.aborted) return;
    this.framed = framed;
    this.refreshTargets();
  }

  /** The tiles or parts with the framed elements, in the order of the view. */
  private framedParts(): UnboundedTileMeta[] {
    const parts = new Set<UnboundedTileMeta>();
    for (const [tile, productIds] of this.framed?.tiles ?? []) {
      const own = this.places.own(tile);
      for (const id of this.parts.has(own.tileId) ? productIds : productIds.slice(0, 1)) parts.add(this.partWith(own, id));
    }
    const order = new Map(this.cameraTargets.map((tile, i) => [tile.tileId, i])), rank = ({ tileId }: UnboundedTileMeta) => order.get(tileId) ?? order.size;
    return [...parts].filter(part => !this.excluded.has(part.tileId)).sort((a, b) => rank(a) - rank(b)).slice(0, MAX_PARTS);
  }

  /** The box of one product, which must have geometry. */
  probeProductBounds(tile: UnboundedTileMeta, id: number, signal: AbortSignal): Promise<ProductBounds> { return this.bounds.ofProduct(tile, id, signal); }

  /** The box around several products, also before their tiles are loaded (#14750). */
  meshProductBounds(productIds: Uint32Array, originYup: Point, signal: AbortSignal): Promise<MeasuredBounds> { return this.bounds.ofProducts(productIds, originYup, signal); }

  private buildTargets(): UnboundedTileMeta[] {
    const framed = this.framedParts();
    if (!this.probeTile && !framed.length) { this.priorityIds.clear(); return this.cameraTargets; }
    const parts = this.probeTile ? this.partsOf(this.probeTile) : [], own = !this.probeTile || this.probeProduct === undefined ? undefined : this.partWith(this.probeTile, this.probeProduct).tileId;
    parts.sort((a, b) => Number(b.tileId === own) - Number(a.tileId === own));
    const first = new Map([...parts.slice(0, MAX_PARTS), ...framed].map(part => [part.tileId, part])), ofProbe = new Set(parts.map(part => part.tileId));
    this.priorityIds = new Set([...ofProbe, ...framed.map(part => part.tileId)]);
    const rest = this.cameraTargets.filter(tile => !first.has(tile.tileId));
    return [...first.values(), ...rest.filter(tile => !ofProbe.has(tile.tileId)), ...rest.filter(tile => ofProbe.has(tile.tileId))].slice(0, DEFAULT_MAX_RESIDENT_TILES);
  }

  private exclude(id: number): void {
    if (this.excluded.has(id)) return;
    this.excluded.add(id);
    this.places.drop(id, this.parts.get(id)?.[0]?.tileId ?? id);
    this.rankAgain();
  }

  private rankAgain(): void {
    if (this.last) this.cameraTargets = this.rankCameraTargets(this.last);
    const previous = this.targets;
    this.targets = this.buildTargets();
    this.places.retryReturningParts(previous, this.targets, this.attempted, this.unread, this.split, this.running);
    this.stability.notifyRoomWaiters();
    const first = this.places.takeFirst();
    if (first) this.options.onFirstPlace?.(first);
  }

  /** Objects that share a tile by their position can need more mesh than a tile may have. Show them in two tiles then. */
  private splitTile(tile: UnboundedTileMeta, productIds: Uint32Array): boolean {
    const half = productIds.length >>> 1, parts = this.parts.get(tile.tileId) ?? [tile], first = parts[0]!.tileId;
    if (!half) { this.options.unshown?.cannotDraw(parts[0]!, productIds); return false; }
    this.lastId = (this.lastId ?? this.places.tiles.length) + 1;
    const other = { ...tile, tileId: this.lastId, sampleProductId: productIds[half]!, suppressHlod: true };
    parts.splice(parts.findIndex(part => part.tileId === tile.tileId) + 1, 0, other);
    this.parts.set(first, parts).set(other.tileId, parts);
    this.split.set(tile.tileId, productIds.slice(0, half)).set(other.tileId, productIds.slice(half));
    this.places.split(tile, other, first); this.missing.forget(tile.tileId);
    // A split continues the same search. Refund its slot unless a view change or upload already reset the budget.
    if (this.placing === tile.tileId && this.placedInVain) this.placedInVain--;
    this.attempted.delete(tile.tileId);
    this.rankAgain();
    return true;
  }

  private refreshTargets(): void {
    this.targets = this.buildTargets();
    this.attempted.clear(); this.unread.clear();
    this.stability.notifyRoomWaiters();
    this.pump();
  }

  private pump(): void {
    const { layer, signal } = this.options;
    if (signal.aborted) return;
    if (this.running.size < DEFAULT_MAX_CONCURRENT_DEMAND) this.bounds.startNext();
    const wantedResidents = new Set<number>();
    for (const tile of this.targets) if (layer.hasTile(tile.tileId)) wantedResidents.add(tile.tileId);
    const occupied = this.sizes.totalBytes(this.targets, id => wantedResidents.has(id) || this.running.has(id), t => this.productsIn(t));
    const worthLoading = this.sizes.inOrder(layer, this.attempted, this.running, this.cannotEvictWanted, occupied, wantedResidents);
    for (const tile of this.targets) {
      if (this.running.size + this.bounds.running >= DEFAULT_MAX_CONCURRENT_DEMAND) break;
      const id = tile.tileId;
      if (worthLoading(id, this.productsIn(tile)) && !this.running.has(id) && !this.excluded.has(id)) this.start(tile, this.load);
    }
    const absent = ({ tileId }: UnboundedTileMeta) => !this.resident.has(tileId) && !this.unread.has(tileId) && !this.excluded.has(tileId);
    this.missing.judge(this.last, this.places.known, this.running.size === Number(this.placing !== undefined),
      tile => this.partsOf(tile).some(absent), absent);
    if (signal.aborted || this.placing !== undefined || this.running.size + this.bounds.running >= DEFAULT_MAX_CONCURRENT_DEMAND) return;
    const ready = (id: number) => !this.running.has(id) && !this.attempted.has(id);
    const boxes = !this.targets.length && this.options.onFirstPlace ? (root: UnboundedTileMeta) => this.partsOf(root) : undefined;
    const next = this.placedInVain < MAX_PLACED_IN_VAIN ? this.places.next(ready, boxes) : undefined;
    if (next) {
      this.placing = next.tileId; this.placedInVain++;
      this.start(next, this.place);
    } else if (!this.running.size && !this.bounds.running) {
      this.proxies.settle(this.targets, this.attempted, this.unread, this.excluded, this.missing.visibleMeshes(this.last));
    }
  }

  private productsIn(tile: UnboundedTileMeta): number { return this.split.get(tile.tileId)?.length ?? tile.productCount; }

  private start(tile: UnboundedTileMeta, job: (tile: UnboundedTileMeta) => Promise<void>): void {
    const { signal, onWarning, unshown } = this.options, id = tile.tileId;
    this.running.add(id); this.attempted.add(id); this.unread.delete(id);
    void job.call(this, tile).catch(error => {
      if (signal.aborted) return;
      const err = error instanceof Error ? error : new Error(String(error));
      if (isPermanentTileBudgetError(err)) this.exclude(id);
      else this.unread.add(id);
      onWarning(err);
      this.places.couldNotRead(id);
    }).finally(() => {
      this.running.delete(id);
      if (this.unread.has(id) || this.excluded.has(id)) this.missing.forget(id);
      if (job === this.place) this.placing = undefined;
      this.pump();
      if (!signal.aborted) unshown?.judge(this.places.unplaced, this.split, !this.running.size);
    });
  }

  /** Discover a position or check a sub-threshold box without displacing the preview. */
  private async place(tile: UnboundedTileMeta): Promise<void> {
    const { cache, signal } = this.options, ready = await this.fetch(tile, () => !signal.aborted);
    if (!ready || signal.aborted) return;
    // Before it is stored: that can fail, and the tile is to be shown all the same.
    this.attempted.delete(tile.tileId);
    if (ready.save) await cache.writeCachedTile(tile.tileId, ready.save, true);
  }

  private setPlace(tile: UnboundedTileMeta, payload: UnboundedTilePayload): void {
    const parts = this.parts.get(tile.tileId) ?? [tile];
    this.places.set(tile, parts[0]!, payload);
    this.missing.viewChanged();
    for (const part of parts) if (part !== tile) this.attempted.delete(part.tileId);
    this.rankAgain();
  }

  private readonly cannotEvictWanted = (id: number) => this.stability.isOutside(id) && !this.priorityIds.has(id);

  /** Upload in place of less important tiles, as soon as the GPU has freed their memory. */
  private async upload(tile: UnboundedTileMeta, payload: UnboundedTilePayload): Promise<boolean> {
    const { layer, signal } = this.options, id = tile.tileId;
    let left = false, done = false, refusedByRoom = false;
    try {
      while (this.wanted(id)) {
        if (this.stability.hasHigherWaiting(id, this.targets)) {
          this.stability.leaveWaitingRoom(id);
          await this.stability.waitForRoomTurn();
          continue;
        }
        this.syncLost(); // A tile lost during the read or wait was never a spare for this upload.
        const offscreen = this.cannotEvictWanted(id);
        const spare = this.stability.spareFor(id, this.targets, this.resident, layer.hasTile(0) && (!!layer.isTileReady || hasTileGeometry(payload)), offscreen);
        done = layer.uploadTile(payload, { spare, maxTiles: DEFAULT_MAX_RESIDENT_TILES, retireOnReady: 0 });
        if (done) { this.resident.add(id); if (!this.priorityIds.has(id)) this.stability.markLoaded(id, this.last); }
        if (done && !layer.isTileReady && layer.hasTile(0) && hasTileGeometry(payload)) layer.evictTile(0);
        const { evicted, stickyLost } = this.stability.syncEvicted(spare, key => layer.hasTile(key), this.resident);
        if (evicted) left = true;
        if (done || evicted) this.sizes.memoryChanged();
        if (stickyLost) this.rankAgain();
        if (done) break;
        const beside = [...this.resident].filter(key => !spare.includes(key)), { changes } = this.sizes;
        this.stability.enterWaitingRoom(id);
        if (await awaitMemoryFreed(() => layer.memoryFreed(), signal)) continue;
        refusedByRoom = layer.isFull() || (offscreen && beside.length > 0);
        if (refusedByRoom && this.wanted(id)) { this.proxies.refused(id); this.missing.remember(tile, payload); }
        if (refusedByRoom) this.sizes.refuse(id, beside, changes);
        break;
      }
    } finally {
      this.stability.leaveWaitingRoom(id);
    }
    if (done) { this.placedInVain = 0; this.missing.remember(tile, payload); }
    if (left) this.retryBelow(id);
    if (!done && this.wanted(id) && !refusedByRoom) {
      this.unread.add(id);
      this.options.onWarning(browserStorageRefusalError('storageRefusal.tileRefused', { tile: id }));
    }
    return done;
  }

  /** Room below this rank can change. A pending or failed split read did not run out of room. */
  private retryBelow(id: number): void {
    for (const { tileId } of this.targets.slice(this.targets.findIndex(tile => tile.tileId === id) + 1)) {
      if (this.split.has(tileId) && (this.running.has(tileId) || this.unread.has(tileId))) continue;
      this.attempted.delete(tileId);
    }
  }

  private syncLost(): boolean {
    const lost = [...this.resident].filter(id => !this.options.layer.hasTile(id));
    for (const id of lost) {
      this.resident.delete(id); this.stability.markEvicted(id);
      if (!this.options.layer.isFull()) { this.unread.add(id); this.missing.forget(id); }
      this.sizes.memoryChanged();
      this.retryBelow(id);
    }
    return lost.length > 0;
  }

  private wanted(id: number): boolean { return !this.options.signal.aborted && this.targets.some(t => t.tileId === id); }

  private async load(tile: UnboundedTileMeta): Promise<void> {
    const { cache, signal, onUpload } = this.options, id = tile.tileId, ready = await this.fetch(tile, () => this.wanted(id));
    if (!ready || !this.wanted(id)) {
      if (!signal.aborted && this.split.has(id) && !this.excluded.has(id)) this.attempted.delete(id);
      return;
    }
    if (await this.upload(tile, ready.payload)) onUpload(ready.payload);
    else if (!signal.aborted && this.split.has(id) && !this.wanted(id) && !this.unread.has(id)) this.attempted.delete(id);
    if (!signal.aborted && this.split.has(id) && this.places.drawable(tile, this.parts.get(id), ready.payload)) this.rankAgain();
    // Also without room, for the next view. decodeTilePayload owns its page data, so the encoded bytes can move.
    if (ready.save && !signal.aborted) await cache.writeCachedTile(id, ready.save, true);
  }

  private async fetch(tile: UnboundedTileMeta, needed: () => boolean): Promise<{ payload: UnboundedTilePayload; save?: ArrayBuffer } | undefined> {
    const { cache, meshers, signal, onWarning } = this.options, id = tile.tileId;
    const part = this.split.get(id), cached = await cache.readCachedTile(id);
    if (!needed()) return;
    let payload = cached && decodeTilePayload(cached), save: ArrayBuffer | undefined;
    if (!payload || payload.tileId !== id) {
      const productIds = part ?? await cache.readTileProducts(id);
      if (!needed()) return;
      if (!part && (!productIds.length || productIds.length !== tile.productCount)) throw new Error('Invalid IFC tile product index for tile ' + id);
      const task = { tileId: id, productIds, originYup: center(tile.min, tile.max), discoverOrigin: this.places.isOpen(tile) || !!part };
      const result: EncodedTile | undefined = await meshers.mesh(task, signal).catch((error: unknown) => {
        if (signal.aborted || !isPermanentTileBudgetError(error) || !this.splitTile(tile, productIds)) throw error;
        return undefined;
      });
      if (!result || !needed()) return;
      payload = decodeTilePayload(result.buffer);
      if (!payload || payload.tileId !== id) throw new Error('Invalid IFC tile response for tile ' + id);
      // The store knows a tile by its id and all its products.
      if (completeTile(result)) save = part ? undefined : result.buffer;
      else {
        // Keep the HLOD proxy visible & pickable if an incomplete tile produced zero drawable geometry.
        const empty = !payload.flatTriangles && !payload.instanceCount;
        if (empty) this.exclude(id);
        this.options.unshown?.incomplete(this.parts.get(id)?.[0] ?? tile, result, empty ? productIds.length : 0);
        onWarning(browserStorageRefusalError('storageRefusal.incompleteTile', { tile: id, references: result.missingDependencies, missing: result.missingProducts.length, failed: result.failedProducts.length }));
        if (empty) return;
      }
    }
    // Discovery skips empty tiles. In a fully placed index, residency alone never retires a preview.
    if (!payload.flatTriangles && !payload.instanceCount && this.places.hasUnplacedInIndex) {
      this.proxies.completeEmpty(tile, this.parts.get(id));
      this.exclude(id);
      if (save && !signal.aborted) await cache.writeCachedTile(id, save, true);
      return;
    }
    this.sizes.set(id, this.productsIn(tile), tilePoolBytes(payload));
    this.proxies.sample(tile, payload, this.parts.get(id)?.[0]?.tileId, this.targets, this.running);
    const measured = (!part || this.placing === id) && this.places.drawable(tile, this.parts.get(id), payload);
    if (this.places.isOpen(tile)) this.setPlace(tile, payload);
    else if (measured) this.rankAgain();
    return { payload, save };
  }
}

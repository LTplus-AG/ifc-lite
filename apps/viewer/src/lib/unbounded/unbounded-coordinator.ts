/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Unbounded local IFC streaming coordinator for `?perf.unbounded=1`.
 *
 * Orchestrates Phase 0 (< 1.0 s OPFS warm reopen), Phase 1 (< 10 s Window-0
 * first paint), Phase 2 (background streaming scan + S1 external OPFS merge),
 * and Phase 3 (camera-driven demand tile scheduler + worker recycling).
 */

import { UnboundedTileLayer, type Renderer, type UnboundedTilePayload } from '@ifc-lite/renderer';
import {
  deserializeBlocksFromBuffer,
  EntityBlockIndex,
  type SerializedEntityBlocks,
} from './entity-block-index.js';
import type { UnboundedManifest } from './opfs-storage.worker.js';
import {
  decodeTilePayload,
  deserializeTilesMeta,
  encodeTilePayload,
  type UnboundedTileMeta,
} from './tile-codec.js';
import { UnboundedDataStore } from './unbounded-data-store.js';
import { driveFullBackgroundScan, runHeadTailScout } from './unbounded-scan-driver.js';
import {
  base64ToBytes,
  computeFastFileFingerprint,
  getPrecompiledWasmModule,
  OpfsStorageClient,
  RecyclingMesherPool,
} from './unbounded-worker-pool.js';

const MAX_CONCURRENT_DEMAND_TILES = 2;
const MAX_VISIBLE_DEMAND_QUEUE = 12;

export interface UnboundedStartCallbacks {
  onFirstFrame: (info: {
    warmHit: boolean;
    fileKey: string;
    boundsMinYup: [number, number, number];
    boundsMaxYup: [number, number, number];
    dataStore: UnboundedDataStore;
  }) => void;
  onProgress: (phase: string, percent: number) => void;
  onIndexComplete: (info: { totalEntities: number; totalProducts: number; tileCount: number; scanMs: number }) => void;
  onError: (err: Error) => void;
}

export class UnboundedSessionCoordinator {
  private readonly file: File;
  private readonly renderer: Renderer;
  private readonly layer: UnboundedTileLayer;
  private readonly opfs = new OpfsStorageClient();
  private readonly meshers = new RecyclingMesherPool();
  private scannerWorker: Worker | null = null;

  private wasmModule: WebAssembly.Module | null = null;
  private blocks: EntityBlockIndex = new EntityBlockIndex(64);
  private serializedBlocks: SerializedEntityBlocks | null = null;
  private preambleBytes: Uint8Array = new Uint8Array(0);
  private knownRepMapIds: Uint32Array = new Uint32Array(0);
  private lengthScale = 1.0; private planeAngleToRadians = Math.PI / 180;
  private rtcZup: [number, number, number] = [0, 0, 0]; private needsShift = false;
  private tilesMeta: UnboundedTileMeta[] = []; private readonly inFlightTiles = new Set<number>();
  private readonly builtRepMaps = new Set<number>(); private window0CachedBlob: ArrayBuffer | null = null;
  private dataStore!: UnboundedDataStore;
  private lastDemandEye: [number, number, number] = [NaN, NaN, NaN];
  private lastDemandMs = 0; private lastVpH = 900; private disposed = false; private scanDone = false;
  private warmHit = false; private cachedTileHits = 0; private meshedTilesCount = 0;
  private tStart = performance.now(); private firstPaintMs = 0; private fullScanMs = 0;
  private readonly onPageHide = (): void => { this.dispose(); };

  constructor(file: File, renderer: Renderer) {
    this.file = file;
    this.renderer = renderer;
    const gpuDevice = renderer.getGPUDevice();
    if (!gpuDevice) throw new Error('UnboundedSessionCoordinator: WebGPU device unavailable');
    this.layer = new UnboundedTileLayer(gpuDevice);
    this.renderer.setExternalTileLayer(this.layer);
    globalThis.addEventListener?.('pagehide', this.onPageHide);
  }

  async start(cb: UnboundedStartCallbacks): Promise<UnboundedDataStore> {
    this.tStart = performance.now();
    const fingerprint = await computeFastFileFingerprint(this.file);
    if (this.disposed) throw new Error('Cancelled');

    // Phase 0: Check OPFS warm pyramid (< 1.0 s reopen without reading raw IFC body).
    const warm: Record<string, unknown> = await this.opfs.call('checkWarm', {
      key: fingerprint, fileSize: this.file.size, lastModified: this.file.lastModified,
    }).catch(() => ({ hit: false }));

    if (warm.hit && warm.manifest && warm.blocksBuf && warm.tilesMetaBuf) {
      await this.hydrateFromWarm(
        fingerprint,
        warm.manifest as UnboundedManifest,
        warm.blocksBuf as ArrayBuffer,
        warm.tilesMetaBuf as ArrayBuffer,
        cb,
      );
      return this.dataStore;
    }

    // Phase 1: Head+Tail Scout + Window-0 < 10 s first paint.
    cb.onProgress('Scouting file header & Window 0...', 5);
    this.wasmModule = await getPrecompiledWasmModule();
    if (this.disposed) throw new Error('Cancelled');

    const { worker, promise } = runHeadTailScout(this.file, this.wasmModule);
    this.scannerWorker = worker;
    const scout = await promise;
    if (this.disposed) throw new Error('Cancelled');

    this.lengthScale = scout.lengthScale;
    this.planeAngleToRadians = scout.planeAngleToRadians;
    this.rtcZup = scout.rtcZup;
    this.needsShift = scout.needsShift;
    this.preambleBytes = scout.preamble;
    this.serializedBlocks = scout.blocks;
    this.blocks = EntityBlockIndex.fromSerialized(scout.blocks);
    this.knownRepMapIds = scout.repMapIds;
    this.dataStore = new UnboundedDataStore(
      this.file, this.blocks, this.opfs.asDataStoreLookup(), scout.schema, scout.lengthScale,
    );

    await this.meshers.init({
      file: this.file, wasmModule: this.wasmModule, preamble: this.preambleBytes,
      blocks: this.serializedBlocks, knownRepMapIds: this.knownRepMapIds,
      lengthScale: this.lengthScale, planeAngleToRadians: this.planeAngleToRadians,
      rtcZup: this.rtcZup, needsShift: this.needsShift,
    });

    let frameMin: [number, number, number] = scout.window0BoundsMin;
    let frameMax: [number, number, number] = scout.window0BoundsMax;
    if (scout.firstProductIds.length > 0 && !this.disposed) {
      const ox = (scout.window0BoundsMin[0] + scout.window0BoundsMax[0]) * 0.5;
      const oy = (scout.window0BoundsMin[1] + scout.window0BoundsMax[1]) * 0.5;
      const oz = (scout.window0BoundsMin[2] + scout.window0BoundsMax[2]) * 0.5;
      const firstPayload = await this.meshers.meshTile({
        tileId: 0, productIds: scout.firstProductIds, originYup: [ox, oy, oz],
        voidKeys: scout.voidKeys, voidVals: scout.voidVals,
        styleKeys: scout.styleKeys, styleVals: scout.styleVals,
        builtRepMapIds: Uint32Array.from(this.builtRepMaps),
      });
      if (firstPayload && !this.disposed) {
        this.meshedTilesCount++;
        this.uploadPayload(firstPayload);
        this.window0CachedBlob = encodeTilePayload(firstPayload);
        const b0 = firstPayload.boundsMin, b1 = firstPayload.boundsMax;
        if (Number.isFinite(b0[0]) && Number.isFinite(b1[0]) && b1[0] >= b0[0]) {
          frameMin = [b0[0], b0[1], b0[2]];
          frameMax = [b1[0], b1[1], b1[2]];
        }
        console.log(`[unbounded] tile0: prods=${scout.firstProductIds.length} flatTris=${firstPayload.flatTriangles} inst=${firstPayload.instanceCount} scale=${this.lengthScale} bMin=[${frameMin.map((v) => v.toFixed(1))}] bMax=[${frameMax.map((v) => v.toFixed(1))}]`);
        this.renderer.requestRender();
      }
    }

    this.firstPaintMs = performance.now() - this.tStart;
    this.installDebugHandle();
    cb.onFirstFrame({
      warmHit: false, fileKey: fingerprint, boundsMinYup: frameMin, boundsMaxYup: frameMax, dataStore: this.dataStore,
    });
    void this.runPhase2Background(fingerprint, scout.schema, cb);
    return this.dataStore;
  }

  private async runPhase2Background(fingerprint: string, schema: string, cb: UnboundedStartCallbacks): Promise<void> {
    const scanStart = performance.now();
    try {
      if (!this.scannerWorker || this.disposed) return;
      const completed = await driveFullBackgroundScan({
        worker: this.scannerWorker, file: this.file, wasmModule: this.wasmModule,
        opfs: this.opfs, fingerprint, schema,
        lengthScale: this.lengthScale, planeAngleToRadians: this.planeAngleToRadians,
        rtcZup: this.rtcZup, needsShift: this.needsShift, preambleBytes: this.preambleBytes,
        takeWindow0Blob: () => { const b = this.window0CachedBlob; this.window0CachedBlob = null; return b; },
        isDisposed: () => this.disposed, onProgress: cb.onProgress,
      });
      if (!completed || this.disposed) return;

      this.serializedBlocks = completed.blocks;
      this.blocks = EntityBlockIndex.fromSerialized(completed.blocks);
      this.knownRepMapIds = completed.knownRepMapIds;
      if (completed.tiles.length > 0 && this.layer.hasTile(0)) this.layer.evictTile(0);
      this.setTilesMeta(completed.tiles, completed.boundsMinYup, completed.boundsMaxYup);
      this.renderer.getCamera().fitToBounds(
        { x: completed.boundsMinYup[0], y: completed.boundsMinYup[1], z: completed.boundsMinYup[2] },
        { x: completed.boundsMaxYup[0], y: completed.boundsMaxYup[1], z: completed.boundsMaxYup[2] },
      );

      await this.meshers.updateBlocks(completed.blocks, completed.knownRepMapIds);
      if (completed.tiles.length > 0) await this.ensureTileLoaded(completed.tiles[0]!, true);
      this.scanDone = true;
      const scanMs = performance.now() - scanStart;
      this.fullScanMs = scanMs;
      this.dataStore.updateIndex(this.blocks, completed.totalEntities, scanMs);
      this.armDemandScheduler();
      this.renderer.requestRender();
      cb.onIndexComplete({
        totalEntities: completed.totalEntities, totalProducts: completed.totalProducts,
        tileCount: completed.tiles.length, scanMs,
      });
    } catch (err) {
      if (!this.disposed) cb.onError(err instanceof Error ? err : new Error(String(err)));
    } finally {
      this.scannerWorker?.terminate();
      this.scannerWorker = null;
    }
  }

  private async hydrateFromWarm(
    fileKey: string,
    manifest: UnboundedManifest,
    blocksBuf: ArrayBuffer,
    tilesMetaBuf: ArrayBuffer,
    cb: UnboundedStartCallbacks,
  ): Promise<void> {
    this.warmHit = true;
    this.lengthScale = manifest.lengthScale;
    this.planeAngleToRadians = manifest.planeAngleToRadians;
    this.rtcZup = manifest.rtcZup;
    this.needsShift = manifest.needsShift;
    this.preambleBytes = base64ToBytes(manifest.preambleBase64);
    this.knownRepMapIds = Uint32Array.from(manifest.knownRepMapIds);

    const parsedBlocks = deserializeBlocksFromBuffer(blocksBuf);
    if (!parsedBlocks) throw new Error('Corrupt OPFS blocks.bin');
    this.serializedBlocks = parsedBlocks;
    this.blocks = EntityBlockIndex.fromSerialized(parsedBlocks);
    this.setTilesMeta(deserializeTilesMeta(tilesMetaBuf), manifest.boundsMinYup, manifest.boundsMaxYup);

    this.dataStore = new UnboundedDataStore(
      this.file, this.blocks, this.opfs.asDataStoreLookup(), manifest.schema, manifest.lengthScale,
    );
    this.dataStore.updateIndex(this.blocks, manifest.totalEntities, performance.now() - this.tStart);
    this.scanDone = true;

    const initialCached = manifest.tileRing.entries.slice(0, 6).map((e) => e[0]!);
    for (const tileId of initialCached) {
      const r = await this.opfs.call('readCachedTile', { tileId });
      if (r.buffer) {
        const decoded = decodeTilePayload(r.buffer as ArrayBuffer);
        if (decoded) { this.cachedTileHits++; this.uploadPayload(decoded); }
      }
    }
    this.renderer.requestRender();
    this.firstPaintMs = performance.now() - this.tStart;
    this.fullScanMs = this.firstPaintMs;
    this.installDebugHandle();
    cb.onFirstFrame({
      warmHit: true, fileKey, boundsMinYup: manifest.boundsMinYup, boundsMaxYup: manifest.boundsMaxYup, dataStore: this.dataStore,
    });
    cb.onIndexComplete({
      totalEntities: manifest.totalEntities, totalProducts: manifest.totalProducts,
      tileCount: manifest.tileCount, scanMs: this.firstPaintMs,
    });
    this.armDemandScheduler();
  }

  private setTilesMeta(tiles: UnboundedTileMeta[], bMin: [number, number, number], bMax: [number, number, number]): void {
    this.tilesMeta = tiles;
    const hlod = tiles.map((t) => ({ tileId: t.tileId, min: t.min, max: t.max, rgba8: t.rgba8, sampleProductId: t.sampleProductId }));
    const origin: [number, number, number] = [
      (bMin[0] + bMax[0]) * 0.5, (bMin[1] + bMax[1]) * 0.5, (bMin[2] + bMax[2]) * 0.5,
    ];
    this.layer.setHlodBoxes(hlod, origin);
  }

  private armDemandScheduler(): void {
    this.layer.setOnCameraFrame((eye, _fovY, vpH) => {
      if (this.disposed || !this.scanDone || this.tilesMeta.length === 0) return;
      const now = performance.now();
      const moved = Math.hypot(eye[0] - this.lastDemandEye[0], eye[1] - this.lastDemandEye[1], eye[2] - this.lastDemandEye[2]);
      if (Number.isFinite(moved) && moved < 1.0 && now - this.lastDemandMs < 250) return;
      this.lastDemandEye = [eye[0], eye[1], eye[2]]; this.lastDemandMs = now; this.lastVpH = vpH;
      this.pumpDemandTiles(eye, vpH);
    });
  }

  private pumpDemandTiles(eye: readonly [number, number, number], vpH: number): void {
    if (this.inFlightTiles.size >= MAX_CONCURRENT_DEMAND_TILES || this.layer.getStats().residentTiles >= 96) return;
    const candidates: Array<{ tile: UnboundedTileMeta; sse: number }> = [];
    for (let i = 0; i < this.tilesMeta.length; i++) {
      const t = this.tilesMeta[i]!;
      if (this.layer.hasTile(t.tileId) || this.inFlightTiles.has(t.tileId)) continue;
      const cx = (t.min[0] + t.max[0]) * 0.5, cy = (t.min[1] + t.max[1]) * 0.5, cz = (t.min[2] + t.max[2]) * 0.5;
      const radius = Math.max(2, Math.hypot(t.max[0] - cx, t.max[1] - cy, t.max[2] - cz));
      const dist = Math.max(1, Math.hypot(cx - eye[0], cy - eye[1], cz - eye[2]));
      const sse = (radius / dist) * vpH;
      if (sse >= 18) candidates.push({ tile: t, sse });
    }
    candidates.sort((a, b) => b.sse - a.sse);
    const take = Math.min(MAX_CONCURRENT_DEMAND_TILES - this.inFlightTiles.size, MAX_VISIBLE_DEMAND_QUEUE, candidates.length);
    for (let i = 0; i < take; i++) void this.ensureTileLoaded(candidates[i]!.tile, false);
  }

  private async ensureTileLoaded(tile: UnboundedTileMeta, flushManifest: boolean): Promise<boolean> {
    if (this.disposed || this.layer.hasTile(tile.tileId)) return true;
    if (this.inFlightTiles.has(tile.tileId)) return false;
    this.inFlightTiles.add(tile.tileId);
    try {
      const cached = await this.opfs.call('readCachedTile', { tileId: tile.tileId });
      if (cached.buffer && !this.disposed) {
        const decoded = decodeTilePayload(cached.buffer as ArrayBuffer);
        if (decoded) { this.cachedTileHits++; this.uploadPayload(decoded); this.renderer.requestRender(); return true; }
      }
      if (!this.wasmModule) this.wasmModule = await getPrecompiledWasmModule();
      if (!this.meshers.isSpawned && this.serializedBlocks) {
        await this.meshers.init({
          file: this.file, wasmModule: this.wasmModule, preamble: this.preambleBytes,
          blocks: this.serializedBlocks, knownRepMapIds: this.knownRepMapIds,
          lengthScale: this.lengthScale, planeAngleToRadians: this.planeAngleToRadians,
          rtcZup: this.rtcZup, needsShift: this.needsShift,
        });
      }
      const prodsRes = await this.opfs.call('readTileProducts', { tileId: tile.tileId });
      const productIds = (prodsRes.productIds as Uint32Array) ?? new Uint32Array(0);
      if (productIds.length === 0 || this.disposed) return false;
      const sortedIds = productIds.slice().sort((a, b) => a - b);
      const side = await this.opfs.call('lookupTileSideData', { sortedIds }, [sortedIds.buffer]);
      const ox = (tile.min[0] + tile.max[0]) * 0.5, oy = (tile.min[1] + tile.max[1]) * 0.5, oz = (tile.min[2] + tile.max[2]) * 0.5;
      const payload = await this.meshers.meshTile({
        tileId: tile.tileId, productIds, originYup: [ox, oy, oz],
        voidKeys: side.voidKeys as Uint32Array, voidVals: side.voidVals as Uint32Array,
        styleKeys: side.styleKeys as Uint32Array, styleVals: side.styleVals as Uint32Array,
        builtRepMapIds: Uint32Array.from(this.builtRepMaps),
      });
      if (!payload || this.disposed) return false;
      this.meshedTilesCount++;
      this.uploadPayload(payload);
      this.renderer.requestRender();
      const encoded = encodeTilePayload(payload);
      void this.opfs.call('writeCachedTile', { tileId: tile.tileId, buffer: encoded, flushManifest }, [encoded]).catch(() => { /* swallow-ok: cache write best-effort */ });
      return true;
    } catch (err) {
      if (this.disposed) return false;
      throw err;
    } finally {
      this.inFlightTiles.delete(tile.tileId);
      if (!this.disposed && this.scanDone && Number.isFinite(this.lastDemandEye[0])) this.pumpDemandTiles(this.lastDemandEye, this.lastVpH);
    }
  }

  private uploadPayload(payload: UnboundedTilePayload): void {
    for (const pr of payload.prototypes) this.builtRepMaps.add(pr.repMapId);
    this.layer.uploadTile(payload);
  }

  async focusEntityForPick(expressId: number): Promise<{ tileId: number; screenX: number; screenY: number } | null> {
    await this.dataStore.whenIndexReady();
    if (this.tilesMeta.length === 0) return null;
    const uid = expressId >>> 0;
    let targetTile = this.tilesMeta[0]!, bestDiff = Math.abs(targetTile.sampleProductId - uid);
    for (const t of this.tilesMeta) {
      const d = Math.abs(t.sampleProductId - uid);
      if (d < bestDiff) { targetTile = t; bestDiff = d; }
    }
    await this.ensureTileLoaded(targetTile, true);
    const liveBounds = this.layer.getTileBounds(targetTile.tileId);
    const bMin = liveBounds?.min ?? targetTile.min, bMax = liveBounds?.max ?? targetTile.max;
    this.renderer.getCamera().fitToBounds({ x: bMin[0], y: bMin[1], z: bMin[2] }, { x: bMax[0], y: bMax[1], z: bMax[2] });
    this.renderer.requestRender();
    await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    const rect = document.querySelector('canvas')?.getBoundingClientRect();
    return { tileId: targetTile.tileId, screenX: rect ? rect.width * 0.5 : 800, screenY: rect ? rect.height * 0.5 : 450 };
  }

  private installDebugHandle(): void {
    (globalThis as Record<string, unknown>).__ifc_lite_unbounded__ = {
      isWarmHit: () => this.warmHit, isIndexReady: () => this.scanDone, whenIndexReady: () => this.dataStore.whenIndexReady(),
      flushManifest: () => this.opfs.call('flushManifest'), focusEntityForPick: (id: number) => this.focusEntityForPick(id), dispose: () => this.dispose(),
      getStats: () => ({
        warmHit: this.warmHit, scanDone: this.scanDone, firstPaintMs: Math.round(this.firstPaintMs), fullScanMs: Math.round(this.fullScanMs),
        totalEntities: this.dataStore.entityCount, tileCount: this.tilesMeta.length, meshedTiles: this.meshedTilesCount,
        cachedTileHits: this.cachedTileHits, workerRecycles: this.meshers.recycles, renderer: this.layer.getStats(),
      }),
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    globalThis.removeEventListener?.('pagehide', this.onPageHide);
    this.layer.setOnCameraFrame(null); this.renderer.setExternalTileLayer(null);
    this.scannerWorker?.terminate(); this.scannerWorker = null;
    this.meshers.dispose(); this.opfs.dispose();
    delete (globalThis as Record<string, unknown>).__ifc_lite_unbounded__;
  }
}

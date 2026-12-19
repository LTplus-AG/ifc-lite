/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Renderer } from '@ifc-lite/renderer';
import { UnboundedTileLayer } from '@ifc-lite/renderer/unbounded';
import { attachStreamingProbe } from './unbounded-probe.js';
import { EntityBlockIndex } from './entity-block-index.js';
import { browserStorageProbeEnv, checkUnboundedStorageSupport } from './opfs-quota-guard.js';
import { OpfsStorageClient } from './opfs-storage-client.js';
import { decodeTilePayload } from './tile-codec.js';
import { UnboundedDataStore } from './unbounded-data-store.js';
import { RecyclingMesherPool } from './unbounded-mesher-pool.js';
import { driveFullBackgroundScan, runHeadTailScout } from './unbounded-scan-driver.js';
import { scanTransfers, type ScanCompletePayload, type ScoutResult } from './unbounded-scan-protocol.js';
import type { TileFrame } from './unbounded-sparse-tile.js';
import { buildSpatialHierarchyFacade } from './unbounded-spatial-tree.js';
import { center, completeTile, TileDemand } from './unbounded-tile-demand.js';
import { decodeWarmIndex, revalidateWarmIndex, streamingFileKey } from './unbounded-warm-index.js';

import { hasSingleAnchor } from './unbounded-tile-binning.js';

type Bounds = Pick<ScanCompletePayload, 'boundsMinYup' | 'boundsMaxYup'>;
type Summary = Pick<ScanCompletePayload, 'totalEntities' | 'totalProducts' | 'oversizedIdCount' | 'truncatedRecordCount'>;

/** Placements are anchors, not extents. A whole tessellated city can share
 * one identity placement while the point lists span kilometres. Tile bounds
 * are already in the same shifted Y-up frame as the index. */
export function includePreviewBounds(anchors: Bounds, preview?: Bounds): Bounds {
  if (!preview) return anchors;
  const boundsMinYup: Bounds['boundsMinYup'] = [...anchors.boundsMinYup];
  const boundsMaxYup: Bounds['boundsMaxYup'] = [...anchors.boundsMaxYup];
  for (const axis of [0, 1, 2] as const) {
    const lo = preview.boundsMinYup[axis], hi = preview.boundsMaxYup[axis];
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo > hi) return anchors;
    boundsMinYup[axis] = Math.min(lo, boundsMinYup[axis]);
    boundsMaxYup[axis] = Math.max(hi, boundsMaxYup[axis]);
  }
  return { boundsMinYup, boundsMaxYup };
}

interface SessionCallbacks {
  /** Only now may the loader replace a displayed model. */
  onAdmitted: () => void;
  onReady: (info: Bounds & Pick<TileFrame, 'rtcZup' | 'needsShift'> & { warmHit: boolean; dataStore: UnboundedDataStore; hasPreview: boolean }) => void;
  onProgress: (phase: string, percent: number) => void;
  onIndexComplete: (info: Summary & Bounds & { tileCount: number; scanMs: number }) => void;
  onWarning: (error: Error) => void;
  onError: (error: Error) => void;
}

function tileFrame(scout: ScoutResult): TileFrame {
  const { lengthScale, planeAngleToRadians, rtcZup, needsShift, preamble, repMapIds } = scout;
  if (![...rtcZup, ...scout.window0BoundsMin, ...scout.window0BoundsMax].every(Number.isFinite)) {
    throw new RangeError('IFC world coordinates exceed the supported range');
  }
  return { lengthScale, planeAngleToRadians, rtcZup, needsShift, preamble, repMapIds };
}

/** One local IFC file. The loader owns the session, including while the
 * background pass is still producing the searchable spatial index. */
export class UnboundedSessionCoordinator {
  private readonly abort = new AbortController();
  private readonly signal = this.abort.signal;
  private demand = new AbortController();
  private previewBounds?: Bounds;
  private layer?: UnboundedTileLayer;
  private opfs?: OpfsStorageClient;
  private meshers?: RecyclingMesherPool;
  private dataStore?: UnboundedDataStore;
  private indexProbe?: ReturnType<typeof attachStreamingProbe>;
  private background?: Promise<void>;
  private readonly onPageHide = () => this.dispose();

  constructor(private readonly file: File, private readonly renderer: Renderer) {}

  async start(callbacks: SessionCallbacks): Promise<UnboundedDataStore> {
    const { signal, renderer, file } = this;
    signal.throwIfAborted();
    if (this.opfs) throw new Error('IFC session has already started');
    const started = performance.now();
    // Share cancellation so a blocked write can yield to the scan driver’s bounded rollback.
    const opfs = this.opfs = new OpfsStorageClient(signal);
    window.addEventListener('pagehide', this.onPageHide, { once: true });
    try {
      const support = await checkUnboundedStorageSupport(file.size,
        browserStorageProbeEnv(async () => (await opfs.probeSyncAccessHandle()).supported));
      signal.throwIfAborted();
      if (!support.supported) throw new Error(support.message ?? 'Insufficient local storage for streaming IFC');
      const fingerprint = await streamingFileKey(file);
      signal.throwIfAborted();
      if (!renderer.getGPUDevice()) throw new Error('WebGPU is unavailable for local streaming');
      callbacks.onAdmitted();
      signal.throwIfAborted();
      const warm = await opfs.checkWarm(fingerprint, file.size, file.lastModified);
      signal.throwIfAborted();
      const index = decodeWarmIndex(warm, fingerprint);
      const device = renderer.getGPUDevice();
      if (!device || renderer.getExternalTileLayer()) throw new Error('A free WebGPU tile layer is required');
      const layer = this.layer = new UnboundedTileLayer(device);
      if (index) {
        const { frame, result, schema } = index;
        const preview = await opfs.readCachedTile(0);
        signal.throwIfAborted();
        const store = this.dataStore = new UnboundedDataStore(file, new EntityBlockIndex(64), opfs, schema, frame.lengthScale);
        const hasPreview = preview ? this.uploadPreview(layer, preview) : false;
        let verified = false;
        this.attach(layer, store, opfs, true, () => verified);
        const { boundsMinYup, boundsMaxYup } = includePreviewBounds(result, this.previewBounds);
        callbacks.onReady({ warmHit: true, dataStore: store, hasPreview, boundsMinYup, boundsMaxYup,
          rtcZup: frame.rtcZup, needsShift: frame.needsShift });
        signal.throwIfAborted();
        this.installIndex(frame, result, layer, store, opfs, callbacks, started);
        this.track(revalidateWarmIndex(file, result.stripeHashes, signal, async () => {
          this.detach();
          callbacks.onWarning(new Error('The local IFC file changed. Rebuilding the streaming index.'));
          await opfs.invalidate(fingerprint);
          signal.throwIfAborted();
          const active = renderer.getGPUDevice();
          if (!active || renderer.getExternalTileLayer()) throw new Error('Cannot replace the stale IFC tile layer');
          this.demand = new AbortController();
          const replacement = this.layer = new UnboundedTileLayer(active);
          await this.coldStart(callbacks, fingerprint, opfs, replacement, performance.now());
        }, () => { verified = true; }), callbacks);
        return store;
      }
      if (warm.hit) await opfs.invalidate(fingerprint);
      signal.throwIfAborted();
      return await this.coldStart(callbacks, fingerprint, opfs, layer, started);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  private async coldStart(
    callbacks: SessionCallbacks, fingerprint: string, opfs: OpfsStorageClient, layer: UnboundedTileLayer, started: number,
  ): Promise<UnboundedDataStore> {
    const { file, signal } = this;
    callbacks.onProgress('Reading the IFC header and first products…', 1);
    const { worker, promise } = runHeadTailScout(file, null, signal);
    const scout = await promise;
    let handedOff = false;
    try {
      signal.throwIfAborted();
      const frame = tileFrame(scout);
      let blob = await this.preview(scout, frame, layer, callbacks);
      signal.throwIfAborted();
      const store = this.dataStore = new UnboundedDataStore(
        file, EntityBlockIndex.fromSerialized(scout.blocks), opfs, scout.schema, frame.lengthScale,
      );
      this.attach(layer, store, opfs, false);
      callbacks.onReady({ warmHit: false, dataStore: store, hasPreview: layer.hasTile(0),
        rtcZup: frame.rtcZup, needsShift: frame.needsShift,
        ...includePreviewBounds({ boundsMinYup: scout.window0BoundsMin, boundsMaxYup: scout.window0BoundsMax }, this.previewBounds) });
      signal.throwIfAborted();
      handedOff = true;
      const scan = driveFullBackgroundScan({
        worker, file, signal, scout, fingerprint, opfs, onProgress: callbacks.onProgress,
        takeWindow0Blob: () => { const cached = blob; blob = null; return cached; },
      });
      this.track(scan.then(result => {
        signal.throwIfAborted();
        this.installIndex(frame, result, layer, store, opfs, callbacks, started);
      }), callbacks);
      return store;
    } finally {
      if (!handedOff) worker.terminate();
    }
  }

  private attach(layer: UnboundedTileLayer, store: UnboundedDataStore, opfs: OpfsStorageClient, warm: boolean,
    verified?: () => boolean) {
    if (this.renderer.getExternalTileLayer()) throw new Error('Another streaming session is active');
    this.renderer.setExternalTileLayer(layer);
    this.indexProbe = attachStreamingProbe(this.demand.signal, warm, store, this.renderer, layer, opfs, verified);
  }

  private track(task: Promise<void>, callbacks: SessionCallbacks): void {
    this.background = task.catch(error => {
      if (this.signal.aborted) return;
      this.dispose();
      callbacks.onError(error instanceof Error ? error : new Error(String(error)));
    });
  }

  private uploadPreview(layer: UnboundedTileLayer, buffer: ArrayBuffer): boolean {
    const payload = decodeTilePayload(buffer);
    if (!payload || payload.tileId !== 0 || !(payload.flatTriangles || payload.instanceCount) || !layer.uploadTile(payload)) return false;
    this.previewBounds = { boundsMinYup: [...payload.boundsMin], boundsMaxYup: [...payload.boundsMax] };
    return true;
  }

  private async preview(scout: ScoutResult, frame: TileFrame, layer: UnboundedTileLayer, cb: SessionCallbacks) {
    if (!scout.firstProductIds.length) return null;
    const { blocks, voidKeys, voidVals, styleKeys, styleVals, matKeys, matVals, typeKeys, typeVals } = scout;
    const meshers = new RecyclingMesherPool({ file: this.file, blocks, frame, wasmModule: null,
      scout: { voidKeys, voidVals, styleKeys, styleVals, matKeys, matVals, typeKeys, typeVals } });
    try {
      const result = await meshers.mesh({
        tileId: 0, productIds: scout.firstProductIds, originYup: center(scout.window0BoundsMin, scout.window0BoundsMax),
      }, this.signal);
      this.signal.throwIfAborted();
      if (this.uploadPreview(layer, result.buffer) && completeTile(result)) return result.buffer;
    } catch (error) {
      this.signal.throwIfAborted();
      // A partial window can lack forward dependencies. Continue to the full scan.
      cb.onWarning(error instanceof Error ? error : new Error(String(error)));
    } finally {
      meshers.dispose();
    }
    return null;
  }

  private installIndex(
    frame: TileFrame, result: ScanCompletePayload, layer: UnboundedTileLayer, store: UnboundedDataStore,
    opfs: OpfsStorageClient, cb: SessionCallbacks, started: number,
  ) {
    const { tiles, blocks, knownRepMapIds, spatialTree, boundsMinYup, boundsMaxYup,
      totalEntities, totalProducts, oversizedIdCount, truncatedRecordCount } = result;
    const scanMs = performance.now() - started;
    store.setSpatialHierarchy(buildSpatialHierarchyFacade(spatialTree));
    layer.setHlodBoxes(tiles.filter(tile => !tile.suppressHlod), center(boundsMinYup, boundsMaxYup));
    const meshers = this.meshers = new RecyclingMesherPool({
      file: this.file, blocks, frame: { ...frame, repMapIds: knownRepMapIds }, wasmModule: null,
    }, ids => opfs.lookupTileSideData(ids, scanTransfers({ ids })));
    const fit = includePreviewBounds(result, this.previewBounds);
    const sharedAnchor = hasSingleAnchor(boundsMinYup, boundsMaxYup)
      && !hasSingleAnchor(fit.boundsMinYup, fit.boundsMaxYup);
    const demand = new TileDemand(tiles, {
      sharedAnchor,
      layer, meshers, cache: opfs, signal: this.demand.signal, onWarning: cb.onWarning,
      onUpload: () => this.renderer.requestRender(),
    });
    this.indexProbe?.(tiles, demand);
    store.updateIndex(EntityBlockIndex.fromSerialized(blocks), totalEntities, scanMs);
    layer.setOnCameraFrame((eye, _fov, height) => {
      const camera = this.renderer.getCamera();
      const p = camera.getPosition(), t = camera.getTarget();
      demand.update(eye, height, performance.now(), [t.x - p.x, t.y - p.y, t.z - p.z]);
    });
    this.renderer.requestRender();
    cb.onIndexComplete({ totalEntities, totalProducts, oversizedIdCount, truncatedRecordCount,
      ...fit, tileCount: tiles.length, scanMs });
  }

  private detach(): void {
    this.previewBounds = undefined;
    this.demand.abort();
    this.indexProbe = undefined;
    this.meshers?.dispose();
    this.dataStore?.endSession();
    if (this.layer && this.renderer.getExternalTileLayer() === this.layer) this.renderer.setExternalTileLayer(null);
    else this.layer?.destroy();
    this.layer = undefined;
    this.dataStore = undefined;
    this.meshers = undefined;
  }

  dispose(): void {
    if (this.signal.aborted) return;
    this.abort.abort();
    window.removeEventListener('pagehide', this.onPageHide);
    this.detach();
    // The scan driver must be able to invalidate a partially built index.
    const opfs = this.opfs;
    if (opfs) void (this.background ?? Promise.resolve()).finally(() => opfs.dispose());
  }
}

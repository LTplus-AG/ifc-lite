/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Renderer } from '@ifc-lite/renderer';
import { UnboundedTileLayer } from '@ifc-lite/renderer/unbounded';
import { attachStreamingProbe } from './unbounded-probe.js';
import { EntityBlockIndex } from './entity-block-index.js';
import { requestPersistentStorage, storageWorkerRefusal } from './opfs-quota-guard.js';
import { loadPhase } from '../file-opening-text.js';
import { RefusalError } from '../refusal.js';
import { browserStorageRefusal, browserStorageRefusalError } from '../storage/storage-refusals.js';
import { OpfsStorageClient } from './opfs-storage-client.js';
import { unitsOfElement } from './project-unit-classes.js';
import { refreshReplayPreview } from './replay-preview.js';
import { admitStorage } from './storage-admission.js';
import { UnboundedDataStore } from './unbounded-data-store.js';
import { RecyclingMesherPool } from './unbounded-mesher-pool.js';
import { driveFullBackgroundScan, runHeadTailScout } from './unbounded-scan-driver.js';
import type { ScanCompletePayload } from './unbounded-scan-protocol.js';
import type { TileFrame } from './unbounded-sparse-tile.js';
import { addPlacementElevations } from './storey-placement-elevation.js';
import { buildSpatialHierarchyFacade, projectIdsOf } from './unbounded-spatial-tree.js';
import {
  bindTileLayerIndex, buildTileFrame, captureCameraPose, meshPreviewTile, restoreCameraPose,
  UnboundedPreAdmissionError, uploadPreviewTile,
  type AttachedSession, type BoundIndexState, type CameraPoseSnapshot, type SessionCallbacks,
} from './unbounded-layer-binding.js';
import { UnshownObjects } from './unbounded-unshown-objects.js';
import { decodeWarmIndex, revalidateWarmIndex } from './unbounded-warm-index.js';

/** One local IFC file. The loader owns the session, also while the background pass still builds the spatial index. */
export class UnboundedSessionCoordinator {
  private readonly abort = new AbortController();
  private readonly signal = this.abort.signal;
  private demand = new AbortController();
  private layer?: UnboundedTileLayer;
  private attachedDevice?: GPUDevice;
  private attachedSession?: AttachedSession<SessionCallbacks>;
  private boundIndex?: BoundIndexState<SessionCallbacks>;
  private detachedPose: CameraPoseSnapshot | null = null;
  private unsubRenderer?: () => void;
  private unsubDeviceLost?: () => void;
  private subscribingWatch = false;
  private rebinding = false;
  private pendingRenderer: { hasValue: boolean; value: Renderer | null } = { hasValue: false, value: null };
  private opfs?: OpfsStorageClient;
  private meshers?: RecyclingMesherPool;
  private dataStore?: UnboundedDataStore;
  private indexProbe?: ReturnType<typeof attachStreamingProbe>;
  private background?: Promise<void>;
  private readonly onPageHide = (event: PageTransitionEvent) => { if (!event.persisted) this.dispose(); }; // a page kept for Back goes on (#14726)

  constructor(
    private readonly file: File,
    private renderer: Renderer,
    private readonly resolveRenderer?: (signal: AbortSignal) => Promise<Renderer | null>,
    private readonly watchRenderer?: (listener: (renderer: Renderer | null) => void) => () => void,
  ) {}

  getRenderer(): Renderer { return this.renderer; }

  private async tryResolveLiveRenderer(): Promise<GPUDevice | null> {
    if (!this.resolveRenderer) return this.renderer.getGPUDevice() ?? null;
    const current = await this.resolveRenderer(this.signal);
    this.signal.throwIfAborted();
    const device = current?.getGPUDevice() ?? null;
    if (!current || !device) return null;
    this.renderer = current;
    return device;
  }

  private async ensureLiveRenderer(preAdmission = false): Promise<GPUDevice> {
    const device = await this.tryResolveLiveRenderer();
    this.signal.throwIfAborted();
    if (device) return device;
    const refusal = browserStorageRefusal('storageRefusal.noWebGpu');
    throw preAdmission ? new UnboundedPreAdmissionError(refusal) : new RefusalError(refusal);
  }

  /** Synchronously allocate a tile layer on the already-verified live renderer. */
  private createTileLayerSync(device: GPUDevice, errorMessage = 'A free WebGPU tile layer is required'): UnboundedTileLayer {
    this.signal.throwIfAborted();
    if (this.renderer.getExternalTileLayer()) throw new Error(errorMessage);
    const targetRenderer = this.renderer;
    const layer = new UnboundedTileLayer(device, {
      onTilesChanged: () => { if (this.layer === layer) targetRenderer.requestRender(); },
    });
    this.layer = layer;
    this.attachedDevice = device;
    return layer;
  }

  async start(callbacks: SessionCallbacks): Promise<UnboundedDataStore> {
    const { signal, file } = this;
    signal.throwIfAborted();
    if (this.opfs) throw new Error('IFC session has already started');
    const started = performance.now();
    // Share cancellation so a blocked write can yield to the scan driver’s bounded rollback.
    let opfs: OpfsStorageClient;
    try {
      opfs = this.opfs = new OpfsStorageClient(signal);
    } catch (error) {
      this.dispose();
      throw new UnboundedPreAdmissionError({ reason: 'The storage worker could not be created' }, storageWorkerRefusal(file.size, error));
    }
    window.addEventListener('pagehide', this.onPageHide);
    try {
      const { fingerprint, open } = await admitStorage(opfs, file, signal);
      await this.ensureLiveRenderer(true);
      signal.throwIfAborted();
      callbacks.onAdmitted();
      signal.throwIfAborted();
      requestPersistentStorage(file.size);
      const warm = await open();
      const index = decodeWarmIndex(warm, fingerprint);
      if (index) await addPlacementElevations(file, index.result, signal);
      await this.ensureLiveRenderer();
      signal.throwIfAborted();
      if (this.renderer.getExternalTileLayer()) throw new Error('A free WebGPU tile layer is required');
      if (index) {
        const { frame, result, schema } = index;
        const preview = await opfs.readCachedTile(0);
        signal.throwIfAborted();
        const device = await this.ensureLiveRenderer();
        signal.throwIfAborted();
        const layer = this.createTileLayerSync(device);
        const store = this.dataStore = new UnboundedDataStore(file, new EntityBlockIndex(64), opfs, schema, frame.lengthScale);
        const uploadedPreview = preview ? uploadPreviewTile(layer, preview) : false;
        let verified = false;
        const { boundsMinYup, boundsMaxYup } = result;
        this.attach(layer, {
          store, opfs, callbacks, warm: true, verified: () => verified,
          boundsMinYup, boundsMaxYup, previewBuffer: preview && uploadedPreview ? preview : null,
        });
        signal.throwIfAborted();
        callbacks.onReady({ warmHit: true, dataStore: store, hasPreview: this.layer?.hasTile(0) ?? false, boundsMinYup, boundsMaxYup,
          rtcZup: frame.rtcZup, needsShift: frame.needsShift });
        signal.throwIfAborted();
        this.installIndex(frame, result, store, opfs, callbacks, started);
        this.track(revalidateWarmIndex(file, result.stripeHashes, signal, async () => {
          this.detach();
          callbacks.onWarning(browserStorageRefusalError('storageRefusal.fileChanged'));
          await opfs.invalidate(fingerprint);
          signal.throwIfAborted();
          const active = await this.tryResolveLiveRenderer();
          signal.throwIfAborted();
          if (!active || this.renderer.getExternalTileLayer()) throw new Error('Cannot replace the stale IFC tile layer');
          this.demand = new AbortController();
          await this.coldStart(callbacks, fingerprint, opfs, performance.now());
        }, () => { verified = true; }), callbacks);
        return store;
      }
      if (warm.hit) await opfs.invalidate(fingerprint);
      signal.throwIfAborted();
      return await this.coldStart(callbacks, fingerprint, opfs, started);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  private async coldStart(
    callbacks: SessionCallbacks, fingerprint: string, opfs: OpfsStorageClient, started: number,
  ): Promise<UnboundedDataStore> {
    const { file, signal } = this;
    callbacks.onProgress(loadPhase('unboundedHeader'), 1);
    const { worker, promise } = runHeadTailScout(file, null, signal);
    const scout = await promise;
    let handedOff = false;
    try {
      signal.throwIfAborted();
      const frame = buildTileFrame(scout);
      const preview = scout.lengthUnitRefused || scout.lengthUnitPending ? null : await meshPreviewTile(file, scout, frame, signal, callbacks.onWarning);
      signal.throwIfAborted();
      // Acquire the live renderer right before synchronous GPU upload + attach so a viewport
      // remount during scout/preview meshing cannot orphan the tile layer, and cancellation
      // cannot interleave between allocation and attachment.
      const device = await this.ensureLiveRenderer();
      signal.throwIfAborted();
      const layer = this.createTileLayerSync(device);
      const uploadedPreview = preview ? uploadPreviewTile(layer, preview.buffer) : false;
      let blob = preview?.complete && uploadedPreview ? preview.buffer : null;
      const store = this.dataStore = new UnboundedDataStore(
        file, EntityBlockIndex.fromSerialized(scout.blocks), opfs, scout.schema, frame.lengthScale, scout.shadowedRecords,
      );
      const session: AttachedSession<SessionCallbacks> = {
        store, opfs, callbacks, warm: false,
        boundsMinYup: scout.window0BoundsMin, boundsMaxYup: scout.window0BoundsMax,
        previewBuffer: preview && uploadedPreview ? preview.buffer : null,
      };
      this.attach(layer, session);
      signal.throwIfAborted();
      callbacks.onReady({ warmHit: false, dataStore: store, hasPreview: this.layer?.hasTile(0) ?? false,
        rtcZup: frame.rtcZup, needsShift: frame.needsShift,
        boundsMinYup: scout.window0BoundsMin, boundsMaxYup: scout.window0BoundsMax });
      signal.throwIfAborted();
      handedOff = true;
      const scan = driveFullBackgroundScan({ worker, file, signal, scout, fingerprint, opfs, onProgress: callbacks.onProgress,
        takeWindow0Blob: () => {
          const cached = blob;
          blob = null;
          return cached && cached.byteLength > 0 ? cached.slice(0) : null;
        },
      });
      this.track(scan.then(async result => {
        const finalFrame: TileFrame = { ...frame, projectUnits: undefined, ...result.replayUnits };
        await addPlacementElevations(file, result, signal);
        if (result.replayUnits || scout.projectUnits) await refreshReplayPreview({ file, scout, frame: finalFrame, result, session,
          opfs, signal, liveLayer: () => this.layer, onWarning: callbacks.onWarning });
        signal.throwIfAborted();
        this.installIndex(finalFrame, result, store, opfs, callbacks, started);
      }), callbacks);
      return store;
    } finally {
      if (!handedOff) worker.terminate();
    }
  }

  private attach(layer: UnboundedTileLayer, session: AttachedSession<SessionCallbacks>) {
    if (this.signal.aborted) { layer.destroy(); throw this.signal.reason; }
    if (this.renderer.getExternalTileLayer()) throw new Error('Another streaming session is active');
    const boundRenderer = this.renderer;
    boundRenderer.setExternalTileLayer(layer);
    if (this.signal.aborted || this.layer !== layer || boundRenderer.getExternalTileLayer() !== layer) {
      if (boundRenderer.getExternalTileLayer() === layer) boundRenderer.setExternalTileLayer(null);
      else layer.destroy();
      return;
    }
    this.attachedSession = session;
    this.indexProbe = attachStreamingProbe(
      this.demand.signal, session.warm, session.store, boundRenderer, layer, session.opfs, session.verified,
    );
    this.unsubDeviceLost?.();
    this.unsubDeviceLost = undefined;
    let replayed = false;
    const unsubLoss = boundRenderer.onDeviceLost?.(() => {
      replayed = true;
      if (this.renderer === boundRenderer) this.rebindRenderer(null);
    });
    if (replayed || this.signal.aborted || this.layer !== layer) unsubLoss?.();
    else this.unsubDeviceLost = unsubLoss;
    if (!this.signal.aborted && this.watchRenderer && !this.unsubRenderer && !this.subscribingWatch) {
      this.subscribingWatch = true;
      let unsub: (() => void) | undefined;
      try {
        unsub = this.watchRenderer((next) => this.rebindRenderer(next));
      } finally {
        this.subscribingWatch = false;
      }
      if (this.signal.aborted || !this.attachedSession) unsub();
      else this.unsubRenderer = unsub;
    }
  }

  private detachRendererBindings(rearmDemand: boolean): void {
    this.unsubDeviceLost?.();
    this.unsubDeviceLost = undefined;
    this.demand.abort();
    if (rearmDemand) this.demand = new AbortController();
    this.indexProbe = undefined;
    if (this.layer) {
      if (this.renderer.getExternalTileLayer() === this.layer) this.renderer.setExternalTileLayer(null);
      else this.layer.destroy();
      this.layer = undefined;
    }
    this.attachedDevice = undefined;
  }

  private rebindRenderer(next: Renderer | null): void {
    if (this.signal.aborted || !this.attachedSession) return;
    if (this.rebinding) { this.pendingRenderer = { hasValue: true, value: next }; return; }
    this.rebinding = true;
    let current: Renderer | null = next;
    try {
      for (;;) {
        this.applyRendererUpdate(current);
        if (!this.pendingRenderer.hasValue || this.signal.aborted || !this.attachedSession) {
          this.pendingRenderer = { hasValue: false, value: null };
          break;
        }
        current = this.pendingRenderer.value;
        this.pendingRenderer = { hasValue: false, value: null };
      }
    } finally {
      this.rebinding = false;
    }
  }

  private applyRendererUpdate(next: Renderer | null): void {
    if (this.signal.aborted || !this.attachedSession) return;
    const nextDevice = next?.getGPUDevice() ?? null;
    if (!next || !nextDevice) {
      if ((!next || next === this.renderer) && (this.layer || this.attachedDevice !== undefined)) {
        this.detachedPose = captureCameraPose(this.renderer) ?? this.detachedPose;
        this.detachRendererBindings(false);
      }
      return;
    }
    if (next === this.renderer && nextDevice === this.attachedDevice) return;
    if (next.getExternalTileLayer()) return;

    const session = this.attachedSession;
    const prevRenderer = this.renderer;
    const isRemount = next !== prevRenderer;
    const prevPose = isRemount ? (captureCameraPose(prevRenderer) ?? this.detachedPose) : null;
    try {
      this.detachRendererBindings(true);
      this.renderer = next;
      const layer = this.createTileLayerSync(nextDevice);
      if (!this.boundIndex && session.previewBuffer) uploadPreviewTile(layer, session.previewBuffer);
      this.attach(layer, session);
      if (this.signal.aborted || this.layer !== layer || this.renderer.getExternalTileLayer() !== layer) return;
      if (this.boundIndex && this.meshers) this.bindActiveIndex(layer, this.boundIndex, this.meshers, session);
      this.detachedPose = null;
      if (isRemount) restoreCameraPose(next, prevPose, session.boundsMinYup, session.boundsMaxYup);
      next.requestRender();
    } catch (error) {
      if (this.signal.aborted) return;
      const err = error instanceof Error ? error : new Error(String(error));
      if (this.subscribingWatch) throw err;
      this.dispose();
      session.callbacks.onError(err);
    }
  }

  private bindActiveIndex(
    layer: UnboundedTileLayer, { tiles, boundsMinYup, boundsMaxYup, callbacks, unshown }: BoundIndexState<SessionCallbacks>,
    meshers: RecyclingMesherPool, { store, opfs }: Pick<AttachedSession<SessionCallbacks>, 'store' | 'opfs'>,
  ): void {
    bindTileLayerIndex({
      layer, renderer: this.renderer, isActiveLayer: () => this.layer === layer, store, tiles, boundsMinYup, boundsMaxYup,
      meshers, opfs, signal: this.demand.signal, onWarning: callbacks.onWarning, onFirstPlace: callbacks.onFirstPlace, onPartsMissing: callbacks.onPartsMissing, indexProbe: this.indexProbe,
      unshown, onStorageLost: error => this.track(Promise.reject(error), callbacks),
    });
  }

  private track(task: Promise<void>, callbacks: SessionCallbacks): void {
    this.background = task.catch(error => {
      if (this.signal.aborted) return;
      this.dispose();
      callbacks.onError(error instanceof Error ? error : new Error(String(error)));
    });
  }

  private installIndex(
    frame: TileFrame, result: ScanCompletePayload, store: UnboundedDataStore,
    opfs: OpfsStorageClient, cb: SessionCallbacks, started: number,
  ) {
    if (this.signal.aborted || this.dataStore !== store) throw new Error('The streaming session was detached before indexing finished');
    const { tiles, blocks, knownRepMapIds, spatialTree, boundsMinYup, boundsMaxYup, shadowedRecords,
      totalEntities, totalProducts, oversizedIdCount, truncatedRecordCount, unreadStoreys, unresolvedDuplicates } = result;
    const scanMs = performance.now() - started;
    store.setSpatialHierarchy(buildSpatialHierarchyFacade(spatialTree, id => unitsOfElement(frame, id).lengthScale));
    const meshers = this.meshers = new RecyclingMesherPool({
      file: this.file, blocks, shadowedRecords, frame: { ...frame, repMapIds: knownRepMapIds }, wasmModule: null,
    }, ids => opfs.lookupTileSideData(ids));
    opfs.onFailure = store.onStorageLost = error => this.track(Promise.reject(error), cb);
    store.updateIndex(EntityBlockIndex.fromSerialized(blocks), totalEntities, scanMs, shadowedRecords, frame.lengthScale);
    const indexState = this.boundIndex = { tiles, boundsMinYup, boundsMaxYup, callbacks: cb, unshown: new UnshownObjects(cb.onUnshown) };
    if (this.attachedSession) {
      this.attachedSession.boundsMinYup = boundsMinYup;
      this.attachedSession.boundsMaxYup = boundsMaxYup;
      this.attachedSession.previewBuffer = null;
    }
    const liveLayer = this.layer, liveDevice = this.renderer.getGPUDevice();
    if (liveLayer && liveDevice === this.attachedDevice && this.renderer.getExternalTileLayer() === liveLayer) {
      this.bindActiveIndex(liveLayer, indexState, meshers, { store, opfs });
    } else if (!this.watchRenderer || (this.attachedDevice !== undefined && liveDevice === this.attachedDevice)) {
      throw new Error('The active WebGPU tile layer was detached before indexing finished');
    }
    cb.onIndexComplete({ totalEntities, totalProducts, oversizedIdCount, truncatedRecordCount, unreadStoreys, unresolvedDuplicates,
      boundsMinYup, boundsMaxYup, tileCount: tiles.length, scanMs, projectIds: projectIdsOf(spatialTree), frame });
  }

  private detach(): void {
    this.unsubRenderer?.();
    this.unsubRenderer = this.attachedSession = this.boundIndex = undefined;
    this.detachedPose = null;
    this.pendingRenderer = { hasValue: false, value: null };
    this.detachRendererBindings(false);
    this.meshers?.dispose();
    this.dataStore?.endSession();
    this.dataStore = this.meshers = undefined;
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

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Render mode leaves navigation and overlay ownership on the viewer thread. */
import type { RenderOptions } from '@ifc-lite/renderer';
import { collectPhotorealSceneAsync, type PhotorealSceneData } from './photoreal-scene.js';
import { clearColorCss, coverRasterCanvas, createPhotorealOverlay } from './photoreal-overlay.js';
import { readViewerCamera, type ViewerCameraSnapshot } from './photoreal-camera.js';
import {
  PhotorealBlockedError, photorealBlocker, photorealContentKey, type PhotorealBlocker,
} from './photoreal-watch.js';
import type { PhotorealSessionOptions, PhotorealStats } from './photoreal-types.js';
import { PhotorealWorkerClient } from './photoreal-worker-client.js';
import { mapSunToSky } from './photoreal-sun.js';
import type { PhotorealWorkerUpdate } from './photoreal-worker-protocol.js';

export type { PhotorealSessionOptions, PhotorealStats } from './photoreal-types.js';

type Vec3 = [number, number, number];
const DEFAULT_SUN: Vec3 = [-0.4, 0.83, 0.45];

/** Geometry / visibility edits within this window re-collect the scene once. */
const REBUILD_DEBOUNCE_MS = 150;
/** Camera must hold still this long before tracing resumes. */
const SETTLE_MS = 200;
/** Samples before the denoised image is shown. OIDN turns this into a clean frame. */
const DEFAULT_MAX_SAMPLES = 64;

export class PhotorealSession {
  private worker: PhotorealWorkerClient | null = null;
  private running = false;
  private traceKey = '';
  private traceRevision = 0;
  private overlay: HTMLCanvasElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private disposed = false;
  private sun = mapSunToSky(DEFAULT_SUN);
  private lastSunKey = '';
  private skyKey = ''; // the sky actually traced (after clamping)
  private width = 1;
  private height = 1;
  private watchFrame = 0;
  private uncoverRaster: (() => void) | null = null;
  private contentKey = '';
  private invalidated = false;
  private rebuilding = false;
  private rebuildTimer: ReturnType<typeof setTimeout> | null = null;
  private rebuildAbort: AbortController | null = null;
  private readonly abort = new AbortController();
  private geometryEvents = 0; // scene geometry events seen; part of the content key
  private unsubscribeGeometry: (() => void) | null = null;
  private signature = ''; // fingerprint of the traced scene (photoreal-signature.ts)
  private presentedKey = ''; // imageKey() of the finished image on the overlay canvas
  private lastCameraKey = '';
  private lastMoveAt = 0;
  private resumedAt = 0;
  private readonly stats: PhotorealStats = {
    status: 'preparing', samples: 0, triangles: 0, groups: 0, pieces: 0,
    backend: 'worker', sharedDevice: false, completedScans: 0, sceneRevision: 0, presentedSceneRevision: 0,
    collectMs: 0, firstSampleMs: null, settleToSmoothMs: null, paused: false, sunClamped: false,
  };

  constructor(private readonly options: PhotorealSessionOptions) {}

  getStats(): PhotorealStats { return { ...this.stats }; }

  async start(): Promise<void> {
    const { renderer } = this.options;
    const host = renderer.getCanvas();
    const startedAt = performance.now();
    const sceneSource = renderer.getScene();
    this.unsubscribeGeometry = sceneSource.onGeometryChange?.(() => { this.geometryEvents++; }) ?? null;
    const overlay = createPhotorealOverlay(host);
    this.overlay = overlay;

    let scene = await this.collectInitialScene();
    if (!scene) return;
    let collectMs = performance.now() - startedAt;
    const worker = new PhotorealWorkerClient(
      overlay, this.options.maxSamples ?? DEFAULT_MAX_SAMPLES,
      (event) => this.onWorkerUpdate(event, startedAt),
      (error) => this.options.onError?.(error),
    );
    this.worker = worker;
    try {
      await worker.ready;
    } catch (error) {
      if (this.disposed) return; // stopped while the worker initialized
      throw error;
    }
    if (this.disposed) return;

    if (this.contentKey !== this.readContentKey()) {
      const recollectAt = performance.now();
      scene = await this.collectInitialScene();
      collectMs += performance.now() - recollectAt;
    }
    if (!scene) return;

    this.setScene(worker, scene, collectMs);
    this.stats.completedScans++;
    this.applySun(this.options.renderOptions());
    this.resize();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(host);
    host.ownerDocument.addEventListener('visibilitychange', () => {
      if (host.ownerDocument.hidden) {
        this.pauseTracing();
        this.hideOverlay();
      }
    }, { signal: this.abort.signal });
    const camera = readViewerCamera(renderer);
    this.lastCameraKey = camera.key;
    if (this.checkInvalidated()) return;
    this.syncTracing(camera);
    this.watchCamera();
  }

  private async collectInitialScene(): Promise<PhotorealSceneData | null> {
    while (!this.disposed) {
      const frame = this.options.renderOptions();
      const blocker = this.readBlocker(frame);
      if (blocker) throw new PhotorealBlockedError(blocker);
      const key = this.readContentKey(frame);
      const { hiddenIds, isolatedIds } = frame;
      const scene = await collectPhotorealSceneAsync(this.options.renderer.getScene(), { hiddenIds, isolatedIds }, {
        signal: this.abort.signal, readGeometryRevision: () => this.geometryEvents,
      });
      if (this.disposed) return null;
      if (key !== this.readContentKey()) continue;
      const currentBlocker = this.readBlocker(this.options.renderOptions());
      if (currentBlocker) throw new PhotorealBlockedError(currentBlocker);
      if (!scene?.pieces) throw new PhotorealBlockedError('empty');
      this.contentKey = key;
      return scene;
    }
    return null;
  }

  private setScene(worker: PhotorealWorkerClient, scene: PhotorealSceneData, collectMs: number): void {
    worker.setScene(scene);
    this.signature = scene.signature;
    this.stats.collectMs = collectMs;
    this.stats.triangles = scene.triangles;
    this.stats.groups = scene.groups.length;
    this.stats.pieces = scene.pieces;
    this.stats.sceneRevision++;
  }

  private onWorkerUpdate(event: PhotorealWorkerUpdate, startedAt: number): void {
    if (this.disposed || event.revision !== this.traceRevision || this.traceKey !== this.imageKey()) return;
    if (event.type === 'sample') {
      this.stats.samples = event.samples;
      this.stats.firstSampleMs ??= performance.now() - startedAt;
    } else {
      this.stats.status = event.status;
      if (event.status === 'finished') {
        this.presentedKey = this.traceKey;
        if (this.running && !this.stats.paused && !this.rebuilding
            && !this.overlay?.ownerDocument.hidden && !this.readBlocker(this.options.renderOptions())
            && readViewerCamera(this.options.renderer).key === this.lastCameraKey
            && this.readContentKey() === this.contentKey) {
          this.showOverlay();
          this.stats.settleToSmoothMs = performance.now() - this.resumedAt;
        }
      } else if (this.presentedKey) {
        this.presentedKey = '';
        this.hideOverlay();
      }
    }
    this.emit();
  }

  /** Pause as soon as the camera moves and let the viewer own the GPU. */
  private watchCamera(): void {
    const tick = (now: number) => {
      if (this.disposed || !this.worker || this.checkInvalidated()) return;
      const camera = readViewerCamera(this.options.renderer);
      if (camera.key !== this.lastCameraKey) {
        this.lastCameraKey = camera.key;
        this.lastMoveAt = now;
        if (!this.stats.paused) {
          this.pauseTracing();
          this.stats.paused = true;
          this.hideOverlay();
          this.emit();
        }
      } else if (this.stats.paused && !this.rebuilding && now - this.lastMoveAt >= SETTLE_MS) {
        this.stats.paused = false;
        this.emit();
      }
      this.syncTracing(camera);
      this.watchFrame = requestAnimationFrame(tick);
    };
    this.watchFrame = requestAnimationFrame(tick);
  }

  private pauseTracing(): void {
    if (!this.running) return;
    this.running = false;
    this.worker?.pause();
  }

  private syncTracing(camera: ViewerCameraSnapshot): void {
    const worker = this.worker;
    if (!worker || this.invalidated || this.stats.paused || this.rebuilding || this.overlay?.ownerDocument.hidden) return;
    const key = this.imageKey();
    if (key === this.traceKey && this.running) {
      if (this.presentedKey === key && this.overlay?.style.opacity !== '1') this.showOverlay();
      return;
    }
    if (key !== this.traceKey) {
      this.traceKey = key;
      this.traceRevision++;
      this.stats.status = 'preparing';
      this.stats.samples = 0;
      this.presentedKey = '';
      this.hideOverlay();
    } else if (this.presentedKey === key) {
      // A move can settle back at the exact same camera before the worker
      // received any different view. Its already completed canvas is valid.
      this.showOverlay();
    }
    this.running = true;
    this.resumedAt = performance.now();
    worker.run({ revision: this.traceRevision, camera, sun: this.sun, width: this.width, height: this.height });
    this.emit();
  }

  /**
   * Scene geometry events, not the renderer's pick revision: that one also
   * counts pick-only sources (snap curves follow the selection), which would
   * re-collect the whole model on every click.
   */
  private readContentKey(frame = this.options.renderOptions()): string {
    const revision = this.unsubscribeGeometry ? this.geometryEvents : this.options.renderer.getPickGeometryRevision();
    return photorealContentKey(frame, revision);
  }

  private readBlocker(frame: RenderOptions): PhotorealBlocker | null {
    return photorealBlocker(frame, this.options.renderer.getCamera().getActiveLensShift(), this.options.worldContext?.() ?? false);
  }

  /**
   * Follow the viewer: a view Render mode cannot draw is reported once (true);
   * a geometry or visibility edit schedules an in-place rebuild.
   */
  private checkInvalidated(): boolean {
    if (this.invalidated) return true;
    const frame = this.options.renderOptions();
    const blocker = this.readBlocker(frame);
    if (blocker) {
      this.invalidate(blocker);
      return true;
    }
    const key = this.readContentKey(frame);
    if (key !== this.contentKey) {
      this.contentKey = key;
      this.scheduleRebuild();
    }
    return false;
  }

  private invalidate(reason: PhotorealBlocker): void {
    this.invalidated = true;
    this.pauseTracing();
    this.hideOverlay();
    this.options.onInvalidated?.(reason);
  }

  /**
   * Re-collect the scene into the running engine. The engine, its compiled
   * kernels and the denoiser stay; only geometry, BVH and materials change,
   * so this is much faster than a restart. Edits in quick succession (a
   * streaming load, a multi-select hide) coalesce into one rebuild.
   */
  private scheduleRebuild(): void {
    // The current image stays up until the walk shows the scene really changed.
    this.rebuilding = true;
    this.rebuildAbort?.abort();
    if (this.rebuildTimer) clearTimeout(this.rebuildTimer);
    this.rebuildTimer = setTimeout(() => { this.rebuildTimer = null; void this.rebuildScene(); }, REBUILD_DEBOUNCE_MS);
    this.emit();
  }

  private async rebuildScene(): Promise<void> {
    const controller = new AbortController();
    this.rebuildAbort = controller;
    const frame = this.options.renderOptions();
    const key = this.readContentKey(frame);
    const startedAt = performance.now();
    const worker = this.worker;
    if (!worker) return;
    const stale = () => this.disposed || controller.signal.aborted || this.worker !== worker;
    try {
      // A geometry event that changed nothing visible (GPU paging, a count
      // replay, a type Render excludes) ends after the walk: no copies, no BVH.
      const data = await collectPhotorealSceneAsync(this.options.renderer.getScene(), {
        hiddenIds: frame.hiddenIds, isolatedIds: frame.isolatedIds,
      }, {
        signal: AbortSignal.any([this.abort.signal, controller.signal]),
        unchangedFrom: this.signature, readGeometryRevision: () => this.geometryEvents,
        onChanged: () => { this.pauseTracing(); this.hideOverlay(); },
      });
      if (stale()) return;
      if (this.checkInvalidated() || key !== this.contentKey) return;
      if (data) {
        if (data.pieces === 0) {
          this.invalidate('empty');
          return;
        }
        this.setScene(worker, data, performance.now() - startedAt);
      }
    } catch (error) {
      if (stale()) return; // superseded by a newer edit, or disposed
      this.invalidated = true;
      this.options.onError?.(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    this.stats.completedScans++;
    this.rebuilding = false;
    this.rebuildAbort = null;
    this.emit();
  }

  /** Everything the traced image depends on: equal keys mean the canvas still shows this view. */
  private imageKey(): string {
    return `${this.lastCameraKey}|${this.stats.sceneRevision}|${this.skyKey}|${this.width}x${this.height}`;
  }

  /** Re-read the sun from the viewer's environment; cheap when unchanged. */
  refreshEnvironment(): void {
    const frame = this.options.renderOptions();
    if (this.uncoverRaster && this.overlay) this.overlay.style.backgroundColor = clearColorCss(frame.clearColor);
    this.applySun(frame);
  }

  dispose(): void {
    this.disposed = true;
    this.abort.abort();
    this.unsubscribeGeometry?.();
    if (this.rebuildTimer) clearTimeout(this.rebuildTimer);
    if (this.watchFrame) cancelAnimationFrame(this.watchFrame);
    this.hideOverlay();
    this.resizeObserver?.disconnect();
    this.worker?.dispose();
    this.overlay?.remove();
    this.worker = null; this.overlay = null;
  }

  private emit(): void { this.options.onStats?.(this.getStats()); }

  /**
   * Swap to the finished render. The raster canvas turns transparent
   * underneath (still receiving every pointer event, see
   * `photoreal-overlay.ts`), so its in-canvas annotations, dimensions and grid
   * labels never show through the overlay's transparent background; the
   * overlay paints the viewer's clear colour there instead.
   */
  private showOverlay(): void {
    if (!this.overlay) return;
    this.overlay.style.backgroundColor = clearColorCss(this.options.renderOptions().clearColor);
    this.overlay.style.opacity = '1';
    this.stats.presentedSceneRevision = this.stats.sceneRevision;
    this.uncoverRaster ??= coverRasterCanvas(this.options.renderer.getCanvas());
  }

  private hideOverlay(): void {
    if (this.overlay) this.overlay.style.opacity = '0';
    this.uncoverRaster?.();
    this.uncoverRaster = null;
  }

  private applySun(frame: RenderOptions): void {
    const sun = (frame.environment?.sunDirection as Vec3 | undefined) ?? DEFAULT_SUN;
    const key = sun.map((n) => n.toFixed(4)).join(',');
    if (key === this.lastSunKey) return;
    this.lastSunKey = key;
    const mapping = mapSunToSky(sun);
    this.stats.sunClamped = mapping.clampedElevation;
    // A sun the sky clamps to the same place changes nothing MuTracer traces:
    // hiding the image then would wait for a 'finished' that never comes.
    const skyKey = `${mapping.time.toFixed(6)},${mapping.rotationY.toFixed(6)}`;
    if (skyKey === this.skyKey) return;
    this.skyKey = skyKey;
    this.sun = mapping;
    this.hideOverlay();
    this.resumedAt = performance.now();
  }

  private resize(): void {
    const host = this.options.renderer.getCanvas();
    const ratio = Math.min(globalThis.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.round(host.clientWidth * ratio));
    const height = Math.max(1, Math.round(host.clientHeight * ratio));
    if (width === this.width && height === this.height) return;
    this.width = width;
    this.height = height;
    this.hideOverlay();
  }
}

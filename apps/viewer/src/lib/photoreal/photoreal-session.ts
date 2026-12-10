/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { RenderOptions } from '@ifc-lite/renderer';
import { compositePhotorealBackdrop, PhotorealPresenter, photorealBackdrop } from './photoreal-overlay.js';
import { readViewerCamera, type ViewerCameraSnapshot } from './photoreal-camera.js';
import { PhotorealBlockedError, photorealBlocker, type PhotorealBlocker } from './photoreal-watch.js';
import { PhotorealSceneSync } from './photoreal-scene-sync.js';
import { initialPhotorealStats, type PhotorealSessionOptions, type PhotorealStats } from './photoreal-types.js';
import { PhotorealWorkerClient } from './photoreal-worker-client.js';
import { PHOTOREAL_DEFAULT_SUN, PhotorealLightingSun } from './photoreal-sun.js';
import type { PhotorealAnimation, PhotorealExportProgress, PhotorealWorkerUpdate } from './photoreal-worker-protocol.js';
import { photorealExportRequest, whenIdle } from './photoreal-export.js';
import { photorealTraceSize, type PhotorealExportLimits, type PhotorealExportSize } from './photoreal-export-size.js';
import { DEFAULT_PHOTOREAL_SETTINGS, photorealSettingsCost, type PhotorealSettings } from './photoreal-settings.js';
import type { PhotorealHdri } from './photoreal-settings-store.js';
import { PhotorealFramePeriod } from './photoreal-preview-scale.js';

type Vec3 = [number, number, number];

/**
 * Worker statuses whose canvas holds a presentable, denoised image: a preview
 * while navigating, an intermediate filtered image while converging, the
 * last one while the final denoise runs, or the finished image.
 */
const PRESENTABLE = new Set(['previewing', 'converging', 'denoising', 'finished']);

export class PhotorealSession {
  private worker: PhotorealWorkerClient | null = null;
  private running = false;
  private traceKey = '';
  private traceRevision = 0;
  /** Everything but the camera; the worker keeps its loop running while only the camera changes. */
  private traceEpoch = '';
  /** Scene revision and size of the image on the canvas; a change hides the overlay until a new image. */
  private canvasKey = '';
  private presenter: PhotorealPresenter | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private disposed = false;
  private readonly lightingSun = new PhotorealLightingSun();
  private traceSettingsRevision = 0;
  private settings: PhotorealSettings = DEFAULT_PHOTOREAL_SETTINGS;
  private hdri: PhotorealHdri | null = null;
  private width = 1;
  private height = 1;
  private watchFrame = 0;
  private invalidated = false;
  private blocker: PhotorealBlocker | null = null; // why the session invalidated, for a still it ends
  private readonly framePeriod = new PhotorealFramePeriod();
  private active = new AbortController();
  private readonly abort = new AbortController();
  private readonly scene: PhotorealSceneSync;
  private presentedKey = ''; // imageKey() of the finished image on the overlay canvas
  private lastCameraKey = '';
  /** When the traced view last changed: camera, light, quality, geometry or size. */
  private traceChangedAt = 0;
  private readonly stats = initialPhotorealStats();
  /** start() completed; only a started, healthy session can be parked and resumed. */
  private started = false;
  /** The worker reported an error (a lost device, a failed trace). */
  private failed = false;
  /** Stopped but kept warm (PhotorealParking): no tracing, no overlay, no stats. */
  private parked = false;

  constructor(private readonly options: PhotorealSessionOptions) {
    this.scene = new PhotorealSceneSync({
      options, signal: this.abort.signal, stats: this.stats,
      disposed: () => this.disposed,
      worker: () => this.worker,
      blocker: (frame) => this.readBlocker(frame),
      hide: () => { this.pauseTracing(); this.hideOverlay(); },
      checkInvalidated: () => this.checkInvalidated(),
      invalidate: (reason) => this.invalidate(reason),
      fail: (error) => { this.invalidated = true; options.onError?.(error); },
      emit: () => this.emit(),
    });
  }

  getStats(): PhotorealStats {
    const sunClamped = this.settings.sunSource === 'lighting'
      ? (!this.hdri || this.stats.hdriFailed) && this.lightingSun.clamped
      : this.stats.sunClamped;
    return { ...this.stats, sunClamped };
  }

  async start(): Promise<void> {
    const { renderer } = this.options;
    const host = renderer.getCanvas();
    const startedAt = performance.now();
    this.scene.subscribe();
    const presenter = new PhotorealPresenter(host);
    this.presenter = presenter;

    // The worker loads MuTracer and opens its GPU device while the scene is
    // collected: neither waits for the other.
    const worker = new PhotorealWorkerClient(
      presenter.canvas,
      (event) => this.onWorkerUpdate(event, startedAt),
      (error) => {
        this.failed = true;
        this.options.onError?.(error);
      },
    );
    this.worker = worker;
    worker.ready.catch(() => {
      // swallow-ok: a failed collect throws below and the caller disposes; `await worker.ready` reports startup failure
    });
    let scene = await this.scene.collectInitial();
    if (!scene) return;
    let collectMs = performance.now() - startedAt;
    try {
      await worker.ready;
    } catch (error) {
      if (this.disposed) return; // stopped while the worker initialized
      throw error;
    }
    if (this.disposed) return;

    if (this.scene.content.key !== this.scene.readKey()) {
      const recollectAt = performance.now();
      scene = await this.scene.collectInitial();
      collectMs += performance.now() - recollectAt;
    }
    if (!scene) return;

    this.scene.set(worker, scene, collectMs);
    this.stats.completedScans++;
    this.settings = this.options.settings();
    this.refreshEnvironment();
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
    if (this.checkInvalidated()) {
      if (this.blocker) throw new PhotorealBlockedError(this.blocker);
      return;
    }
    this.syncTracing(camera);
    this.watchCamera();
    this.started = true;
  }

  /** Whether park() keeps this session usable for resume(). */
  get parkable(): boolean {
    return this.started && !this.disposed && !this.invalidated && !this.failed;
  }

  /**
   * Stop tracing but keep the worker, its GPU device and the traced scene,
   * so resume() can show an image again without rebuilding them. Geometry
   * events are still counted and a scheduled rebuild completes. A scene
   * that changes while parked is not resumed: a fresh start checks it.
   */
  park(): void {
    this.parked = true;
    this.active.abort();
    this.active = new AbortController();
    if (this.watchFrame) cancelAnimationFrame(this.watchFrame);
    this.watchFrame = 0;
    this.resizeObserver?.disconnect();
    // A scheduled rebuild still runs: the content watch already took its
    // key, so resume() would not notice the change again.
    this.pauseTracing();
    this.worker?.abortCaptures();
    this.hideOverlay();
  }

  /**
   * Trace again after park(). False when the session cannot continue (it
   * failed, or something now blocks Render): the caller starts a new one,
   * which reports the reason.
   */
  resume(): boolean {
    if (!this.parked || !this.parkable) return false;
    const { renderer } = this.options;
    if (this.readBlocker(this.options.renderOptions())) return false;
    // Geometry or visibility changed while parked: a fresh start collects
    // the scene and rejects an empty one before Render turns on.
    if (this.scene.rebuilding || this.scene.content.key !== this.scene.readKey()) return false;
    this.parked = false;
    // Settings, light and size may have changed while parked.
    this.applySettings();
    this.resize();
    this.resizeObserver?.observe(renderer.getCanvas());
    const camera = readViewerCamera(renderer);
    this.lastCameraKey = camera.key;
    // An unchanged view shows its finished image again at once.
    if (this.checkInvalidated()) return false;
    this.syncTracing(camera);
    this.watchCamera();
    this.emit();
    return true;
  }

  private onWorkerUpdate(event: PhotorealWorkerUpdate, startedAt: number): void {
    if (this.disposed || event.revision !== this.traceRevision || this.traceKey !== this.imageKey()) return;
    if (event.type === 'sample') {
      this.stats.samples = event.samples;
      this.stats.firstSampleMs ??= performance.now() - startedAt;
    } else if (event.type === 'environment') {
      Object.assign(this.stats, { hdriFailed: event.hdriFailed, sunClamped: event.sunClamped });
    } else {
      this.stats.status = event.status;
      if (PRESENTABLE.has(event.status)) {
        this.presentedKey = this.traceKey;
        if (this.running && !this.scene.rebuilding
            && !this.presenter?.canvas.ownerDocument.hidden && !this.readBlocker(this.options.renderOptions())
            && this.scene.readKey() === this.scene.content.key) {
          this.showOverlay();
        }
        if (event.status === 'finished') this.stats.settleToSmoothMs = performance.now() - this.traceChangedAt;
      }
    }
    this.emit();
  }

  private watchCamera(): void {
    this.framePeriod.pause();
    const tick = (now: number) => {
      if (this.disposed || !this.worker || this.checkInvalidated()) return;
      this.framePeriod.frame(now);
      const camera = readViewerCamera(this.options.renderer);
      if (camera.key !== this.lastCameraKey) this.lastCameraKey = camera.key;
      // Every camera change goes to the worker at once: its preview follows
      // the navigation and the final image refines as soon as it stops.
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
    if (!worker || this.invalidated || this.scene.rebuilding || this.presenter?.canvas.ownerDocument.hidden) return;
    const key = this.imageKey();
    if (key === this.traceKey && this.running) {
      if (this.presentedKey === key && !this.presenter?.shown) this.showOverlay();
      return;
    }
    if (key !== this.traceKey) {
      this.traceKey = key;
      this.traceChangedAt = performance.now();
      this.traceRevision++;
      this.traceEpoch = this.epochKey();
      this.stats.samples = 0;
      const canvasKey = `${this.stats.sceneRevision}|${this.width}x${this.height}`;
      if (canvasKey !== this.canvasKey) {
        // Different geometry or size: never show the old image over it.
        this.canvasKey = canvasKey;
        this.stats.status = 'preparing';
        this.presentedKey = '';
        this.hideOverlay();
      } else if (this.stats.status === 'finished') {
        // The old image stays up, but the new view has no finished image yet;
        // the worker reports its real status next.
        this.stats.status = 'previewing';
      }
    } else if (this.presentedKey === key) {
      this.showOverlay();
    }
    this.running = true;
    worker.run({
      revision: this.traceRevision, epoch: this.traceEpoch, camera, sun: this.lightingSun.direction, settings: this.settings,
      width: this.width, height: this.height, framePeriodMs: this.framePeriod.ms,
    });
    this.emit();
  }

  private readBlocker(frame: RenderOptions): PhotorealBlocker | null {
    return photorealBlocker(frame, this.options.worldContext?.() ?? false);
  }

  private checkInvalidated(): boolean {
    if (this.invalidated) return true;
    const frame = this.options.renderOptions();
    const blocker = this.readBlocker(frame);
    if (blocker) {
      this.invalidate(blocker);
      return true;
    }
    this.scene.check(frame);
    return false;
  }

  private invalidate(reason: PhotorealBlocker): void {
    this.invalidated = true;
    this.blocker = reason;
    this.active.abort();
    this.pauseTracing();
    this.hideOverlay();
    this.options.onInvalidated?.(reason);
  }

  private epochKey(): string { return `${this.stats.sceneRevision}|${this.lightingSun.key}|${this.traceSettingsRevision}|${this.width}x${this.height}`; }
  private imageKey(): string { return `${this.lastCameraKey}|${this.epochKey()}`; }

  refreshEnvironment(): void {
    const frame = this.options.renderOptions();
    if (this.presenter?.shown) this.presenter.show(this.backdrop(frame));
    if (!this.worker) return;
    const hdri = this.settings.environment === 'hdri' ? this.options.hdri() : null;
    if (hdri !== this.hdri) {
      this.worker.setHdri(hdri);
      this.hdri = hdri;
      this.stats.hdriFailed = false;
      this.traceSettingsRevision++;
    }
    const sun = (frame.environment?.sunDirection as Vec3 | undefined) ?? PHOTOREAL_DEFAULT_SUN;
    const useViewerSun = this.settings.sunSource === 'lighting' && (!hdri || this.stats.hdriFailed);
    const change = this.lightingSun.update(sun, useViewerSun);
    if (change === 'warning') this.emit();
  }

  applySettings(): void {
    const next = this.options.settings();
    const cost = photorealSettingsCost(this.settings, next);
    this.settings = next;
    this.refreshEnvironment();
    if (cost === 'display') this.worker?.setDisplay(next);
    // The current image stays up while the new light or quality traces.
    if (cost === 'trace') this.traceSettingsRevision++;
  }
  async capturePng(): Promise<Blob | null> {
    if (!this.worker || !this.presenter?.shown) return null;
    const signal = this.active.signal;
    const background = this.settings.background;
    const clearColor = this.options.renderOptions().clearColor?.slice();
    const blob = await this.worker.capturePng();
    const png = blob ? await compositePhotorealBackdrop(blob, background, clearColor) : null;
    signal.throwIfAborted();
    return png;
  }

  async exportStill(size: PhotorealExportSize, alpha: boolean, onProgress: (p: PhotorealExportProgress) => void, signal?: AbortSignal, animation?: PhotorealAnimation): Promise<Blob> {
    const exportSignal = signal ? AbortSignal.any([signal, this.active.signal]) : this.active.signal;
    // An edit not seen yet, or made during a rebuild, schedules another rebuild to wait for.
    await whenIdle(() => !this.disposed && !this.parked && !this.checkInvalidated() && this.scene.rebuilding, exportSignal);
    if (this.blocker) throw new PhotorealBlockedError(this.blocker);
    if (!this.worker || this.invalidated || this.parked) throw new DOMException('Render mode stopped before the export started.', 'AbortError');
    const input = { camera: readViewerCamera(this.options.renderer), sun: this.lightingSun.direction, settings: this.settings, size, alpha, clearColor: this.options.renderOptions().clearColor, animation };
    return this.worker.exportStill(photorealExportRequest(input), onProgress, exportSignal)
      .catch((error: unknown) => { throw this.blocker ? new PhotorealBlockedError(this.blocker) : error; });
  }
  exportLimits(): PhotorealExportLimits | null { return this.worker?.limits ?? null; }
  private backdrop(frame = this.options.renderOptions()): string { return photorealBackdrop(this.settings.background, frame.clearColor); }

  dispose(): void {
    this.disposed = true;
    this.active.abort();
    this.abort.abort();
    this.scene.dispose();
    if (this.watchFrame) cancelAnimationFrame(this.watchFrame);
    this.hideOverlay();
    this.resizeObserver?.disconnect();
    this.worker?.dispose();
    this.presenter?.dispose();
    this.worker = null; this.presenter = null;
  }

  private emit(): void {
    if (!this.parked) this.options.onStats?.(this.getStats());
  }

  private showOverlay(): void {
    if (!this.presenter) return;
    const wasPresented = this.stats.presented;
    this.presenter.present(this.presentedKey, this.backdrop());
    this.stats.presentedSceneRevision = this.stats.sceneRevision;
    this.stats.presented = true;
    if (!wasPresented) this.emit();
  }

  private hideOverlay(): void {
    const wasPresented = this.stats.presented;
    this.presenter?.hide();
    this.stats.presented = false;
    if (wasPresented) this.emit();
  }

  private resize(): void {
    const { width, height } = photorealTraceSize(this.options.renderer.getCanvas());
    if (width === this.width && height === this.height) return;
    this.width = width; this.height = height;
    this.hideOverlay();
  }
}

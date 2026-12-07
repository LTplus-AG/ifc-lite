/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { RenderOptions } from '@ifc-lite/renderer';
import { viewerEntityType } from '@/components/viewer/walk/walkEntityType.js';
import { collectPhotorealSceneAsync, type PhotorealSceneData } from './photoreal-scene.js';
import { PhotorealPresenter, photorealBackdrop } from './photoreal-overlay.js';
import { readViewerCamera, type ViewerCameraSnapshot } from './photoreal-camera.js';
import {
  hasPhotorealEntity, PhotorealBlockedError, photorealBlocker, photorealContentKey, PhotorealContentWatch, type PhotorealBlocker,
} from './photoreal-watch.js';
import { initialPhotorealStats, type PhotorealSessionOptions, type PhotorealStats } from './photoreal-types.js';
import { PhotorealWorkerClient } from './photoreal-worker-client.js';
import { PHOTOREAL_DEFAULT_SUN, PhotorealLightingSun } from './photoreal-sun.js';
import type { PhotorealAnimation, PhotorealExportProgress, PhotorealWorkerUpdate } from './photoreal-worker-protocol.js';
import { photorealExportRequest, whenIdle } from './photoreal-export.js';
import { photorealTraceSize, type PhotorealExportLimits, type PhotorealExportSize } from './photoreal-export-size.js';
import { DEFAULT_PHOTOREAL_SETTINGS, photorealSettingsCost, type PhotorealSettings } from './photoreal-settings.js';
import type { PhotorealHdri } from './photoreal-settings-store.js';

type Vec3 = [number, number, number];

/** Geometry / visibility edits within this window re-collect the scene once. */
const REBUILD_DEBOUNCE_MS = 150;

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
  private readonly content = new PhotorealContentWatch();
  private invalidated = false;
  private blocker: PhotorealBlocker | null = null; // why the session invalidated, for a still it ends
  private rebuilding = false;
  private rebuildTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly abort = new AbortController();
  private geometryEvents = 0; // scene geometry events seen; part of the content key
  private unsubscribeGeometry: (() => void) | null = null;
  private traced: PhotorealSceneData | undefined; // the scene the worker holds; its arrays are detached
  private presentedKey = ''; // imageKey() of the finished image on the overlay canvas
  private lastCameraKey = '';
  /** When the traced view last changed: camera, light, quality, geometry or size. */
  private traceChangedAt = 0;
  private readonly stats = initialPhotorealStats();

  constructor(private readonly options: PhotorealSessionOptions) {}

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
    const sceneSource = renderer.getScene();
    this.unsubscribeGeometry = sceneSource.onGeometryChange?.(() => { this.geometryEvents++; }) ?? null;
    const presenter = new PhotorealPresenter(host);
    this.presenter = presenter;

    let scene = await this.collectInitialScene();
    if (!scene) return;
    let collectMs = performance.now() - startedAt;
    const worker = new PhotorealWorkerClient(
      presenter.canvas,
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

    if (this.content.key !== this.readContentKey()) {
      const recollectAt = performance.now();
      scene = await this.collectInitialScene();
      collectMs += performance.now() - recollectAt;
    }
    if (!scene) return;

    this.setScene(worker, scene, collectMs);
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
    if (this.checkInvalidated()) return;
    this.syncTracing(camera);
    this.watchCamera();
  }

  private async collectInitialScene(): Promise<PhotorealSceneData | null> {
    while (!this.disposed) {
      const frame = this.options.renderOptions();
      const blocker = this.readBlocker(frame);
      if (blocker) throw new PhotorealBlockedError(blocker);
      const revision = this.readContentRevision();
      const key = photorealContentKey(frame, revision);
      const { hiddenIds, isolatedIds } = frame;
      const scene = await collectPhotorealSceneAsync(this.options.renderer.getScene(), { hiddenIds, isolatedIds, ownerType: viewerEntityType }, {
        signal: this.abort.signal, readGeometryRevision: () => this.geometryEvents,
      });
      if (this.disposed) return null;
      if (key !== this.readContentKey()) continue;
      const currentBlocker = this.readBlocker(this.options.renderOptions());
      if (currentBlocker) throw new PhotorealBlockedError(currentBlocker);
      if (!scene?.pieces) throw new PhotorealBlockedError('empty');
      this.content.update(frame, revision, () => true);
      return scene;
    }
    return null;
  }

  private setScene(worker: PhotorealWorkerClient, scene: PhotorealSceneData, collectMs: number): void {
    worker.setScene(scene);
    this.traced = scene;
    Object.assign(this.stats, { collectMs, triangles: scene.triangles, groups: scene.groups.length, pieces: scene.pieces });
    this.stats.sceneRevision++;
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
        if (this.running && !this.rebuilding
            && !this.presenter?.canvas.ownerDocument.hidden && !this.readBlocker(this.options.renderOptions())
            && this.readContentKey() === this.content.key) {
          this.showOverlay();
        }
        if (event.status === 'finished') this.stats.settleToSmoothMs = performance.now() - this.traceChangedAt;
      }
    }
    this.emit();
  }

  private watchCamera(): void {
    const tick = () => {
      if (this.disposed || !this.worker || this.checkInvalidated()) return;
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
    if (!worker || this.invalidated || this.rebuilding || this.presenter?.canvas.ownerDocument.hidden) return;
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
      width: this.width, height: this.height,
    });
    this.emit();
  }

  /**
   * Scene geometry events, not the renderer's pick revision: that one also
   * counts pick-only sources (snap curves follow the selection), which would
   * re-collect the whole model on every click.
   */
  private readContentKey(frame = this.options.renderOptions()): string { return photorealContentKey(frame, this.readContentRevision()); }

  private readContentRevision(): number { return this.unsubscribeGeometry ? this.geometryEvents : this.options.renderer.getPickGeometryRevision(); }

  private readBlocker(frame: RenderOptions): PhotorealBlocker | null { return photorealBlocker(frame, this.options.worldContext?.() ?? false); }

  private checkInvalidated(): boolean {
    if (this.invalidated) return true;
    const frame = this.options.renderOptions();
    const blocker = this.readBlocker(frame);
    if (blocker) {
      this.invalidate(blocker);
      return true;
    }
    const key = this.readContentKey(frame);
    if (key !== this.content.key) {
      const scene = this.options.renderer.getScene();
      if (!this.content.update(frame, this.readContentRevision(), (id) => hasPhotorealEntity(scene, id, viewerEntityType))) {
        this.pauseTracing();
        this.hideOverlay();
      }
      this.scheduleRebuild();
    }
    return false;
  }

  private invalidate(reason: PhotorealBlocker): void {
    this.invalidated = true;
    this.blocker = reason;
    this.pauseTracing();
    this.hideOverlay();
    this.options.onInvalidated?.(reason);
  }

  /** Coalesce edits from the first change without resetting the timer on every edit. */
  private scheduleRebuild(): void {
    if (this.rebuilding) return;
    this.rebuilding = true;
    this.rebuildTimer = setTimeout(() => { this.rebuildTimer = null; void this.rebuildScene(); }, REBUILD_DEBOUNCE_MS);
    this.emit();
  }

  private async rebuildScene(): Promise<void> {
    const frame = this.options.renderOptions();
    const key = this.readContentKey(frame);
    const startedAt = performance.now();
    const worker = this.worker;
    if (!worker) return;
    let retry = false;
    try {
      // A geometry event that changed nothing visible (GPU paging, a count
      // replay, a type Render excludes) ends after the walk: no copies, no BVH.
      const data = await collectPhotorealSceneAsync(this.options.renderer.getScene(), {
        hiddenIds: frame.hiddenIds, isolatedIds: frame.isolatedIds, ownerType: viewerEntityType,
      }, {
        signal: this.abort.signal, unchangedFrom: this.traced?.signature, reuse: this.traced,
        readGeometryRevision: () => this.readContentRevision(),
        onChanged: () => { this.pauseTracing(); this.hideOverlay(); },
      });
      if (this.disposed || this.checkInvalidated()) return;
      retry = key !== this.content.key;
      if (retry) return;
      if (data) {
        if (data.pieces === 0) {
          this.invalidate('empty');
          return;
        }
        this.setScene(worker, data, performance.now() - startedAt);
      }
      this.stats.completedScans++;
    } catch (error) {
      if (this.disposed) return;
      this.invalidated = true;
      this.options.onError?.(error instanceof Error ? error : new Error(String(error)));
    } finally {
      this.rebuilding = false;
      if (retry) this.scheduleRebuild();
      else if (!this.disposed) this.emit();
    }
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

  /** A fixed-size still of the current view (#12437), or a video of `animation` (#12438), after any pending scene rebuild. */
  async exportStill(size: PhotorealExportSize, alpha: boolean, onProgress: (p: PhotorealExportProgress) => void, signal?: AbortSignal, animation?: PhotorealAnimation): Promise<Blob> {
    // An edit not seen yet, or made during a rebuild, schedules another rebuild to wait for.
    await whenIdle(() => !this.disposed && !this.checkInvalidated() && this.rebuilding, signal);
    if (this.blocker) throw new PhotorealBlockedError(this.blocker);
    if (!this.worker || this.invalidated) throw new DOMException('Render mode stopped before the export started.', 'AbortError');
    const input = { camera: readViewerCamera(this.options.renderer), sun: this.lightingSun.direction, settings: this.settings, size, alpha, clearColor: this.options.renderOptions().clearColor, animation };
    return this.worker.exportStill(photorealExportRequest(input), onProgress, signal)
      .catch((error: unknown) => { throw this.blocker ? new PhotorealBlockedError(this.blocker) : error; });
  }

  exportLimits(): PhotorealExportLimits | null { return this.worker?.limits ?? null; }

  private backdrop(frame = this.options.renderOptions()): string { return photorealBackdrop(this.settings.background, frame.clearColor); }

  dispose(): void {
    this.disposed = true;
    this.abort.abort();
    this.unsubscribeGeometry?.();
    if (this.rebuildTimer) clearTimeout(this.rebuildTimer);
    if (this.watchFrame) cancelAnimationFrame(this.watchFrame);
    this.hideOverlay();
    this.resizeObserver?.disconnect();
    this.worker?.dispose();
    this.presenter?.dispose();
    this.worker = null; this.presenter = null;
  }

  private emit(): void { this.options.onStats?.(this.getStats()); }

  private showOverlay(): void {
    if (!this.presenter) return;
    this.presenter.present(this.presentedKey, this.backdrop());
    this.stats.presentedSceneRevision = this.stats.sceneRevision;
  }

  private hideOverlay(): void { this.presenter?.hide(); }

  private resize(): void {
    const { width, height } = photorealTraceSize(this.options.renderer.getCanvas());
    if (width === this.width && height === this.height) return;
    this.width = width; this.height = height;
    this.hideOverlay();
  }
}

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
import { mapSunToSky } from './photoreal-sun.js';
import type { PhotorealWorkerUpdate } from './photoreal-worker-protocol.js';
import { DEFAULT_PHOTOREAL_SETTINGS, photorealSettingsCost, type PhotorealSettings } from './photoreal-settings.js';
import type { PhotorealHdri } from './photoreal-settings-store.js';

type Vec3 = [number, number, number];
const DEFAULT_SUN: Vec3 = [-0.4, 0.83, 0.45];

/** Geometry / visibility edits within this window re-collect the scene once. */
const REBUILD_DEBOUNCE_MS = 150;
/** Camera must hold still this long before tracing resumes. */
const SETTLE_MS = 200;

export class PhotorealSession {
  private worker: PhotorealWorkerClient | null = null;
  private running = false;
  private traceKey = '';
  private traceRevision = 0;
  private presenter: PhotorealPresenter | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private disposed = false;
  private sun: Vec3 = DEFAULT_SUN;
  private skySun: Vec3 | null = null;
  private skyKey = '';
  private lightingSunMapping: ReturnType<typeof mapSunToSky> = mapSunToSky(DEFAULT_SUN);
  private traceSettingsRevision = 0;
  private settings: PhotorealSettings = DEFAULT_PHOTOREAL_SETTINGS;
  private hdri: PhotorealHdri | null = null;
  private width = 1;
  private height = 1;
  private watchFrame = 0;
  private readonly content = new PhotorealContentWatch();
  private invalidated = false;
  private rebuilding = false;
  private rebuildTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly abort = new AbortController();
  private geometryEvents = 0; // scene geometry events seen; part of the content key
  private unsubscribeGeometry: (() => void) | null = null;
  private signature = ''; // fingerprint of the traced scene (photoreal-signature.ts)
  private presentedKey = ''; // imageKey() of the finished image on the overlay canvas
  private lastCameraKey = '';
  private lastMoveAt = 0;
  private resumedAt = 0;
  private readonly stats = initialPhotorealStats();

  constructor(private readonly options: PhotorealSessionOptions) {}

  getStats(): PhotorealStats {
    const sunClamped = this.settings.sunSource === 'lighting'
      ? (!this.hdri || this.stats.hdriFailed) && this.lightingSunMapping.clampedElevation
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
    } else if (event.type === 'environment') {
      this.stats.hdriFailed = event.hdriFailed;
      this.stats.sunClamped = event.sunClamped;
    } else {
      this.stats.status = event.status;
      if (event.status === 'finished') {
        this.presentedKey = this.traceKey;
        if (this.running && !this.stats.paused && !this.rebuilding
            && !this.presenter?.canvas.ownerDocument.hidden && !this.readBlocker(this.options.renderOptions())
            && readViewerCamera(this.options.renderer).key === this.lastCameraKey
            && this.readContentKey() === this.content.key) {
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
    if (!worker || this.invalidated || this.stats.paused || this.rebuilding || this.presenter?.canvas.ownerDocument.hidden) return;
    const key = this.imageKey();
    if (key === this.traceKey && this.running) {
      if (this.presentedKey === key && !this.presenter?.shown) this.showOverlay();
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
    worker.run({
      revision: this.traceRevision, camera, sun: this.sun, settings: this.settings,
      width: this.width, height: this.height,
    });
    this.emit();
  }

  /**
   * Scene geometry events, not the renderer's pick revision: that one also
   * counts pick-only sources (snap curves follow the selection), which would
   * re-collect the whole model on every click.
   */
  private readContentKey(frame = this.options.renderOptions()): string {
    return photorealContentKey(frame, this.readContentRevision());
  }

  private readContentRevision(): number {
    return this.unsubscribeGeometry ? this.geometryEvents : this.options.renderer.getPickGeometryRevision();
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
        signal: this.abort.signal, unchangedFrom: this.signature, readGeometryRevision: () => this.readContentRevision(),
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

  private imageKey(): string {
    return `${this.lastCameraKey}|${this.stats.sceneRevision}|${this.skyKey}|${this.traceSettingsRevision}|${this.width}x${this.height}`;
  }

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
      this.hideOverlay();
    }
    const sun = (frame.environment?.sunDirection as Vec3 | undefined) ?? DEFAULT_SUN;
    // Remember the latest direction for a future sky without invalidating HDRI lighting.
    const useViewerSun = this.settings.sunSource === 'lighting' && (!hdri || this.stats.hdriFailed);
    const wasClamped = this.lightingSunMapping.clampedElevation;
    if (sun[0] !== this.sun[0] || sun[1] !== this.sun[1] || sun[2] !== this.sun[2]) {
      this.sun = [...sun];
      this.lightingSunMapping = mapSunToSky(this.sun);
    }
    if (!useViewerSun || this.skySun === this.sun) return;
    this.skySun = this.sun;
    const mapping = this.lightingSunMapping;
    const key = `${mapping.time.toFixed(6)},${mapping.rotationY.toFixed(6)}`;
    if (key === this.skyKey) {
      // A changed clamping warning can describe the same rendered sky.
      if (wasClamped !== mapping.clampedElevation) this.emit();
      return;
    }
    this.skyKey = key;
    this.hideOverlay();
  }

  applySettings(): void {
    const next = this.options.settings();
    const cost = photorealSettingsCost(this.settings, next);
    this.settings = next;
    this.refreshEnvironment();
    if (cost === 'display') this.worker?.setDisplay(next);
    if (cost === 'trace') {
      this.traceSettingsRevision++;
      this.hideOverlay();
    }
  }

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
    this.worker = null;
    this.presenter = null;
  }

  private emit(): void { this.options.onStats?.(this.getStats()); }

  private showOverlay(): void {
    if (!this.presenter) return;
    this.presenter.present(this.presentedKey, this.backdrop());
    this.stats.presentedSceneRevision = this.stats.sceneRevision;
  }

  private hideOverlay(): void { this.presenter?.hide(); }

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

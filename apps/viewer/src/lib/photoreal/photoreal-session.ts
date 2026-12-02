/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Path-traced Render mode session (#12386, spike).
 *
 * Loaded lazily (it pulls in MuTracer). Owns one MuTracer engine drawing into
 * an overlay canvas stacked on the viewer canvas. The raster renderer keeps
 * navigation: while the camera moves, tracing is paused and the overlay is
 * hidden; once it settles, MuTracer accumulates and only its denoised final
 * image fades in over the raster frame (never progressive grain).
 *
 * The engine gets its own GPUDevice by default; `shareDevice` tries the
 * viewer's first (see `photoreal-engine.ts` for why that is not the default yet).
 */

import { Camera, type Engine, EnvironmentLight, ProceduralSky, RenderLoop, type Scene } from '@meimu/mutracer';
import type { RenderOptions } from '@ifc-lite/renderer';
import { collectPhotorealSceneAsync, type PhotorealSceneData } from './photoreal-scene.js';
import { clearColorCss, coverRasterCanvas, createPhotorealOverlay } from './photoreal-overlay.js';
import { readViewerCamera, ViewerCameraSync } from './photoreal-camera.js';
import {
  PhotorealBlockedError, photorealBlocker, photorealContentKey, type PhotorealBlocker,
} from './photoreal-watch.js';
import type { PhotorealSessionOptions, PhotorealStats } from './photoreal-types.js';
import { photorealMeshes } from './photoreal-meshes.js';
import { createPhotorealEngine } from './photoreal-engine.js';
import { mapSunToSky, rotationYMatrix } from './photoreal-sun.js';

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
  private engine: Engine | null = null;
  private loop: RenderLoop | null = null;
  private overlay: HTMLCanvasElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private disposed = false;
  private sky: ProceduralSky | null = null;
  private skyLight: EnvironmentLight | null = null;
  private lastSunKey = '';
  private skyKey = ''; // the sky actually traced (after clamping)
  private sizeKey = ''; // the traced pixel size
  private watchFrame = 0;
  private uncoverRaster: (() => void) | null = null;
  private contentKey = '';
  private invalidated = false;
  private sync: ViewerCameraSync | null = null;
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
    sharedDevice: false, collectMs: 0, firstSampleMs: null, settleToSmoothMs: null, paused: false, sunClamped: false,
  };

  constructor(private readonly options: PhotorealSessionOptions) {}

  getStats(): PhotorealStats { return { ...this.stats }; }

  async start(): Promise<void> {
    const { renderer } = this.options;
    const host = renderer.getCanvas();
    const startedAt = performance.now();
    const frame = this.options.renderOptions();
    const blocker = this.readBlocker(frame);
    if (blocker) throw new PhotorealBlockedError(blocker);
    const sceneSource = renderer.getScene();
    this.unsubscribeGeometry = sceneSource.onGeometryChange?.(() => { this.geometryEvents++; }) ?? null;
    this.contentKey = this.readContentKey();
    const overlay = createPhotorealOverlay(host);
    this.overlay = overlay;

    const visibility = { hiddenIds: frame.hiddenIds, isolatedIds: frame.isolatedIds };
    let scene: PhotorealSceneData | null;
    try {
      scene = await collectPhotorealSceneAsync(sceneSource, visibility, { signal: this.abort.signal, readGeometryRevision: () => this.geometryEvents });
    } catch (error) {
      if (this.disposed) return; // stopped while collecting: not a failure
      throw error;
    }
    if (this.disposed) return;
    if (!scene || scene.pieces === 0) throw new PhotorealBlockedError('empty');
    // From the walk, before the copies: edits during the copy re-check against it.
    this.signature = scene.signature;
    this.stats.collectMs = performance.now() - startedAt;
    this.stats.triangles = scene.triangles;
    this.stats.groups = scene.groups.length;
    this.stats.pieces = scene.pieces;

    const { engine, shared } = await createPhotorealEngine(overlay, this.options.shareDevice ? renderer.getGPUDevice() : null);
    if (this.disposed) { engine.dispose(); return; }
    this.stats.sharedDevice = shared;
    this.engine = engine;
    engine.bvhBuilder = 'tinybvh';
    engine.scene = this.buildScene(scene);
    const camera = new Camera({ projection: 'perspective', fov: 45, near: 0.05, far: 100_000 });
    engine.camera = camera;
    this.applySun(this.options.renderOptions());

    const sync = new ViewerCameraSync(engine, renderer, scene.anchor, camera, scene.bounds);
    this.sync = sync;
    const loop = new RenderLoop(engine, {
      sync,
      preview: false,
      final: {
        maxSamples: this.options.maxSamples ?? DEFAULT_MAX_SAMPLES,
        bounces: 5,
        denoiser: { type: 'oidn' },
      },
    });
    this.loop = loop;
    loop.on('status', ({ status }) => {
      this.stats.status = status;
      if (status === 'error') {
        this.emit();
        this.options.onError?.(loop.lastError ?? engine.lastError ?? new Error('Render mode stopped: tracing failed'));
        return;
      }
      // Only a denoised, complete image is ever shown: no progressive grain.
      if (status === 'finished' && !this.stats.paused && this.overlay) {
        this.presentedKey = this.imageKey();
        this.showOverlay();
        this.stats.settleToSmoothMs = performance.now() - this.resumedAt;
      }
      this.emit();
    });
    loop.on('sample', ({ samples }) => {
      this.stats.samples = samples;
      if (this.stats.firstSampleMs === null) this.stats.firstSampleMs = performance.now() - startedAt;
      this.emit();
    });
    this.resize();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(host);
    this.lastCameraKey = readViewerCamera(renderer).key;
    this.resumedAt = performance.now();
    loop.start();
    this.watchCamera();
  }

  /**
   * Navigation owns the GPU. The moment the viewer camera changes, tracing
   * stops (in-flight tiles finish, nothing new is queued) and the overlay
   * hides, so the raster renderer runs alone at full frame rate. After
   * SETTLE_MS without change, the loop resumes from the new camera.
   */
  private watchCamera(): void {
    const tick = (now: number) => {
      if (this.disposed || !this.loop) return;
      if (this.checkInvalidated()) return;
      const key = readViewerCamera(this.options.renderer).key;
      if (key !== this.lastCameraKey) {
        this.lastCameraKey = key;
        this.lastMoveAt = now;
        if (!this.stats.paused) {
          this.loop.stop();
          this.stats.paused = true;
          this.hideOverlay();
          this.emit();
        }
      } else if (this.stats.paused && !this.rebuilding && now - this.lastMoveAt >= SETTLE_MS) {
        this.stats.paused = false;
        this.resumedAt = now;
        this.loop.start();
        this.reshowIfCurrent();
        this.emit();
      }
      this.watchFrame = requestAnimationFrame(tick);
    };
    this.watchFrame = requestAnimationFrame(tick);
  }

  /**
   * Scene geometry events, not the renderer's pick revision: that one also
   * counts pick-only sources (snap curves follow the selection), which would
   * re-collect the whole model on every click.
   */
  private readContentKey(): string {
    const revision = this.unsubscribeGeometry ? this.geometryEvents : this.options.renderer.getPickGeometryRevision();
    return photorealContentKey(this.options.renderOptions(), revision);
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
    const key = this.readContentKey();
    if (key !== this.contentKey) {
      this.contentKey = key;
      this.scheduleRebuild();
    }
    return false;
  }

  private invalidate(reason: PhotorealBlocker): void {
    this.invalidated = true;
    this.loop?.stop();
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
    const startedAt = performance.now();
    const stale = () => this.disposed || controller.signal.aborted || !this.engine || !this.loop || !this.sync;
    try {
      // A geometry event that changed nothing visible (GPU paging, a count
      // replay, a type Render excludes) ends after the walk: no copies, no BVH.
      const data = await collectPhotorealSceneAsync(this.options.renderer.getScene(), {
        hiddenIds: frame.hiddenIds, isolatedIds: frame.isolatedIds,
      }, {
        signal: AbortSignal.any([this.abort.signal, controller.signal]),
        unchangedFrom: this.signature, readGeometryRevision: () => this.geometryEvents,
        onChanged: () => { this.loop?.stop(); this.hideOverlay(); },
      });
      if (stale()) return;
      if (data) {
        if (data.pieces === 0) {
          this.invalidate('empty');
          return;
        }
        this.stats.collectMs = performance.now() - startedAt;
        this.stats.triangles = data.triangles;
        this.stats.groups = data.groups.length;
        this.stats.pieces = data.pieces;
        this.engine!.scene = this.buildScene(data);
        this.sync!.setAnchor(data.anchor, data.bounds);
        this.signature = data.signature;
      }
    } catch (error) {
      if (stale()) return; // superseded by a newer edit, or disposed
      this.invalidated = true;
      this.options.onError?.(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    this.finishRebuild(controller);
  }

  private finishRebuild(controller: AbortController): void {
    if (this.rebuildAbort !== controller || !this.loop) return;
    this.rebuilding = false;
    this.rebuildAbort = null;
    this.resumedAt = performance.now();
    if (!this.stats.paused) {
      this.loop.start();
      this.reshowIfCurrent();
    }
    this.emit();
  }

  /**
   * MuTracer emits no status event when nothing changed since its last
   * finished image (the camera settled back where it was, a rebuild was a
   * no-op), so the overlay would stay hidden: show that image again.
   */
  private reshowIfCurrent(): void {
    if (this.loop?.status === 'finished' && this.presentedKey === this.imageKey()) this.showOverlay();
  }

  /** Everything the traced image depends on: equal keys mean the canvas still shows this view. */
  private imageKey(): string {
    return `${this.lastCameraKey}|${this.signature}|${this.skyKey}|${this.sizeKey}`;
  }

  /** Re-read the sun from the viewer's environment; cheap when unchanged. */
  refreshEnvironment(): void {
    const frame = this.options.renderOptions();
    if (this.uncoverRaster && this.overlay) this.overlay.style.backgroundColor = clearColorCss(frame.clearColor);
    if (this.engine) this.applySun(frame);
  }

  dispose(): void {
    this.disposed = true;
    this.abort.abort();
    this.unsubscribeGeometry?.();
    if (this.rebuildTimer) clearTimeout(this.rebuildTimer);
    if (this.watchFrame) cancelAnimationFrame(this.watchFrame);
    this.hideOverlay();
    this.resizeObserver?.disconnect();
    this.loop?.dispose();
    this.engine?.dispose();
    this.overlay?.remove();
    this.loop = null; this.engine = null; this.overlay = null;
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
    this.uncoverRaster ??= coverRasterCanvas(this.options.renderer.getCanvas());
  }

  private hideOverlay(): void {
    if (this.overlay) this.overlay.style.opacity = '0';
    this.uncoverRaster?.();
    this.uncoverRaster = null;
  }

  private buildScene(data: PhotorealSceneData): Scene {
    const meshes = photorealMeshes(data);
    // Kept across rebuilds: the sky and its sun orientation do not depend on geometry.
    this.sky ??= new ProceduralSky({ resolution: [2048, 1024] });
    this.skyLight ??= new EnvironmentLight({ map: this.sky });
    // Transparent where no geometry is hit: the viewer's own background (and
    // its UI-chosen clear colour) shows through the overlay instead of the
    // sky's below-horizon ground, which reads as a muddy brown from above.
    return { meshes, lights: [this.skyLight], background: [0, 0, 0, 0] };
  }

  private applySun(frame: RenderOptions): void {
    if (!this.sky || !this.skyLight || !this.engine) return;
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
    this.sky.time = mapping.time;
    this.skyLight.transform = rotationYMatrix(mapping.rotationY);
    this.hideOverlay();
    this.resumedAt = performance.now();
  }

  private resize(): void {
    const engine = this.engine;
    const host = this.options.renderer.getCanvas();
    if (!engine) return;
    const ratio = Math.min(globalThis.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.round(host.clientWidth * ratio));
    const height = Math.max(1, Math.round(host.clientHeight * ratio));
    const sizeKey = `${width}x${height}`;
    if (sizeKey === this.sizeKey) return; // a sub-pixel layout change: same image
    this.sizeKey = sizeKey;
    engine.display.setSize(width, height);
    this.hideOverlay();
    this.resumedAt = performance.now();
  }
}

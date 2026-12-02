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
 * viewer's first (see `createEngine` for why that is not the default yet).
 */

import {
  Camera, Engine, EnvironmentLight, Geometry, GeometryAttribute, Mesh, OpenPBRMaterial,
  ProceduralSky, RenderLoop, Sync, type Scene,
} from '@meimu/mutracer';
import type { Renderer, RenderOptions } from '@ifc-lite/renderer';
import { collectPhotorealSceneAsync, type PhotorealSceneData } from './photoreal-scene.js';
import { coverRasterCanvas, createPhotorealOverlay } from './photoreal-overlay.js';
import { photorealBlocker, photorealContentKey, type PhotorealBlocker } from './photoreal-watch.js';
import { photorealMaterialKey, photorealMaterialParams } from './photoreal-materials.js';
import { mapSunToSky, rotationYMatrix } from './photoreal-sun.js';

export interface PhotorealStats {
  status: string;
  samples: number;
  triangles: number;
  groups: number;
  pieces: number;
  sharedDevice: boolean;
  collectMs: number;
  firstSampleMs: number | null;
  /** Last settle → denoised image on screen, ms. */
  settleToSmoothMs: number | null;
  /** True while the tracer is paused for navigation. */
  paused: boolean;
  sunClamped: boolean;
}

export interface PhotorealSessionOptions {
  renderer: Renderer;
  /** The viewer's frame options (visibility, environment), read on each sync. */
  renderOptions: () => RenderOptions;
  maxSamples?: number;
  /** Try the viewer's own GPUDevice first (see `createEngine`). Default false. */
  shareDevice?: boolean;
  onStats?: (stats: PhotorealStats) => void;
  /**
   * The traced picture no longer matches the viewer: its geometry or visible
   * set changed (`'content'`), or it now shows something Render mode cannot
   * reproduce. The host restarts or stops the session.
   */
  onInvalidated?: (reason: 'content' | PhotorealBlocker) => void;
  /** Tracing failed after start (device loss, out of memory, pipeline error). */
  onError?: (error: Error) => void;
}

/** Thrown by `start()` when the current view cannot be rendered yet. */
export class PhotorealBlockedError extends Error {
  constructor(readonly blocker: PhotorealBlocker) {
    super(`Render mode does not support this view yet (${blocker})`);
    this.name = 'PhotorealBlockedError';
  }
}

type Vec3 = [number, number, number];
const DEFAULT_SUN: Vec3 = [-0.4, 0.83, 0.45];

/** Viewer camera as a comparable key plus the values MuTracer needs. */
function readViewerCamera(renderer: Renderer) {
  const cam = renderer.getCamera();
  const p = cam.getPosition(), t = cam.getTarget(), u = cam.getUp();
  const fovDeg = (cam.getFOV() * 180) / Math.PI;
  const orthographic = cam.getProjectionMode() === 'orthographic';
  const orthoSize = cam.getOrthoSize();
  const aspect = cam.getAspect();
  const key = [p.x, p.y, p.z, t.x, t.y, t.z, u.x, u.y, u.z, fovDeg, orthoSize, aspect]
    .map((n) => n.toFixed(5)).join(',') + (orthographic ? 'o' : 'p');
  return { key, p, t, u, fovDeg, orthographic, orthoSize, aspect };
}

/** Copies the viewer camera into MuTracer on each loop tick. */
class ViewerCameraSync extends Sync {
  private last = '';
  constructor(
    engine: Engine,
    private readonly renderer: Renderer,
    private readonly anchor: Vec3,
    private readonly camera: Camera,
  ) {
    super(engine);
  }

  update(): void {
    const { key, p, t, u, fovDeg, orthographic, orthoSize, aspect } = readViewerCamera(this.renderer);
    if (key === this.last) return;
    this.last = key;
    const a = this.anchor;
    const camera = this.camera;
    if (orthographic) {
      // The viewer's ortho size is the view's half-height in metres.
      camera.projection = 'orthographic';
      camera.top = orthoSize;
      camera.bottom = -orthoSize;
      camera.right = orthoSize * aspect;
      camera.left = -orthoSize * aspect;
    } else {
      camera.projection = 'perspective';
    }
    this.camera.fov = fovDeg;
    this.camera.position = [p.x - a[0], p.y - a[1], p.z - a[2]];
    this.camera.lookAt([t.x - a[0], t.y - a[1], t.z - a[2]], [u.x, u.y, u.z]);
  }
}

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
  private watchFrame = 0;
  private uncoverRaster: (() => void) | null = null;
  private contentKey = '';
  private invalidated = false;
  private readonly abort = new AbortController();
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
    const blocker = photorealBlocker(frame, renderer.getCamera().getActiveLensShift());
    if (blocker) throw new PhotorealBlockedError(blocker);
    this.contentKey = this.readContentKey();
    const overlay = createPhotorealOverlay(host);
    this.overlay = overlay;

    const scene = await collectPhotorealSceneAsync(renderer.getScene(), {
      hiddenIds: frame.hiddenIds, isolatedIds: frame.isolatedIds,
    }, this.abort.signal);
    if (this.disposed) return;
    if (scene.pieces === 0) throw new PhotorealBlockedError('empty');
    this.stats.collectMs = performance.now() - startedAt;
    this.stats.triangles = scene.triangles;
    this.stats.groups = scene.groups.length;
    this.stats.pieces = scene.pieces;

    const engine = await this.createEngine(overlay);
    if (this.disposed) { engine.dispose(); return; }
    this.engine = engine;
    engine.bvhBuilder = 'tinybvh';
    engine.scene = this.buildScene(scene);
    const camera = new Camera({ projection: 'perspective', fov: 45, near: 0.05, far: 100_000 });
    engine.camera = camera;
    this.applySun(frame);

    const sync = new ViewerCameraSync(engine, renderer, scene.anchor, camera);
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
      } else if (this.stats.paused && now - this.lastMoveAt >= SETTLE_MS) {
        this.stats.paused = false;
        this.resumedAt = now;
        this.loop.start();
        this.emit();
      }
      this.watchFrame = requestAnimationFrame(tick);
    };
    this.watchFrame = requestAnimationFrame(tick);
  }

  private readContentKey(): string {
    const { renderer } = this.options;
    return photorealContentKey(this.options.renderOptions(), renderer.getPickGeometryRevision());
  }

  /** Report once when the traced picture stopped matching the viewer; true when it did. */
  private checkInvalidated(): boolean {
    if (this.invalidated) return true;
    const frame = this.options.renderOptions();
    const blocker = photorealBlocker(frame, this.options.renderer.getCamera().getActiveLensShift());
    const reason = blocker ?? (this.readContentKey() !== this.contentKey ? 'content' : null);
    if (!reason) return false;
    this.invalidated = true;
    this.loop?.stop();
    this.hideOverlay();
    this.options.onInvalidated?.(reason);
    return true;
  }

  /** Re-read the sun from the viewer's environment; cheap when unchanged. */
  refreshEnvironment(): void {
    if (this.engine) this.applySun(this.options.renderOptions());
  }

  dispose(): void {
    this.disposed = true;
    this.abort.abort();
    cancelAnimationFrame(this.watchFrame);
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
    const clear = this.options.renderOptions().clearColor;
    this.overlay.style.backgroundColor = clear
      ? `rgba(${clear.slice(0, 3).map((c) => Math.round(Math.max(0, Math.min(1, c)) * 255)).join(',')},${clear[3]})`
      : '';
    this.overlay.style.opacity = '1';
    this.uncoverRaster ??= coverRasterCanvas(this.options.renderer.getCanvas());
  }

  private hideOverlay(): void {
    if (this.overlay) this.overlay.style.opacity = '0';
    this.uncoverRaster?.();
    this.uncoverRaster = null;
  }

  private async createEngine(canvas: HTMLCanvasElement): Promise<Engine> {
    // Sharing is opt-in: the viewer's device requests only the default 8
    // storage buffers per stage, and MuTracer's ray-trace pipeline needs 9.
    // `Engine.init()` does not reject that (the pipeline fails at first
    // sample instead), so a shared device would render nothing on most
    // adapters until the renderer raises its requested limits.
    const device = this.options.shareDevice ? this.options.renderer.getGPUDevice() : null;
    if (device) {
      const shared = new Engine({ canvas, device });
      try {
        await shared.init();
        this.stats.sharedDevice = true;
        return shared;
      } catch (error) {
        console.warn('[photoreal] the viewer GPUDevice was rejected; using a dedicated device:', error);
        shared.dispose();
      }
    }
    const own = new Engine({ canvas, backend: 'webgpu' });
    await own.init();
    return own;
  }

  private buildScene(data: PhotorealSceneData): Scene {
    const materials = new Map<string, OpenPBRMaterial>();
    const meshes = data.groups.map((group) => {
      const key = photorealMaterialKey(group.material);
      let material = materials.get(key);
      if (!material) {
        material = new OpenPBRMaterial(photorealMaterialParams(group.material));
        materials.set(key, material);
      }
      const geometry = new Geometry({
        position: new GeometryAttribute(group.positions, 3),
        normal: new GeometryAttribute(group.normals, 3),
        indices: new GeometryAttribute(group.indices, 1),
      });
      return new Mesh(geometry, material);
    });
    this.sky = new ProceduralSky({ resolution: [2048, 1024] });
    this.skyLight = new EnvironmentLight({ map: this.sky });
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
    engine.display.setSize(width, height);
    this.hideOverlay();
    this.resumedAt = performance.now();
  }
}

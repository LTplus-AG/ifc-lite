/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { Camera } from './camera.js';
import type { WebGPUDevice } from './device.js';
import type { RenderPipeline } from './pipeline.js';
import type { RenderOptions } from './types.js';

/**
 * Default highest device-pixel ratio the drawing buffer follows. A 3x phone or
 * a browser zoomed past 200% would otherwise allocate 9x+ the CSS-pixel fill
 * (colour, MSAA, depth, object-id targets all scale with it) for a sharpness
 * gain the eye cannot resolve at that density. `Renderer.setMaxPixelRatio`
 * overrides it.
 */
export const MAX_DRAWING_BUFFER_PIXEL_RATIO = 2;

export interface DrawingBufferSize {
  /** Drawing-buffer width in device pixels (`canvas.width`). */
  width: number;
  /** Drawing-buffer height in device pixels (`canvas.height`). */
  height: number;
  /**
   * Device pixels per CSS pixel actually applied. Below the display's
   * `devicePixelRatio` when capped by the max pixel ratio or by the GPU's max
   * texture dimension. Anything authored in CSS pixels
   * (point and glyph sizes, snap and cull thresholds, post-pass tap radii)
   * converts through this, so it looks the same at every density.
   */
  pixelRatio: number;
}

/**
 * The drawing-buffer size for a canvas laid out at `cssWidth` x `cssHeight`
 * CSS pixels on a display with `devicePixelRatio` (#5383).
 *
 * The buffer follows the element's device-pixel size, so a HiDPI screen gets
 * a native-resolution image instead of a CSS-resolution one the browser
 * upscales. Both axes use the SAME ratio and neither is rounded to a multiple
 * of anything, so the buffer's aspect is the element's aspect. The width used
 * to be floored to a multiple of 64 for the 256-byte `bytesPerRow` rule, but
 * that rule binds only `copyTextureToBuffer`, and every readback here (picker,
 * colour-frame capture) pads its own row pitch.
 *
 * When one axis would exceed `maxTextureDimension` the ratio drops for BOTH
 * axes, which keeps the aspect instead of squashing one axis.
 *
 * `maxPixelRatio` caps the ratio; a non-finite or non-positive cap falls back
 * to {@link MAX_DRAWING_BUFFER_PIXEL_RATIO}.
 *
 * A valid frame cap can reduce this frame further without changing the persistent cap.
 *
 * Returns null for a collapsed or non-finite layout: the caller keeps the
 * buffer it has.
 */
export function computeDrawingBufferSize(
  cssWidth: number,
  cssHeight: number,
  devicePixelRatio: number,
  maxTextureDimension: number,
  maxPixelRatio: number = MAX_DRAWING_BUFFER_PIXEL_RATIO,
  frameMaxPixelRatio?: number,
): DrawingBufferSize | null {
  if (!Number.isFinite(cssWidth) || !Number.isFinite(cssHeight) || cssWidth <= 0 || cssHeight <= 0) return null;
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  const maxDim = Number.isFinite(maxTextureDimension) && maxTextureDimension >= 1 ? maxTextureDimension : 8192;
  const cap = Number.isFinite(maxPixelRatio) && maxPixelRatio > 0 ? maxPixelRatio : MAX_DRAWING_BUFFER_PIXEL_RATIO;
  const frameCap = typeof frameMaxPixelRatio === 'number' && Number.isFinite(frameMaxPixelRatio) && frameMaxPixelRatio > 0 ? frameMaxPixelRatio : cap;
  const ratio = Math.min(dpr, cap, frameCap, maxDim / cssWidth, maxDim / cssHeight);
  const width = Math.min(maxDim, Math.max(1, Math.round(cssWidth * ratio)));
  const height = Math.min(maxDim, Math.max(1, Math.round(cssHeight * ratio)));
  return { width, height, pixelRatio: width / cssWidth };
}

/**
 * {@link computeDrawingBufferSize} for `canvas`'s current layout on the
 * current display. Null while the element has no layout. `cssSize` defaults to
 * a fresh `getBoundingClientRect()`; the frame loop passes
 * {@link CanvasCssSize.read} instead.
 */
export function measureDrawingBuffer(
  canvas: HTMLCanvasElement,
  maxTextureDimension: number,
  maxPixelRatio?: number,
  frameMaxPixelRatio?: number,
  cssSize: { width: number; height: number } = canvas.getBoundingClientRect(),
): DrawingBufferSize | null {
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
  return computeDrawingBufferSize(cssSize.width, cssSize.height, dpr, maxTextureDimension, maxPixelRatio, frameMaxPixelRatio);
}

/**
 * The canvas's CSS layout size, re-measured only after a ResizeObserver
 * report. `getBoundingClientRect()` forces a synchronous style and layout
 * pass whenever the DOM is dirty, and the frame loop called it on every
 * rendered frame while the HUD (ViewCube, scale bar, measurements) mutates
 * the DOM during navigation. The device-pixel ratio is still read live by
 * the caller, so moving between displays needs no notification. Without
 * `ResizeObserver` (non-browser hosts) every read measures, as before.
 *
 * The renderer reads the cache only for continuous (interaction) frames and
 * re-measures every idle or capture frame, so a settled frame and a capture
 * always see the current layout. Within a gesture, a resize reaches the
 * drawing buffer on the frame after the observer reports it (observations
 * run after animation callbacks), and an ancestor CSS transform that changes
 * the element's rendered box without resizing it is not observed.
 */
export class CanvasCssSize {
  private cached: { width: number; height: number } | null = null;
  private observer: ResizeObserver | null = null;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.observe();
  }

  /** Resume after destruction without duplicating an active observer. */
  observe(): void {
    if (this.observer || typeof ResizeObserver !== 'function') return;
    this.observer = new ResizeObserver(() => { this.cached = null; });
    this.observer.observe(this.canvas);
  }

  /** The cached size; `fresh` re-measures (and re-caches) regardless. */
  read(fresh = false): { width: number; height: number } {
    if (this.cached && !fresh) return this.cached;
    const rect = this.canvas.getBoundingClientRect();
    const size = { width: rect.width, height: rect.height };
    if (this.observer) this.cached = size;
    return size;
  }

  /** Stop observing; later reads measure every time. */
  disconnect(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.cached = null;
  }
}

/** What {@link syncDrawingBuffer} reads and writes on the renderer. */
export interface DrawingBufferHost {
  readonly canvas: HTMLCanvasElement;
  readonly camera: Pick<Camera, 'setAspect'>;
  readonly device: Pick<WebGPUDevice, 'getMaxTextureDimension' | 'configureContext' | 'ensureContext'>;
  /** Non-null here: `renderFrame` returns before this without a pipeline. */
  readonly pipeline: Pick<RenderPipeline, 'resize'> | null;
  readonly canvasCssSize: Pick<CanvasCssSize, 'read'>;
  readonly maxPixelRatio: number;
  pixelRatio: number;
}

/**
 * Bring the drawing buffer, camera aspect and depth targets to the canvas's
 * layout and make the context usable. Null when this frame cannot be drawn; the
 * caller counts the skip.
 */
export function syncDrawingBuffer(host: DrawingBufferHost, options: RenderOptions): DrawingBufferSize | null {
  // Drawing buffer = the element's device-pixel size (capped ratio, clamped
  // to the GPU's max texture dimension); see computeDrawingBufferSize (#5383).
  const measured = measureDrawingBuffer(host.canvas, host.device.getMaxTextureDimension(), host.maxPixelRatio, options.maxPixelRatio, host.canvasCssSize.read(options.isInteracting !== true));
  // Skip rendering while the canvas is collapsed or too small.
  if (!measured || measured.height < 10) return null;
  const { width, height } = measured;
  host.pixelRatio = measured.pixelRatio;

  // Update canvas pixel dimensions if needed
  const dimensionsChanged = host.canvas.width !== width || host.canvas.height !== height;
  if (dimensionsChanged) {
    host.canvas.width = width;
    host.canvas.height = height;
    host.camera.setAspect(width / height);
    // Force reconfigure when dimensions change
    host.device.configureContext();
    // Also resize the depth texture immediately
    host.pipeline!.resize(width, height);
  }

  // Skip rendering if canvas is invalid
  if (host.canvas.width === 0 || host.canvas.height === 0) return null;

  // Ensure context is valid before rendering (handles HMR, focus changes, etc.)
  if (!host.device.ensureContext()) {
    return null; // Skip this frame, context will be ready next frame
  }
  return measured;
}

export function resizeRendererViewport(
  canvas: HTMLCanvasElement,
  camera: Camera,
  width: number,
  height: number,
): void {
  // `canvas.width` is an IDL `unsigned long`, so it silently coerces a
  // non-finite or negative argument to **0** — a zero drawing buffer
  // that every pick guard in this package misses, because they all
  // check the bounding rect rather than the buffer. `unprojectToRay`
  // then divides by it. This is documented public API of a published
  // package (`docs/api/typescript.md`), so an external caller wiring a
  // ResizeObserver to it is the reachable route; both in-repo callers
  // already floor their own values. Keep the last usable size, the same
  // policy `setAspect` uses for the ratio it derives (#2473).
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  )
    return;
  canvas.width = width;
  canvas.height = height;
  camera.setAspect(width / height);
}

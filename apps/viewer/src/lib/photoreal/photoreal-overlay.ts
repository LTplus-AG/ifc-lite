/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Render mode overlay canvas and how it covers the raster canvas (#12386).
 *
 * The raster canvas owns every pointer, wheel and touch listener of the
 * viewport, so it must stay hit-testable while a render is shown: it is made
 * transparent (`opacity: 0`, which still receives events, as the Cesium view
 * does), never `visibility: hidden` or `display: none` (which do not). The
 * overlay ignores pointer events so they reach the canvas underneath.
 */

/** Create the overlay right after the raster canvas, so later viewport siblings (HUD, gizmos) still paint above it. */
export function createPhotorealOverlay(rasterCanvas: HTMLCanvasElement): HTMLCanvasElement {
  const overlay = rasterCanvas.ownerDocument.createElement('canvas');
  overlay.dataset.photoreal = 'overlay';
  overlay.setAttribute('aria-hidden', 'true');
  Object.assign(overlay.style, {
    position: 'absolute', inset: '0', width: '100%', height: '100%',
    pointerEvents: 'none', opacity: '0',
  });
  rasterCanvas.after(overlay);
  return overlay;
}

/**
 * Hide the raster image under a finished render while keeping the canvas
 * interactive. Returns the function that restores the canvas's own inline
 * opacity (another feature may have set one). Idempotent per cover.
 */
export function coverRasterCanvas(rasterCanvas: HTMLCanvasElement): () => void {
  const previous = rasterCanvas.style.opacity;
  rasterCanvas.style.opacity = '0';
  let restored = false;
  return () => {
    if (restored) return;
    restored = true;
    // Only undo our own change: if something else changed the opacity while
    // the render was shown, that value wins.
    if (rasterCanvas.style.opacity === '0') rasterCanvas.style.opacity = previous;
  };
}

/** CSS checkerboard behind a transparent render, as image editors show alpha. */
export const PHOTOREAL_CHECKERBOARD = 'repeating-conic-gradient(#d9d9d9 0 25%, #f4f4f4 0 50%) 0 0 / 16px 16px';

/**
 * What the overlay paints where the traced image is transparent: the viewer's
 * clear colour, a checkerboard for a transparent render, or nothing when the
 * traced image has its own background (the sky).
 */
export function photorealBackdrop(background: 'viewer' | 'sky' | 'transparent', clear: readonly number[] | undefined): string {
  if (background === 'transparent') return PHOTOREAL_CHECKERBOARD;
  if (background === 'sky' || !clear) return '';
  const rgb = clear.slice(0, 3).map((c) => Math.round(Math.max(0, Math.min(1, c)) * 255));
  return `rgba(${rgb.join(',')},${clear[3]})`;
}

/**
 * Composite a captured Render PNG over the viewer background colour when the
 * user selected the `'viewer'` background (whose pixels are transparent on the
 * MuTracer canvas and rely on CSS background). Transparent and sky backgrounds
 * return `blob` unchanged.
 */
export async function compositePhotorealBackdrop(
  blob: Blob,
  background: 'viewer' | 'sky' | 'transparent',
  clear: readonly number[] | undefined,
): Promise<Blob> {
  if (background !== 'viewer' || !clear || typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined') {
    return blob;
  }
  const fill = photorealBackdrop('viewer', clear);
  if (!fill) return blob;
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return blob;
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, bitmap.width, bitmap.height);
    ctx.drawImage(bitmap, 0, 0);
    return await canvas.convertToBlob({ type: 'image/png' });
  } finally {
    bitmap.close();
  }
}

/**
 * The overlay canvas and which finished image it holds. Only a denoised,
 * complete image is ever shown (no progressive grain); the raster canvas is
 * covered while it shows so in-canvas annotations never bleed through.
 *
 * MuTracer reports no new 'finished' when nothing changed since its last
 * image, so the presenter remembers the key of the image on the canvas and
 * `reshow` brings it back whenever the view matches it again.
 */
export class PhotorealPresenter {
  readonly canvas: HTMLCanvasElement;
  private uncover: (() => void) | null = null;
  private presented = '';
  private backdrop = '';

  constructor(private readonly raster: HTMLCanvasElement) {
    this.canvas = createPhotorealOverlay(raster);
  }

  get shown(): boolean { return this.canvas.style.opacity === '1'; }

  /** A new finished image for `key` is on the canvas: show it. */
  present(key: string, backdrop: string): void {
    this.presented = key;
    this.show(backdrop);
  }

  /** Show the canvas again if it still holds the image for `key`. */
  reshow(key: string, backdrop: string): boolean {
    if (this.presented === '' || this.presented !== key) return false;
    this.show(backdrop);
    return true;
  }

  show(backdrop: string): void {
    if (this.backdrop !== backdrop) {
      this.canvas.style.background = backdrop;
      this.backdrop = backdrop;
    }
    if (!this.shown) this.canvas.style.opacity = '1';
    this.uncover ??= coverRasterCanvas(this.raster);
  }

  hide(): void {
    this.canvas.style.opacity = '0';
    this.uncover?.();
    this.uncover = null;
  }

  dispose(): void {
    this.hide();
    this.canvas.remove();
  }
}

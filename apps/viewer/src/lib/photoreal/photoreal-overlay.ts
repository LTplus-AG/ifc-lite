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

/** The viewer's clear colour as CSS, painted behind the traced image's transparent background. */
export function clearColorCss(clear: readonly number[] | undefined): string {
  if (!clear) return '';
  const rgb = clear.slice(0, 3).map((c) => Math.round(Math.max(0, Math.min(1, c)) * 255));
  return `rgba(${rgb.join(',')},${clear[3]})`;
}

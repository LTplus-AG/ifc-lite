/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure constants and uniform packing for the selection/hover outline
 * composite (#5390), the WGSL side in `shaders/edges.wgsl.ts`'s
 * `outlineFragmentSource`. Mirrors `edge-params.ts`'s split between pure TS
 * (unit-tested) and the shader that reads it.
 */

/** Selection outline colour: accessible blue, matching the existing highlight fill's hue family. */
export const SELECTION_OUTLINE_COLOR: readonly [number, number, number] = [0.30, 0.62, 1.0];
/** Hover pre-highlight: the same hue, lower alpha and never drawn through occluders. */
export const HOVER_OUTLINE_COLOR: readonly [number, number, number] = [0.30, 0.62, 1.0];

/** Alpha the solid (visible) selection outline reaches at full coverage. */
export const SELECTION_VISIBLE_ALPHA = 0.9;
/** The hidden-portion outline is dimmer, not dashed: simpler and immune to pattern aliasing. */
export const SELECTION_HIDDEN_ALPHA = 0.35;
/** Hover is a thin pre-highlight, well below the selection's own alpha. */
export const HOVER_VISIBLE_ALPHA = 0.5;

/**
 * Outline ring half-width in device pixels, measured from the mask boundary
 * to either side: a pixel within this distance of a differing mask pixel is
 * fully covered, and coverage fades to 0 over the next pixel (antialiasing).
 */
export const OUTLINE_WIDTH_PX = 1.5;

/** Search radius (px) for the nearest differing mask pixel; >= OUTLINE_WIDTH_PX + 0.5. */
export const OUTLINE_SEARCH_RADIUS = 2;

/**
 * Ring coverage for a pixel whose nearest differing mask pixel is `distance`
 * away (Infinity when none is within `OUTLINE_SEARCH_RADIUS`). Mirrors
 * `boundaryCoverage` in `shaders/edges.wgsl.ts`, which interpolates these
 * same constants.
 */
export function outlineCoverage(distance: number): number {
  return Math.min(1, Math.max(0, OUTLINE_WIDTH_PX + 0.5 - distance));
}

/** Float offsets of the `OutlineParams` struct in `shaders/edges.wgsl.ts`. */
export const OUTLINE_UNIFORM_LAYOUT = {
  viewport: 0,
  selectionColor: 4,
  hoverColor: 8,
} as const;

export const OUTLINE_UNIFORM_BYTES = (OUTLINE_UNIFORM_LAYOUT.hoverColor + 4) * 4;

export interface OutlineFrameParams {
  width: number;
  height: number;
  /** Selection outline rgb (sRGB-direct), from `OverlayTheme.selectionOutline`; default `SELECTION_OUTLINE_COLOR`. */
  selectionColor?: readonly number[];
  /** Hover outline rgb (sRGB-direct), from `OverlayTheme.hoverOutline`; default `HOVER_OUTLINE_COLOR`. */
  hoverColor?: readonly number[];
}

/** `color` when it carries an rgb triple, else `fallback`: a short array would pack `undefined` → NaN. */
function rgbOr(color: readonly number[] | undefined, fallback: readonly [number, number, number]): readonly number[] {
  return color && color.length >= 3 ? color : fallback;
}

/** Pack one frame's `OutlineParams` into `out` (`OUTLINE_UNIFORM_BYTES / 4` floats). */
export function packOutlineUniforms(out: Float32Array, frame: OutlineFrameParams): void {
  const L = OUTLINE_UNIFORM_LAYOUT;
  out[L.viewport] = frame.width;
  out[L.viewport + 1] = frame.height;
  out[L.viewport + 2] = 0;
  out[L.viewport + 3] = 0;
  const selection = rgbOr(frame.selectionColor, SELECTION_OUTLINE_COLOR);
  const hover = rgbOr(frame.hoverColor, HOVER_OUTLINE_COLOR);
  out.set([selection[0], selection[1], selection[2], SELECTION_VISIBLE_ALPHA], L.selectionColor);
  out.set([hover[0], hover[1], hover[2], HOVER_VISIBLE_ALPHA], L.hoverColor);
}

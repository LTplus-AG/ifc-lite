/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Render option interfaces, draw state contracts, and option sanitization
 * helpers extracted from `PointCloudRenderer` (`point-cloud-renderer.ts`).
 */

import type { PointCloudEntityFilter } from './point-cloud-visibility.js';
import { normalizeClassMask, type PointColorMode, type PointSizeMode } from './point-cloud-uniforms.js';
import type { RelativeToEyeFrame } from '../relative-to-eye.js';
import type { ClipBox, ExtraClipPlane } from '../types.js';

export interface ResolvedSectionPlane {
  normal: [number, number, number];
  distance: number;
  enabled: boolean;
  flipped?: boolean;
}

export type { PointColorMode, PointSizeMode };

/**
 * How to size a splat on screen.
 *   - `fixed-px`        every splat is `pointSize` pixels wide
 *   - `adaptive-world`  splat covers `worldRadius` metres in source space,
 *                       projected each frame (closer → bigger)
 *   - `attenuated`      adaptive but clamped between 1 px and `pointSize`
 *                       so splats stay visible at the far plane and don't
 *                       blow up to half the screen when you nose into the
 *                       cloud — usually the best default for nav.
 */

export interface PointCloudDrawState extends PointCloudEntityFilter {
  /** column-major view-projection matrix (16 floats) */
  viewProj: Float32Array;
  /** Shared RTE camera frame; point paths may not derive another rebase. */
  relativeToEyeFrame: RelativeToEyeFrame;
  /** Section plane resolved by the main render path. */
  sectionPlane?: ResolvedSectionPlane | null;
  /** Main mesh crop box, packed in the same RTE camera frame. */
  clipBox?: ClipBox | null;
  extraPlanes?: readonly ExtraClipPlane[] | null; // beyond sectionPlane (#7545), world-space
  /** Viewport pixels for splat shader clip-space offsets. */
  viewport?: { width: number; height: number };
}

export interface PointCloudRenderOptions {
  /** How to color points each frame. Defaults to 'rgb'. */
  colorMode?: PointColorMode;
  /** RGBA in 0..1, used when colorMode === 'fixed'. */
  fixedColor?: [number, number, number, number];
  /** Splat size in pixels (mode='fixed-px'/'attenuated') or maximum size cap. */
  pointSize?: number;
  /** Splat sizing strategy. Defaults to `attenuated`. */
  sizeMode?: PointSizeMode;
  /** World-space splat radius in metres for adaptive / attenuated modes.
   *  Defaults to 0.02 m which works well for typical 5–20 mm scan spacing. */
  worldRadius?: number;
  /** Render splats as discs instead of squares. Defaults to true. */
  roundShape?: boolean;
  /**
   * Per-LAS-class visibility bitmask covering the full 0..255 code
   * range (#1783). Bit `i % 32` of word `i / 32` set → class `i` is
   * visible. Pass up to 8 u32 words LSB-first (missing words default
   * to all-visible), or a plain `number` for the legacy 32-bit form
   * (classes 32..255 stay visible). Defaults to everything visible.
   * Only affects points carrying classifications; meshes ignore it.
   */
  classMask?: number | ArrayLike<number>;
  /**
   * Stride-cull factor for the splat shader: 1 = render every point,
   * 2 = every other, 4 = every fourth, etc. Used by the section-plane
   * preview path so dragging a slider over a 100M-point scan stays
   * responsive — UI flips this to e.g. 4 on drag start and back to 1
   * on drag end. Default 1.
   */
  previewStride?: number;
  /**
   * BIM↔scan deviation heatmap range. `centerOffset` shifts the
   * "white" point off zero (handy when a scan has a global offset
   * from the model); `halfRange` is the metres mapped to ±1 on the
   * blue→white→red ramp. Defaults to (0, 0.05) → ±5cm.
   * Only consulted when `colorMode === 'deviation'`.
   */
  deviationRange?: { centerOffset: number; halfRange: number };
}

export interface PointCloudAssetHandle {
  readonly id: number;
}

/**
 * `PointCloudRenderOptions` with every field present and `classMask`
 * normalized to the 8-word uniform layout.
 */
export type ResolvedPointCloudRenderOptions =
  Omit<Required<PointCloudRenderOptions>, 'classMask'> & { classMask: Uint32Array };

/** Create initial point-cloud render options with all defaults resolved. */
export function createDefaultPointCloudRenderOptions(): ResolvedPointCloudRenderOptions {
  return {
    colorMode: 'rgb',
    fixedColor: [1, 1, 1, 1],
    pointSize: 4,
    sizeMode: 'attenuated',
    worldRadius: 0.02,
    roundShape: true,
    classMask: normalizeClassMask(undefined),
    previewStride: 1,
    deviationRange: { centerOffset: 0, halfRange: 0.05 },
  };
}

/** Apply partial point-cloud render option updates, sanitizing stride and deviation range. */
export function applyPointCloudRenderOptions(
  target: ResolvedPointCloudRenderOptions,
  opts: PointCloudRenderOptions,
): void {
  if (opts.colorMode !== undefined) target.colorMode = opts.colorMode;
  if (opts.fixedColor !== undefined) target.fixedColor = opts.fixedColor;
  if (opts.pointSize !== undefined) target.pointSize = opts.pointSize;
  if (opts.sizeMode !== undefined) target.sizeMode = opts.sizeMode;
  if (opts.worldRadius !== undefined) target.worldRadius = opts.worldRadius;
  if (opts.roundShape !== undefined) target.roundShape = opts.roundShape;
  if (opts.classMask !== undefined) target.classMask = normalizeClassMask(opts.classMask);
  if (opts.previewStride !== undefined) {
    // Clamp to a sane positive integer — stride 0 would divide by
    // zero in the shader's modulo. >256 is silly but harmless.
    const s = Math.max(1, Math.min(256, Math.floor(opts.previewStride) || 1));
    target.previewStride = s;
  }
  if (opts.deviationRange !== undefined) {
    const r = opts.deviationRange;
    target.deviationRange = {
      centerOffset: Number.isFinite(r.centerOffset) ? r.centerOffset : 0,
      // halfRange = 0 would divide by zero in the shader; clamp to
      // a tiny positive value so dragging the slider to the floor
      // doesn't NaN the colour.
      halfRange: Number.isFinite(r.halfRange) && r.halfRange > 0 ? r.halfRange : 1e-6,
    };
  }
}

/** Snapshot resolved options so callers cannot mutate the stored classMask in place. */
export function clonePointCloudRenderOptions(
  options: ResolvedPointCloudRenderOptions,
): Readonly<ResolvedPointCloudRenderOptions> {
  return { ...options, classMask: options.classMask.slice() };
}

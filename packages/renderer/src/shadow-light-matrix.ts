/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Sun shadow-map light matrix (issue #2670, Phase 2).
 *
 * Builds the orthographic light-view-projection the sun shadow depth pass
 * renders occluders through. A directional sun is an orthographic camera:
 * the frustum is a box whose axis is the (negated) sun direction, and whose
 * cross-section must cover everything that can cast into the view.
 *
 * Fitting policy: the light frame is anchored on the model centre, so its
 * texel grid is fixed for a given sun. The lateral (x/y) window is the whole
 * model AABB, or — given `focusCorners` (the camera frustum, maintainer
 * constraint #1 on #2670) — the frustum's light-space rectangle clipped to the
 * model's, rounded up to the model extent over a power of two and snapped to
 * whole texels. A camera move therefore keeps the same map until it crosses a
 * zoom level; it no longer refits (and re-rasterises thin occluders on a new
 * grid) on every pause of an orbit.
 *
 * The DEPTH range is deliberately NOT fitted to the focus alone: an occluder
 * BEHIND the visible region along the sun axis (a roof over the room you are
 * looking at) still has to be in the map to cast into it, so the near plane is
 * pushed back to enclose the whole model along the light direction while the
 * lateral (x/y) extent stays fitted to the focus.
 *
 * Everything here is pure and framework-free so it can be unit-tested without
 * a GPU; the depth pass (`shadow-pass.ts`) consumes {@link SunLightFit}.
 */

import type { Mat4, Vec3 } from './types.js';
import { MathUtils } from './math.js';

export interface SunLightFitParams {
  /**
   * Unit vector TOWARD the sun in viewer/world space (Y-up), matching the
   * shading path's `env.sunDirection` convention. Normalized defensively; a
   * non-finite or zero vector falls back to straight-down sun (Y-up).
   */
  sunDirection: readonly [number, number, number];
  /** World-space model AABB min corner. */
  boundsMin: readonly [number, number, number];
  /** World-space model AABB max corner. */
  boundsMax: readonly [number, number, number];
  /**
   * Corners of the camera frustum (unclamped), world space. When provided the
   * lateral fit tightens to their light-space rectangle intersected with the
   * model's, quantized to power-of-two steps of the whole-model extent (see
   * {@link fitSunLightMatrix}). Ignored when shorter than 4.
   */
  focusCorners?: readonly Vec3[];
  /**
   * Shadow-map side in texels. With a focus fit, the map centre snaps to whole
   * texels of this resolution so a camera move cannot re-rasterise occluders
   * on a shifted grid. Default 2048.
   */
  resolution?: number;
  /**
   * Fractional slack added around the fitted lateral extent so a PCF/normal
   * -offset kernel near the map edge still has neighbours to sample. Default
   * 0.05 (5%). Clamped to [0, 1].
   */
  lateralPadding?: number;
}

export interface SunLightFit {
  /** Column-major light view-projection (`ortho * lightView`), reverse-Z. */
  lightViewProj: Mat4;
  /** Light view matrix on its own (world → light view space). */
  lightView: Mat4;
  /** Fitted ortho half-width in world units (light-space x). */
  orthoHalfWidth: number;
  /** Fitted ortho half-height in world units (light-space y). */
  orthoHalfHeight: number;
  /** Near→far depth span along the sun axis, world units. */
  depthRange: number;
  /** Window centre in its own texels (light-space x, y): whole numbers on a zoomed fit, so the shader can seed per-texel noise on the model-anchored grid. */
  texelCentre: [number, number];
}

const DEFAULT_SUN: Vec3 = { x: 0, y: 1, z: 0 };

/** Deepest power-of-two zoom of the focus fit below the whole-model extent. */
const MAX_FOCUS_LEVEL = 6;

/** A coarse site-wide map must not lift receivers beyond local BIM geometry. */
export const MAX_SHADOW_NORMAL_BIAS_METRES = 0.25;
/** Receiver depth bias cap in metres, before the shader's slope and kernel factors. */
export const MAX_SHADOW_DEPTH_BIAS_METRES = 0.03;

/**
 * Scales normal bias with the shadow-map texel at ordinary resolutions while
 * bounding the coarse whole-site fallback in real-world metres.
 */
export function resolveShadowNormalBiasMetres(texelWorld: number, pcfRadius: number): number {
  if (!Number.isFinite(texelWorld) || !Number.isFinite(pcfRadius)) return 0;
  return Math.min(Math.max(texelWorld, 0) * (2 + Math.max(pcfRadius, 0)), MAX_SHADOW_NORMAL_BIAS_METRES);
}

/**
 * World size of one shadow-map texel. The map is square but the fitted
 * light-space rectangle need not be, so the larger side sets the texel: sizing
 * bias and kernel from the width alone under-biased a tall fit.
 */
export function shadowTexelWorld(fit: Pick<SunLightFit, 'orthoHalfWidth' | 'orthoHalfHeight'>, resolution: number): number {
  return (2 * Math.max(fit.orthoHalfWidth, fit.orthoHalfHeight)) / Math.max(resolution, 1);
}

/**
 * Receiver depth bias per unit of slope × kernel width, in reverse-Z clip
 * units: half a texel of world depth over the map's depth span, capped at
 * MAX_SHADOW_DEPTH_BIAS_METRES. Tracking the texel keeps a zoomed fit free of
 * acne without detaching contact shadows; the cap keeps a coarse site-wide map
 * (half-metre texels) from lifting flat receivers above metre-high casters,
 * since the shader multiplies it by slope (at least 1) and the kernel.
 */
export function shadowReceiverDepthBias(texelWorld: number, depthRange: number): number {
  if (!(texelWorld > 0) || !(depthRange > 0) || !Number.isFinite(texelWorld / depthRange)) return 0;
  return Math.min(texelWorld * 0.5, MAX_SHADOW_DEPTH_BIAS_METRES) / depthRange;
}

/** Unit sun direction, falling back to straight down-up for unusable input. */
function resolveSun(dir: readonly [number, number, number]): Vec3 {
  const x = dir[0], y = dir[1], z = dir[2];
  const lenSq = x * x + y * y + z * z;
  // Finiteness matters as much as length (#2489): an Infinity component makes
  // the length Infinity and the divide below NaN, so guard both ends.
  if (!(lenSq > 1e-12 && lenSq < Infinity)) return DEFAULT_SUN;
  const inv = 1 / Math.sqrt(lenSq);
  return { x: x * inv, y: y * inv, z: z * inv };
}

/** The eight corners of an axis-aligned box. */
function aabbCorners(
  min: readonly [number, number, number],
  max: readonly [number, number, number],
): Vec3[] {
  const corners: Vec3[] = [];
  for (let i = 0; i < 8; i++) {
    corners.push({
      x: (i & 1) ? max[0] : min[0],
      y: (i & 2) ? max[1] : min[1],
      z: (i & 4) ? max[2] : min[2],
    });
  }
  return corners;
}

interface Rect { minX: number; maxX: number; minY: number; maxY: number }

/** Light-space x/y bounding rectangle of `points` under the view matrix `m`. */
function lightRect(m: Float32Array, points: readonly Vec3[]): Rect {
  const r: Rect = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (const p of points) {
    const x = m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12];
    const y = m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13];
    if (x < r.minX) r.minX = x;
    if (x > r.maxX) r.maxX = x;
    if (y < r.minY) r.minY = y;
    if (y > r.maxY) r.maxY = y;
  }
  return r;
}

/**
 * Lateral rectangle of the map. Without a focus, the whole model's (camera
 * independent). With one, the focus rectangle clipped to the model's: a
 * rectangle intersection, so — unlike clamping frustum corners to the box one
 * axis at a time — it never drops a visible receiver. Its size is then rounded
 * UP to the model extent over a power of two and its centre snapped to whole
 * texels, so orbiting re-uses the same map until the view crosses a zoom
 * level, instead of refitting (and re-rasterising thin occluders on a new
 * grid) on every camera move.
 */
function lateralRect(model: Rect, focus: Rect | null, pad: number, resolution: number): Rect {
  const padRect = (r: Rect): Rect => {
    const hw = Math.max((r.maxX - r.minX) * 0.5, 1e-4) * (1 + pad);
    const hh = Math.max((r.maxY - r.minY) * 0.5, 1e-4) * (1 + pad);
    const cx = (r.minX + r.maxX) * 0.5, cy = (r.minY + r.maxY) * 0.5;
    return { minX: cx - hw, maxX: cx + hw, minY: cy - hh, maxY: cy + hh };
  };
  if (!focus) return padRect(model);
  const clipped: Rect = {
    minX: Math.max(focus.minX, model.minX), maxX: Math.min(focus.maxX, model.maxX),
    minY: Math.max(focus.minY, model.minY), maxY: Math.min(focus.maxY, model.maxY),
  };
  if (!(clipped.maxX > clipped.minX && clipped.maxY > clipped.minY)) return padRect(model);
  const full = Math.max(model.maxX - model.minX, model.maxY - model.minY);
  const need = Math.max(clipped.maxX - clipped.minX, clipped.maxY - clipped.minY);
  // Snapping the centre moves the window up to half a texel, so the window
  // (one texel = its width / resolution) keeps two texels of slack over the
  // focus whatever the padding.
  const slack = 1 - 2 / Math.max(resolution, 4);
  const level = need > 0 && full > 0
    ? Math.min(MAX_FOCUS_LEVEL, Math.max(0, Math.floor(Math.log2((full * slack) / need))))
    : 0;
  if (level === 0) return padRect(model);
  const half = (full / 2 ** level) * 0.5 * (1 + pad);
  const texel = (2 * half) / Math.max(resolution, 1);
  const cx = Math.round(((clipped.minX + clipped.maxX) * 0.5) / texel) * texel;
  const cy = Math.round(((clipped.minY + clipped.maxY) * 0.5) / texel) * texel;
  return { minX: cx - half, maxX: cx + half, minY: cy - half, maxY: cy + half };
}

/** Centre (`twiceCentre` / 2) in texels of a window `width` wide; snapped to a whole number within rounding. */
function texelUnits(twiceCentre: number, width: number, resolution: number): number {
  const t = width > 0 ? (twiceCentre * 0.5 * resolution) / width : 0;
  return Math.abs(t - Math.round(t)) < 1e-6 ? Math.round(t) : t;
}

/**
 * Fit the sun's orthographic shadow frustum. Pure; see the file header for the
 * fitting policy. The returned matrix maps world space straight to the shadow
 * map's clip space (reverse-Z, depth 1 at near → 0 at far), so the depth pass
 * uses it exactly where the main pass uses the camera `viewProj`.
 *
 * The light view is anchored on the MODEL centre, never the focus, so the
 * light-space frame (and therefore the texel grid) is fixed for a given sun:
 * only the lateral window moves, in whole-texel steps.
 */
export function fitSunLightMatrix(params: SunLightFitParams): SunLightFit {
  const sun = resolveSun(params.sunDirection);
  const modelCorners = aabbCorners(params.boundsMin, params.boundsMax);

  const center: Vec3 = {
    x: (params.boundsMin[0] + params.boundsMax[0]) * 0.5,
    y: (params.boundsMin[1] + params.boundsMax[1]) * 0.5,
    z: (params.boundsMin[2] + params.boundsMax[2]) * 0.5,
  };

  // Light view: eye one unit up-sun of the centre, looking down the sun axis
  // (forward = -sun). The eye offset only shifts light-space z uniformly; near
  // /far below are derived from the transformed points, so its magnitude is
  // immaterial. A world-Y up hint, swapped to world-Z when the sun is
  // near-vertical, keeps the basis well-conditioned; viewBasis substitutes its
  // own hint if this is still parallel, so the result is always finite.
  const eye: Vec3 = { x: center.x + sun.x, y: center.y + sun.y, z: center.z + sun.z };
  const upHint: Vec3 = Math.abs(sun.y) > 0.99 ? { x: 0, y: 0, z: 1 } : { x: 0, y: 1, z: 0 };
  const lightView = MathUtils.lookAt(eye, center, upHint);
  const lv = lightView.m;

  const pad = Math.min(Math.max(params.lateralPadding ?? 0.05, 0), 1);
  const focus = params.focusCorners && params.focusCorners.length >= 4
    ? lightRect(lv, params.focusCorners)
    : null;
  const res = params.resolution ?? 2048;
  const rect = lateralRect(lightRect(lv, modelCorners), focus, pad, res);

  // Depth (z) extent from the WHOLE model, so occluders behind the focus still
  // cast into it. In lookAt view space the camera looks down -Z, so scene
  // points have negative z and their distance from the eye is -z.
  let minZ = Infinity, maxZ = -Infinity;
  for (const p of modelCorners) {
    const vz = lv[2] * p.x + lv[6] * p.y + lv[10] * p.z + lv[14];
    if (vz < minZ) minZ = vz;
    if (vz > maxZ) maxZ = vz;
  }

  // Distances along the view direction: the nearest point (largest z) sets
  // `near`, the farthest (smallest z) sets `far`. `near` is NOT clamped to 0 —
  // geometry up-sun of the centre is behind the eye (negative near), and
  // clamping would push those occluders out of the depth range. A small
  // epsilon pads both ends against precision and a flat model.
  const zEps = Math.max((maxZ - minZ) * 1e-3, 1e-3);
  const near = -maxZ - zEps;
  const far = -minZ + zEps;

  const ortho = MathUtils.orthographicReverseZ(rect.minX, rect.maxX, rect.minY, rect.maxY, near, far);
  const lightViewProj = MathUtils.multiply(ortho, lightView);

  return {
    lightViewProj,
    lightView,
    orthoHalfWidth: (rect.maxX - rect.minX) * 0.5,
    orthoHalfHeight: (rect.maxY - rect.minY) * 0.5,
    depthRange: far - near,
    texelCentre: [texelUnits(rect.minX + rect.maxX, rect.maxX - rect.minX, res), texelUnits(rect.minY + rect.maxY, rect.maxY - rect.minY, res)],
  };
}

export interface CameraFrustumParams {
  /** Camera eye (world). */
  eye: Vec3;
  /** Unit view direction (eye → target). */
  forward: Vec3;
  /** Unit screen-right. */
  right: Vec3;
  /** Unit screen-up. */
  up: Vec3;
  /** Vertical FOV in radians (perspective). */
  fovY: number;
  /** Viewport width / height. */
  aspect: number;
  /** Orthographic projection? Then `orthoHalfHeight` sizes the frustum. */
  ortho: boolean;
  /** Half-height of the ortho view volume, world units (ortho only). */
  orthoHalfHeight: number;
  boundsMin: readonly [number, number, number];
  boundsMax: readonly [number, number, number];
  /** Lateral expansion so a caster just off-screen still reaches the map. */
  margin?: number;
  /** Lens shift the projection applies, in NDC (`Camera.getActiveLensShift()`, #8688). */
  lensShift?: { x: number; y: number };
}

/**
 * Eight corners of the camera frustum between the nearest and farthest model
 * depth along the view axis — the region the camera can actually see
 * (maintainer constraint #1 on #2670). Passing these to
 * {@link fitSunLightMatrix} as `focusCorners` concentrates the shadow map on
 * visible geometry instead of a site-scale model's whole footprint.
 *
 * The corners are NOT clamped to the model box: clamping each corner one axis
 * at a time does not clip the frustum, and the hull of clamped corners can
 * miss visible parts of the box (those receivers then fell outside the map and
 * rendered lit). The fit intersects the frustum's light-space rectangle with
 * the model's instead, which is always conservative.
 *
 * Built from the camera BASIS at finite near/far distances, so it never
 * depends on a reverse-Z / infinite-far plane. Returns `null` when the model is
 * entirely behind the camera (no usable focus — the caller falls back to a
 * whole-bounds fit).
 */
export function cameraFrustumFocusCorners(p: CameraFrustumParams): Vec3[] | null {
  const corners = aabbCorners(p.boundsMin, p.boundsMax);
  // Depth span of the model along the view axis, relative to the eye.
  let nearD = Infinity;
  let farD = -Infinity;
  for (const c of corners) {
    const d = (c.x - p.eye.x) * p.forward.x + (c.y - p.eye.y) * p.forward.y + (c.z - p.eye.z) * p.forward.z;
    if (d < nearD) nearD = d;
    if (d > farD) farD = d;
  }
  if (!(farD > 1e-3)) return null; // model behind the camera
  nearD = Math.max(nearD, 0.01);

  const margin = Math.min(Math.max(p.margin ?? 0.15, 0), 2);
  // A lens shift moves the visible window by `-shift` half-extents (#8688).
  const shiftX = p.lensShift?.x ?? 0;
  const shiftY = p.lensShift?.y ?? 0;
  const half = (d: number): { w: number; h: number; cx: number; cy: number } => {
    const h0 = p.ortho ? p.orthoHalfHeight : d * Math.tan(p.fovY / 2);
    const h = h0 * (1 + margin);
    return { w: h * p.aspect, h, cx: -shiftX * h0 * p.aspect, cy: -shiftY * h0 };
  };

  const out: Vec3[] = [];
  for (const d of [nearD, farD]) {
    const { w, h, cx, cy } = half(d);
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        const ox = cx + sx * w, oy = cy + sy * h;
        const x = p.eye.x + p.forward.x * d + p.right.x * ox + p.up.x * oy;
        const y = p.eye.y + p.forward.y * d + p.right.y * ox + p.up.y * oy;
        const z = p.eye.z + p.forward.z * d + p.right.z * ox + p.up.z * oy;
        out.push({ x, y, z });
      }
    }
  }
  return out;
}

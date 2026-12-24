/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared RTE clip-plane / clip-box packing and visibility-flag helpers for
 * `UnboundedTileLayer` (both color and pick passes).
 *
 * `TileFrameUniforms` layout (224 B = 56 floats, fits inside the 256 B WebGPU
 * `minUniformBufferOffsetAlignment` stride with zero extra VRAM):
 *   - floats  0..15 (  0.. 64 B): `rteViewProj: mat4x4<f32>`
 *   - floats 16..19 ( 64.. 80 B): `deltaHigh: vec4<f32>`
 *   - floats 20..23 ( 80.. 96 B): `deltaLow: vec4<f32>`
 *   - u32    24..27 ( 96..112 B): `tileMeta: vec4<u32>`
 *       - `x`: active clip plane count (`0..5`)
 *       - `y`: single `selectedExpressId` (`0` when none)
 *       - `z`: `clipBoxEnabled` (`0` | `1`)
 *       - `w`: reserved (`0`)
 *   - floats 28..47 (112..192 B): `clipPlanes: array<vec4<f32>, 5>`
 *       - each `vec4 = (s*nx, s*ny, s*nz, -s*rtePlaneDistance(d, n, camWorld))`
 *       - fragment discarded iff `dot(eyePos, pl.xyz) + pl.w > 0.0`
 *   - floats 48..51 (192..208 B): `clipBoxMin: vec4<f32>` (`box.min - camWorld`)
 *   - floats 52..55 (208..224 B): `clipBoxMax: vec4<f32>` (`box.max - camWorld`)
 */

import type { ExternalTileClipState } from '../external-tile-layer.js';
import type { WorldPoint } from '../relative-to-eye.js';
import { packRteClipBox, rtePlaneDistance } from '../rte-clip-space.js';

export const UNBOUNDED_UNIFORM_FLOATS = 56;
export const UNBOUNDED_UNIFORM_BYTES = UNBOUNDED_UNIFORM_FLOATS * 4; // 224 B
export const UNBOUNDED_UNIFORM_STRIDE = 256; // WebGPU minUniformBufferOffsetAlignment
const UNBOUNDED_MAX_CLIP_PLANES = 5; // 1 primary + up to 4 extra planes

export const VIS_FLAG_HIDDEN = 1;
export const VIS_FLAG_SELECTED = 2;
export const VIS_FLAG_SECTION_EXEMPT = 4;

/**
 * Pack active primary + extra section planes and clip box relative to `cameraWorld`
 * using canonical f64 RTE subtraction so georeferenced models (>1 km) cut cleanly.
 */
export function packUnboundedClipUniforms(
  clip: ExternalTileClipState | undefined,
  cameraWorld: WorldPoint,
  outF32: Float32Array,
  outU32: Uint32Array,
): { planeCount: number; clipBoxEnabled: boolean } {
  let planeCount = 0;
  const pushPlane = (
    normal: readonly [number, number, number],
    distance: number,
    flipped: boolean,
  ): void => {
    if (planeCount >= UNBOUNDED_MAX_CLIP_PLANES) return;
    const s = flipped ? -1 : 1;
    const rteDist = rtePlaneDistance(distance, normal, cameraWorld);
    const off = 28 + planeCount * 4;
    outF32[off] = normal[0] * s;
    outF32[off + 1] = normal[1] * s;
    outF32[off + 2] = normal[2] * s;
    outF32[off + 3] = -s * rteDist;
    planeCount++;
  };

  if (clip?.sectionPlane) {
    pushPlane(clip.sectionPlane.normal, clip.sectionPlane.distance, clip.sectionPlane.flipped);
  }
  if (clip?.extraPlanes) {
    for (let i = 0; i < clip.extraPlanes.length && planeCount < UNBOUNDED_MAX_CLIP_PLANES; i++) {
      const p = clip.extraPlanes[i]!;
      pushPlane(p.normal, p.distance, p.flipped);
    }
  }
  const clipBoxEnabled = packRteClipBox(clip?.clipBox, cameraWorld, outF32, 48);
  outU32[24] = planeCount >>> 0;
  outU32[26] = clipBoxEnabled ? 1 : 0;
  return { planeCount, clipBoxEnabled };
}

/** Whether anything cuts the model: the clip box, the section plane or a further plane. */
export function isClipActive(clip: ExternalTileClipState | undefined): boolean {
  return Boolean((clip?.clipBox && clip.clipBox.enabled !== false) || clip?.sectionPlane || (clip?.extraPlanes && clip.extraPlanes.length > 0));
}

/** CPU mirror of the WGSL `isClipped(eyePos, sectionExempt)` predicate for unit testing & verification. */
export function isPointClipped(
  eyePos: readonly [number, number, number],
  uniformF32: Float32Array,
  uniformU32: Uint32Array,
  sectionExempt = false,
): boolean {
  if (!sectionExempt) {
    const count = Math.min(uniformU32[24] ?? 0, UNBOUNDED_MAX_CLIP_PLANES);
    for (let i = 0; i < count; i++) {
      const off = 28 + i * 4;
      const d = eyePos[0] * uniformF32[off]!
        + eyePos[1] * uniformF32[off + 1]!
        + eyePos[2] * uniformF32[off + 2]!
        + uniformF32[off + 3]!;
      if (d > 0) return true;
    }
  }
  if ((uniformU32[26] ?? 0) !== 0) {
    for (let a = 0; a < 3; a++) {
      if (eyePos[a]! < uniformF32[48 + a]! || eyePos[a]! > uniformF32[52 + a]!) return true;
    }
  }
  return false;
}

/** Compute per-entity visibility, selection & section-exclusion bitmask. */
export function computeEntityVisFlags(
  expressId: number,
  hiddenIds: ReadonlySet<number> | null,
  isolatedIds: ReadonlySet<number> | null,
  selectedIds: ReadonlySet<number> | null,
  sectionExcludedIds: ReadonlySet<number> | null = null,
): number {
  const hidden = (hiddenIds !== null && hiddenIds.has(expressId))
    || (isolatedIds !== null && !isolatedIds.has(expressId));
  let flags = hidden ? VIS_FLAG_HIDDEN : 0;
  if (!hidden && selectedIds !== null && selectedIds.has(expressId)) {
    flags |= VIS_FLAG_SELECTED;
  }
  if (sectionExcludedIds !== null && sectionExcludedIds.has(expressId)) {
    flags |= VIS_FLAG_SECTION_EXEMPT;
  }
  return flags;
}

/** Structural set equality with O(1) reference and size fast paths. */
function setsEqual(
  a: ReadonlySet<number> | null,
  b: ReadonlySet<number> | null,
): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (a.size !== b.size) return false;
  for (const v of a) {
    if (!b.has(v)) return false;
  }
  return true;
}

export interface VisibilityFilterState {
  hiddenIds: ReadonlySet<number> | null;
  isolatedIds: ReadonlySet<number> | null;
  selectedIds: ReadonlySet<number> | null;
  sectionExcludedIds: ReadonlySet<number> | null;
}

export function emptyVisibilityState(): VisibilityFilterState {
  return { hiddenIds: null, isolatedIds: null, selectedIds: null, sectionExcludedIds: null };
}

/** Empty sets count as none, except for isolation: there an empty set shows nothing. */
export function visibilityState(
  hiddenIds?: ReadonlySet<number> | null, isolatedIds?: ReadonlySet<number> | null,
  selectedIds?: ReadonlySet<number> | null, sectionExcludedIds?: ReadonlySet<number> | null,
): VisibilityFilterState {
  return {
    hiddenIds: hiddenIds?.size ? hiddenIds : null, isolatedIds: isolatedIds ?? null,
    selectedIds: selectedIds?.size ? selectedIds : null, sectionExcludedIds: sectionExcludedIds?.size ? sectionExcludedIds : null,
  };
}

export function visibilityStatesEqual(a: VisibilityFilterState, b: VisibilityFilterState): boolean {
  return setsEqual(a.hiddenIds, b.hiddenIds)
    && setsEqual(a.isolatedIds, b.isolatedIds)
    && setsEqual(a.selectedIds, b.selectedIds)
    && setsEqual(a.sectionExcludedIds, b.sectionExcludedIds);
}

export function cloneVisibilityState(v: VisibilityFilterState): VisibilityFilterState {
  return {
    hiddenIds: v.hiddenIds ? new Set(v.hiddenIds) : null,
    isolatedIds: v.isolatedIds ? new Set(v.isolatedIds) : null,
    selectedIds: v.selectedIds ? new Set(v.selectedIds) : null,
    sectionExcludedIds: v.sectionExcludedIds ? new Set(v.sectionExcludedIds) : null,
  };
}

export function unionUnboundedBounds(
  hlodBounds: { min: readonly [number, number, number]; max: readonly [number, number, number] } | null,
  tiles: Iterable<{ boundsMin: readonly [number, number, number]; boundsMax: readonly [number, number, number] }>,
): { min: [number, number, number]; max: [number, number, number] } | null {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const expand = (bMin: readonly [number, number, number], bMax: readonly [number, number, number]) => {
    if (bMax[0] < bMin[0] || bMax[1] < bMin[1] || bMax[2] < bMin[2]) return;
    if (bMin[0] < minX) minX = bMin[0];
    if (bMin[1] < minY) minY = bMin[1];
    if (bMin[2] < minZ) minZ = bMin[2];
    if (bMax[0] > maxX) maxX = bMax[0];
    if (bMax[1] > maxY) maxY = bMax[1];
    if (bMax[2] > maxZ) maxZ = bMax[2];
  };
  if (hlodBounds) expand(hlodBounds.min, hlodBounds.max);
  for (const t of tiles) expand(t.boundsMin, t.boundsMax);
  return minX <= maxX ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } : null;
}

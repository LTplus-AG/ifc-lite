/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure camera-driven SSE + picture demand tile selector and hint-tile
 * resolver for unbounded streaming sessions.
 */

import type { UnboundedTileMeta } from './tile-codec.js';
import { pictureAxes, pictureShare, seenFrom } from './unbounded-picture-part.js';

export const DEFAULT_MAX_CONCURRENT_DEMAND = 2;
export const DEFAULT_MAX_RESIDENT_TILES = 96;
export const DEFAULT_MIN_DEMAND_SSE = 12;
const BEHIND_CAMERA_PENALTY = 0.25;
/** What a tile counts that is well outside the picture. Never 0: it is kept, or loaded, while there is room. */
const OUTSIDE_PICTURE_WEIGHT = 0.1;
/**
 * The weight falls to that over this many picture heights beyond the edge, about 6 degrees. So a tile at the edge does
 * not drop at once when the camera turns a little, and what a turn shows first comes first. A wider margin costs
 * memory that the picture itself needs.
 */
const PICTURE_MARGIN = 0.12;
/** A loaded tile counts this much more, so that two that matter about the same do not take turns while the camera moves slowly. */
const LOADED_BONUS = 1.3;

/** What the picture shows around the view direction. */
export interface DemandLens {
  readonly up: readonly [number, number, number];
  readonly fovY: number;
  /** Width by height. */
  readonly aspect: number;
  /** Half the height of the picture in metres, in an orthographic view only. */
  readonly orthoHalfHeight?: number;
}

export interface DemandSelectionInput {
  tiles: readonly UnboundedTileMeta[];
  eye: readonly [number, number, number];
  /** Optional forward view vector in Y-up world space (normalized internally) to prioritize in-view tiles. */
  forward?: readonly [number, number, number] | null;
  /** With this, tiles outside the picture count less, not only those behind the camera. Needs `forward`. */
  lens?: DemandLens;
  vpH: number;
  residentTiles: number;
  inFlightCount: number;
  /** Tiles to leave out. */
  hasTile: (tileId: number) => boolean;
  /** Tiles that take part and are on the GPU already. They count a little more, with a `lens` only. */
  isLoaded?: (tileId: number) => boolean;
  isInFlight: (tileId: number) => boolean;
  maxConcurrent?: number;
  maxResidentTiles?: number;
  minSse?: number;
}

function isFiniteVec3(v: readonly [number, number, number]): boolean {
  return Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);
}

/**
 * How much a sphere counts by where it is: 1 if any of it is in the picture, less the farther it is outside.
 * `undefined` when lens and direction give no picture.
 */
export function pictureWeight(forward: readonly [number, number, number], lens: DemandLens | undefined) {
  const axes = pictureAxes(forward, lens);
  if (!axes || !lens) return undefined;
  const [fx, fy, fz] = forward, [rx, ry, rz] = axes.right, [vx, vy, vz] = axes.up, { tanX, tanY } = axes;
  const half = axes.half ?? 0, ortho = axes.half !== undefined;
  const slantY = Math.hypot(1, tanY), slantX = Math.hypot(1, tanX);
  return (dx: number, dy: number, dz: number, dist: number, radius: number): number => {
    const ahead = dx * fx + dy * fy + dz * fz;
    const across = Math.abs(dx * rx + dy * ry + dz * rz), along = Math.abs(dx * vx + dy * vy + dz * vz);
    const beyond = ortho
      ? Math.max(along - half, across - half * lens.aspect) - radius
      : Math.max(-ahead, (along - ahead * tanY) / slantY, (across - ahead * tanX) / slantX) - radius;
    if (!(beyond > 0)) return 1;
    const heights = beyond / (2 * (ortho ? half : tanY * dist));
    return Math.max(OUTSIDE_PICTURE_WEIGHT, 1 - (1 - OUTSIDE_PICTURE_WEIGHT) * heights / PICTURE_MARGIN);
  };
}

/**
 * Select the next batch of non-resident, non-in-flight tiles to refine, ordered
 * by view-weighted screen-space error descending. With a `lens`, every tile in the picture comes before
 * those outside it, and counts by the part of it that is there.
 */
export function selectDemandTiles(input: DemandSelectionInput): UnboundedTileMeta[] {
  const maxConcurrent = input.maxConcurrent ?? DEFAULT_MAX_CONCURRENT_DEMAND;
  const maxResident = input.maxResidentTiles ?? DEFAULT_MAX_RESIDENT_TILES;
  const minSse = input.minSse ?? DEFAULT_MIN_DEMAND_SSE;
  if (
    !Number.isFinite(maxConcurrent) || !Number.isFinite(maxResident) || !Number.isFinite(minSse)
    || !Number.isFinite(input.vpH) || input.vpH <= 0
    || !Number.isFinite(input.residentTiles) || !Number.isFinite(input.inFlightCount)
    || !isFiniteVec3(input.eye)
  ) {
    return [];
  }
  const inFlight = Math.max(0, input.inFlightCount);
  const resident = Math.max(0, input.residentTiles);
  const budget = Math.floor(Math.min(
    maxConcurrent - inFlight,
    maxResident - resident - inFlight,
  ));
  if (budget <= 0 || input.tiles.length === 0) return [];

  let fx = 0, fy = 0, fz = 0;
  let hasFwd = false;
  if (input.forward && isFiniteVec3(input.forward)) {
    const fLen = Math.hypot(input.forward[0], input.forward[1], input.forward[2]);
    if (fLen > 1e-6) {
      fx = input.forward[0] / fLen;
      fy = input.forward[1] / fLen;
      fz = input.forward[2] / fLen;
      hasFwd = true;
    }
  }

  const weight = hasFwd ? pictureWeight([fx, fy, fz], input.lens) : undefined;
  const inPicture = weight && pictureShare([fx, fy, fz], input.lens);
  // For a loaded tile the picture is a little wider, so that it does not take turns with one at the other edge.
  const aroundPicture = weight && input.isLoaded && pictureShare([fx, fy, fz], input.lens, PICTURE_MARGIN);
  const candidates: Array<{ tile: UnboundedTileMeta; score: number; shown: boolean }> = [];
  for (let i = 0; i < input.tiles.length; i++) {
    const t = input.tiles[i]!;
    if (input.hasTile(t.tileId) || input.isInFlight(t.tileId)) continue;
    if (!isFiniteVec3(t.min) || !isFiniteVec3(t.max)) continue;
    const seen = seenFrom(input.eye, t), [dx, dy, dz] = seen.middle, { radius } = seen;
    const dist = Math.max(1, Math.hypot(dx, dy, dz));
    let score = (radius / dist) * input.vpH, shown = false;
    if (score < minSse) continue;

    // Deprioritize tiles clearly behind the camera unless the camera is close
    // enough to the tile sphere that orbiting could immediately expose it.
    if (weight) {
      const loaded = !!input.isLoaded?.(t.tileId), share = (loaded ? aroundPicture : inPicture)?.(seen);
      // The square root, because `score` is a length in the picture and the share tells how much area is left of it.
      if (share !== undefined) { score *= Math.sqrt(share); shown = true; } else score *= weight(dx, dy, dz, dist, radius);
      if (loaded) score *= LOADED_BONUS;
    } else if (hasFwd && dist > radius * 2) {
      const cosAngle = (dx * fx + dy * fy + dz * fz) / dist;
      if (cosAngle < -0.15) score *= BEHIND_CAMERA_PENALTY;
    }
    candidates.push({ tile: t, score, shown });
  }

  candidates.sort((a, b) => Number(b.shown) - Number(a.shown) || b.score - a.score || a.tile.tileId - b.tile.tileId);
  const out: UnboundedTileMeta[] = [];
  const take = Math.min(budget, candidates.length);
  for (let i = 0; i < take; i++) out.push(candidates[i]!.tile);
  return out;
}

/**
 * Pick a hint tile whose `sampleProductId` best matches `expressId` (exact match
 * first, then nearest sample ID). Callers combine this fast hint with
 * `OpfsStorageController.findTileForProduct` for exact `tile_products.sst` resolution.
 */
export function pickTargetTileForEntity(
  tiles: readonly UnboundedTileMeta[],
  expressId: number,
): UnboundedTileMeta | null {
  if (tiles.length === 0) return null;
  if (!Number.isInteger(expressId) || expressId < 0 || expressId > 0xffffffff) return null;
  const uid = expressId >>> 0;
  let best = tiles[0]!;
  let bestDiff = Math.abs((best.sampleProductId >>> 0) - uid);
  for (let i = 1; i < tiles.length; i++) {
    const t = tiles[i]!;
    const diff = Math.abs((t.sampleProductId >>> 0) - uid);
    if (diff < bestDiff) {
      best = t;
      bestDiff = diff;
      if (diff === 0) break;
    }
  }
  return best;
}

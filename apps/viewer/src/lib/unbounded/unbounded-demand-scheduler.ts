/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure camera-driven SSE + view-direction demand tile selector and hint-tile
 * resolver for unbounded streaming sessions.
 */

import type { UnboundedTileMeta } from './tile-codec.js';

export const DEFAULT_MAX_CONCURRENT_DEMAND = 2;
export const DEFAULT_MAX_RESIDENT_TILES = 96;
export const DEFAULT_MIN_DEMAND_SSE = 12;
const BEHIND_CAMERA_PENALTY = 0.25;

export interface DemandSelectionInput {
  tiles: readonly UnboundedTileMeta[];
  eye: readonly [number, number, number];
  /** Optional forward view vector in Y-up world space (normalized internally) to prioritize in-view tiles. */
  forward?: readonly [number, number, number] | null;
  vpH: number;
  residentTiles: number;
  inFlightCount: number;
  hasTile: (tileId: number) => boolean;
  isInFlight: (tileId: number) => boolean;
  maxConcurrent?: number;
  maxResidentTiles?: number;
  minSse?: number;
}

function isFiniteVec3(v: readonly [number, number, number]): boolean {
  return Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);
}

/**
 * Select the next batch of non-resident, non-in-flight tiles to refine, ordered
 * by view-weighted screen-space error descending.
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

  const [ex, ey, ez] = input.eye;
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

  const candidates: Array<{ tile: UnboundedTileMeta; score: number }> = [];
  for (let i = 0; i < input.tiles.length; i++) {
    const t = input.tiles[i]!;
    if (input.hasTile(t.tileId) || input.isInFlight(t.tileId)) continue;
    if (!isFiniteVec3(t.min) || !isFiniteVec3(t.max)) continue;
    const cx = (t.min[0] + t.max[0]) * 0.5;
    const cy = (t.min[1] + t.max[1]) * 0.5;
    const cz = (t.min[2] + t.max[2]) * 0.5;
    const radius = Math.max(2, Math.hypot(t.max[0] - cx, t.max[1] - cy, t.max[2] - cz));
    const dx = cx - ex;
    const dy = cy - ey;
    const dz = cz - ez;
    const dist = Math.max(1, Math.hypot(dx, dy, dz));
    let score = (radius / dist) * input.vpH;
    if (score < minSse) continue;

    // Deprioritize tiles clearly behind the camera unless the camera is close
    // enough to the tile sphere that orbiting could immediately expose it.
    if (hasFwd && dist > radius * 2) {
      const cosAngle = (dx * fx + dy * fy + dz * fz) / dist;
      if (cosAngle < -0.15) score *= BEHIND_CAMERA_PENALTY;
    }
    candidates.push({ tile: t, score });
  }

  candidates.sort((a, b) => b.score - a.score || a.tile.tileId - b.tile.tileId);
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

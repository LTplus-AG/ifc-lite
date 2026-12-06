/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared in-memory cache for terrain elevation lookups. Kept in its own
 * zero-dependency module so store slices (`cesiumSlice`) can clear the cache
 * without statically pulling `terrain-elevation` / `reproject` / `proj4` into
 * the boot bundle.
 */

export type TerrainElevationSource =
  | 'globe.getHeight'
  | 'scene.sampleHeight'
  | 'scene.sampleHeightMostDetailed'
  | 'open-meteo';

export type TerrainHeightReference = 'ellipsoidal' | 'visual-surface' | 'orthometric';

export interface TerrainElevationSample {
  height: number;
  source: TerrainElevationSource;
  reference: TerrainHeightReference;
  cacheNamespace: string;
  fromCache: boolean;
}

export const terrainElevationCache = new Map<string, TerrainElevationSample>();

/**
 * Clear the session terrain cache. Call when switching terrain providers,
 * data sources, or whenever a stale cached value would be misleading.
 */
export function clearTerrainElevationCache(): void {
  terrainElevationCache.clear();
}

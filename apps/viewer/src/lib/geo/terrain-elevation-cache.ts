/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Zero-dep terrain elevation cache shared with store slices (`cesiumSlice`). */

export type TerrainElevationSource = 'globe.getHeight' | 'scene.sampleHeight' | 'scene.sampleHeightMostDetailed' | 'open-meteo';
export type TerrainHeightReference = 'ellipsoidal' | 'visual-surface' | 'orthometric';

export interface TerrainElevationSample {
  height: number;
  source: TerrainElevationSource;
  reference: TerrainHeightReference;
  cacheNamespace: string;
  fromCache: boolean;
}

export const terrainElevationCache = new Map<string, TerrainElevationSample>();

export function clearTerrainElevationCache(): void {
  terrainElevationCache.clear();
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The ground height the viewer suggests and saves: always from the open terrain tiles the Site panel
 * loads, never from what the 3D view shows, whose surface can include roofs and trees.
 *
 * The height is orthometric (above sea level) in the terrain source's own height system. Nothing here
 * converts it; `groundInModelFrame` does the one geoid step an ellipsoidal model needs.
 */

import { readTerrainHeight, type TerrainHeight } from '@ifc-lite/site-context';
import type { LatLon } from '@ifc-lite/geo/proj4';
import { isFeatureEnabled } from '../features/index.js';
import { decodeTerrainTile } from '../site-context/terrain-tile-decode';

export type GroundHeight =
  | ({ ok: true } & TerrainHeight)
  | { ok: false; reason: 'no-data' | 'unavailable' | 'disabled' };

const TIMEOUT_MS = 8000;
// No land lies outside this band; a value beyond it is a damaged tile.
const MIN_HEIGHT = -1000, MAX_HEIGHT = 9000;
const found = new Map<string, GroundHeight>();

/** Never rejects. A cancelled read reports `unavailable`; the caller that cancelled drops it. */
export async function queryGroundHeight({ lat, lon }: LatLon, signal?: AbortSignal): Promise<GroundHeight> {
  if (!isFeatureEnabled('privacy.third-party')) return { ok: false, reason: 'disabled' };
  const key = `${lat.toFixed(6)},${lon.toFixed(6)}`;
  const known = found.get(key);
  if (known) return known;
  try {
    const terrain = await readTerrainHeight({ lat, lon, decodeTile: decodeTerrainTile, timeoutMs: TIMEOUT_MS, ...(signal ? { signal } : {}) });
    if (!terrain || !(terrain.height > MIN_HEIGHT && terrain.height < MAX_HEIGHT)) return { ok: false, reason: 'no-data' };
    const ground: GroundHeight = { ok: true, ...terrain };
    found.set(key, ground);
    return ground;
  } catch (error) {
    if (!signal?.aborted) console.warn('[ground-height] terrain could not be read:', error);
    return { ok: false, reason: 'unavailable' };
  }
}

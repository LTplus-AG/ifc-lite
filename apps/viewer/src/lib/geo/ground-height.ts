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

import type { TerrainHeight } from '@ifc-lite/site-context';
import type { LatLon } from '@ifc-lite/geo/proj4';
import { isFeatureEnabled } from '../features/index.js';
import { decodeTerrainTile } from '../site-context/terrain-tile-decode';

export type GroundHeight =
  | ({ ok: true } & TerrainHeight)
  | { ok: false; reason: 'no-data' | 'unavailable' | 'disabled' };

/** How long a ground height may take before it counts as unavailable. */
export const GROUND_HEIGHT_TIMEOUT_MS = 8000;
const found = new Map<string, GroundHeight>();

/** Never rejects. A cancelled read reports `unavailable`; the caller that cancelled drops it. */
export async function queryGroundHeight({ lat, lon }: LatLon, signal?: AbortSignal): Promise<GroundHeight> {
  if (!isFeatureEnabled('privacy.third-party')) return { ok: false, reason: 'disabled' };
  // Rounding can put a supported point and one outside coverage in the same entry.
  const key = `${lat},${lon}`;
  const known = found.get(key);
  if (known) return known;
  try {
    const { readTerrainHeight } = await import('@ifc-lite/site-context');
    const terrain = await readTerrainHeight({ lat, lon, decodeTile: decodeTerrainTile, timeoutMs: GROUND_HEIGHT_TIMEOUT_MS, ...(signal ? { signal } : {}) });
    if (!terrain) return { ok: false, reason: 'no-data' };
    const ground: GroundHeight = { ok: true, ...terrain };
    found.set(key, ground);
    return ground;
  } catch (error) {
    if (!signal?.aborted) console.warn('[ground-height] terrain could not be read:', error);
    return { ok: false, reason: 'unavailable' };
  }
}

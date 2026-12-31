/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The surface model that building heights are measured on, where there is one that belongs to the loaded terrain. */

import { ENGLAND_TERRAIN_DATASET_ID, loadEnglandSurface, type FootprintMassingOptions, type MeasuredSurface } from '@ifc-lite/site-context';
import type { TerrainGroundGrid } from './terrainGroundGrid';

/** Whether the source leaves the height of a building open, by the rule that the massing uses. */
function lacksHeight(model: unknown): boolean {
  const { features } = model as { features?: Array<{ attributes?: { source_height?: unknown; source_min_height?: unknown } }> };
  return Array.isArray(features) && features.some(({ attributes: { source_height: height, source_min_height: base } = {} }) =>
    !(typeof height === 'number' && height > (typeof base === 'number' ? base : 0)));
}

/**
 * Only for estimated massing on the Environment Agency's own terrain, and only when a height is
 * missing: nothing is requested otherwise. `unavailable` says why there is no surface, and the
 * heights are then estimated as they are everywhere else.
 */
export async function surfaceForFootprints(
  model: unknown,
  mode: FootprintMassingOptions['mode'],
  targetCrs: string,
  ground: TerrainGroundGrid | undefined,
  { signal, fetch }: { signal?: AbortSignal; fetch?: (url: string, init?: RequestInit) => Promise<Response> },
): Promise<{ surface?: MeasuredSurface; unavailable?: string }> {
  if (mode !== 'estimated' || targetCrs !== 'EPSG:27700' || ground?.verticalCrs !== 'EPSG:5701'
    || ground.sourceDatasetId !== ENGLAND_TERRAIN_DATASET_ID || !lacksHeight(model)) return {};
  // The samples of the terrain lie half a metre off whole metres. Placing the terrain leaves a tiny
  // error, which must not ask for one more row than the terrain has.
  const [west, south, east, north] = [ground.minE, ground.minN, ground.maxE, ground.maxN].map(value => Math.round(value * 10) / 10);
  try {
    return { surface: await loadEnglandSurface({
      bounds: [west, south, east, north],
      ...(signal ? { signal } : {}),
      ...(fetch ? { fetch: (input, init) => fetch(String(input), init) } : {}),
    }) };
  } catch (error) {
    if (signal?.aborted) throw signal.reason ?? error;
    return { unavailable: error instanceof Error ? error.message : String(error) };
  }
}

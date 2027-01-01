/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { runContextWorker } from './runContextWorker';
import type { TerrainGroundGrid } from './terrainGroundGrid';

export type FootprintMassingMode = 'planar' | 'source-heights' | 'estimated';
export const REGIONAL_AREA_PROVIDERS = ['nyc-3dep', 'ign-france', 'berlin-lod2', 'berlin-dgm1', 'montreal-lod2', 'montreal-mnt', 'helsinki', 'england-cog', 'pdok-ahn', 'bev-als', 'bev-als-trieste', 'bev-als-vienna', 'vienna-blocks', 'vienna-blocks-trieste'] as const;
export type RegionalAreaProvider = typeof REGIONAL_AREA_PROVIDERS[number];
export interface RegionalAreaRequest {
  provider: RegionalAreaProvider;
  layer: 'terrain' | 'buildings';
  bounds: [number, number, number, number];
}
export type RegionalContextRequest =
  | { provider: 'prepared-footprints'; bounds: [number, number, number, number]; targetCrs: string; massing?: FootprintMassingMode; groundGrid?: TerrainGroundGrid }
  | RegionalAreaRequest
  | { provider: '3dbag-area'; bounds: [number, number, number, number]; requireAll?: true }
  | { provider: '3dbag'; bagId: string }
  | { provider: 'basemap' }
  | { provider: 'copernicus-pilot'; bounds: [number, number, number, number] };
export type RegionalContextReply = { ok: true; name: string; bytes: ArrayBuffer } | { ok: false; error: string };

/** Prepare a finite source in its owned worker; the caller admits the returned file through loadFile. */
export function prepareRegionalContextFile(request: RegionalContextRequest, signal: AbortSignal): Promise<File> {
  return runContextWorker<RegionalContextRequest, RegionalContextReply, File>({
    request, signal, inputBytes: 0,
    createWorker: () => new Worker(new URL('./regionalContext.worker.ts', import.meta.url), { type: 'module' }),
    readReply: reply => {
      if (!reply.ok) throw new Error(reply.error);
      return new File([reply.bytes], reply.name, { type: 'model/gltf-binary' });
    },
    errorMessage: 'Regional context worker failed', cancelMessage: 'Regional context preparation cancelled',
  });
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextBounds } from '../catalog/types.js';
import type { TerrainGrid } from '../terrain-mesh.js';
import { FRANCE_WMS } from './france-catalog.js';

export function franceTerrainWindow([west, south, east, north]: ContextBounds) {
  const resolution = Math.max(2, Math.ceil(Math.max(east - west, north - south) / 255));
  const width = Math.ceil((east - west) / resolution) + 1;
  const height = Math.ceil((north - south) / resolution) + 1;
  const origin = { x: (west + east - (width - 1) * resolution) / 2,
    y: (south + north + (height - 1) * resolution) / 2 };
  const extent: ContextBounds = [origin.x, origin.y - (height - 1) * resolution,
    origin.x + (width - 1) * resolution, origin.y];
  const half = resolution / 2;
  // WMS bounds are pixel edges. Expand half a pixel to place grid nodes at centres.
  const edges = [extent[0] - half, extent[1] - half, extent[2] + half, extent[3] + half];
  const params = new URLSearchParams({ SERVICE: 'WMS', VERSION: '1.3.0', REQUEST: 'GetMap',
    LAYERS: 'ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES', STYLES: '', CRS: 'EPSG:2154',
    BBOX: edges.join(','), WIDTH: String(width), HEIGHT: String(height), FORMAT: 'image/x-bil;bits=32' });
  const url = `${FRANCE_WMS}?${params}`;
  return { url, extent, origin, width, height, resolution };
}

export function decodeFranceTerrain(bytes: Uint8Array, window: ReturnType<typeof franceTerrainWindow>): TerrainGrid {
  const { origin, resolution, width, height } = window;
  if (bytes.byteLength !== width * height * 4) throw new Error('RGE ALTI response does not match the requested Float32 BIL dimensions');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const values = new Float32Array(width * height);
  for (let i = 0; i < values.length; i++) {
    const z = view.getFloat32(i * 4, true);
    values[i] = z >= -500 && z <= 6000 ? z : NaN;
  }
  return { origin, resolution, width, height, values };
}

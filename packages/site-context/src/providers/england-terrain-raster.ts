/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { EnglandTerrainBounds } from './england-terrain.js';

export class EnglandRasterError extends Error {}

const FLOAT32_MIN = -3.4028234663852886e38;

export async function decodeEnglandTerrainRaster(bytes: ArrayBuffer, edges: EnglandTerrainBounds, signal: AbortSignal) {
  const { fromArrayBuffer } = await import('geotiff');
  signal.throwIfAborted();
  const tiff = await fromArrayBuffer(bytes, signal);
  const image = await tiff.getImage();
  const keys = image.getGeoKeys();
  const dir = image.getFileDirectory();
  const [west, south, east, north] = edges;
  const width = image.getWidth(), height = image.getHeight();
  const [dx, dy] = image.getResolution();
  const tiepoints = await image.getTiePoints();
  const predictor = await dir.loadValue('Predictor');

  if (keys?.ProjectedCSTypeGeoKey !== 27700 || (keys.GTRasterTypeGeoKey ?? 1) !== 1
    || (keys.VerticalCSTypeGeoKey != null && keys.VerticalCSTypeGeoKey !== 5701)
    || dir.hasTag('ModelTransformation') || dx !== 1 || dy !== -1
    || width !== east - west || height !== north - south
    || tiepoints.length !== 1 || tiepoints[0].i !== 0 || tiepoints[0].j !== 0
    || tiepoints[0].x !== west || tiepoints[0].y !== north
    || image.getSamplesPerPixel() !== 1 || image.getBitsPerSample() !== 32 || image.getSampleFormat() !== 3
    || (dir.getValue('Compression') ?? 1) !== 1 || (predictor ?? 1) !== 1) {
    throw new EnglandRasterError('Expected an aligned, uncompressed BNG 1 m Float32 DTM window');
  }

  // Include padded tiles/strips in the decode ceiling. Uncompressed is intentional:
  // TIFF chunk lengths cannot expand into arbitrarily large allocations.
  const blockWidth = image.getTileWidth(), blockHeight = image.getTileHeight();
  const decodedBytes = Math.ceil(width / blockWidth) * Math.ceil(height / blockHeight) * blockWidth * blockHeight * 4;
  if (!Number.isSafeInteger(decodedBytes) || decodedBytes <= 0 || decodedBytes > 8 * 1024 * 1024) {
    throw new EnglandRasterError('DTM block layout exceeds the decode budget');
  }

  const elevations = await image.readRasters({ samples: [0], interleave: true, signal });
  const nodataValue = image.getGDALNoData();
  const nodata = new Uint8Array(width * height);
  let missingSamples = 0;
  if (!(elevations instanceof Float32Array) || elevations.length !== nodata.length) {
    throw new EnglandRasterError('Unexpected DTM sample layout');
  }
  for (let i = 0; i < elevations.length; i += 1) {
    const value = elevations[i];
    if (!Number.isFinite(value) || value === FLOAT32_MIN || (nodataValue !== null && value === Math.fround(nodataValue))) {
      elevations[i] = Number.NaN;
      nodata[i] = 1;
      missingSamples += 1;
    }
  }
  signal.throwIfAborted();
  return { width, height, elevations, nodata, missingSamples, decodedBytes };
}

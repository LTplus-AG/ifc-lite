/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { HelsinkiBounds } from './terrain.js';

export async function decodeHelsinkiRaster(
  bytes: ArrayBuffer, extent: HelsinkiBounds, width: number, height: number, signal: AbortSignal,
) {
  signal.throwIfAborted();
  const { fromArrayBuffer } = await import('geotiff');
  const tiff = await fromArrayBuffer(bytes, signal);
  const image = await tiff.getImage();
  const tags = image.getFileDirectory();
  const geo = image.getGeoKeys();
  const tileWidth = image.getTileWidth();
  const tileHeight = image.getTileHeight();
  const tileCount = Math.ceil(width / tileWidth) * Math.ceil(height / tileHeight);
  if (image.getWidth() !== width || image.getHeight() !== height || image.getSamplesPerPixel() !== 1
    || tags.getValue('Compression') !== 1 || tags.getValue('BitsPerSample')?.[0] !== 32
    || tags.getValue('SampleFormat')?.[0] !== 3 || geo?.ProjectedCSTypeGeoKey !== 3879
    || geo.GTRasterTypeGeoKey !== 1 || (geo.VerticalCSTypeGeoKey != null && geo.VerticalCSTypeGeoKey !== 3900)
    || !Number.isSafeInteger(tileWidth) || !Number.isSafeInteger(tileHeight) || tileWidth < 1 || tileHeight < 1
    || tileCount > 256 || tileCount * tileWidth * tileHeight * 4 > 8 * 1024 * 1024) return null;

  const matrix = tags.getValue('ModelTransformation');
  if (!matrix || matrix.length !== 16 || [1, 2, 4, 6].some(index => matrix[index] !== 0)) return null;
  const dx = (extent[2] - extent[0]) / width;
  const dy = (extent[1] - extent[3]) / height;
  const expected = [dx, dy, extent[0], extent[3]];
  if ([matrix[0], matrix[5], matrix[3], matrix[7]].some((value, index) => Math.abs(value - expected[index]) > 1e-6 || !Number.isFinite(value))) return null;
  const missing = image.getGDALNoData();
  if (missing !== -32767) return null;

  const elevations = await image.readRasters({ interleave: true, signal });
  if (!(elevations instanceof Float32Array) || elevations.length !== width * height) return null;
  const nodata = Uint8Array.from(elevations, value => Number(!Number.isFinite(value) || value === missing));
  const origin: [number, number] = [extent[0] + dx / 2, extent[3] + dy / 2];
  const spacing: [number, number] = [dx, dy];
  return { elevations, nodata, origin, spacing };
}

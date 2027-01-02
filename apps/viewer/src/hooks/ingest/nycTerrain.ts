/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { BudgetedFetcher } from '@ifc-lite/tiles3d';
import { nycTerrainWindow, USGS_IMAGE_SERVER } from '@/lib/site-context/nyc-terrain';
import { SITE_CONTEXT_RADII } from '@/lib/site-context/site-context-radii';
import { nycCovers } from '@/lib/site-context/nyc-coverage';
import { geographicBox, projectedBox, requestCell, type RequestBox } from '@/lib/site-context/request-boxes';
import type { NativeGrid } from './nativeTerrainContextDecode';

type Window = NonNullable<ReturnType<typeof nycTerrainWindow>>;
const NAVD88 = 'North American Vertical Datum of 1988 (NAVD 88)';
const TIMEOUT = 45_000;
const MAX_RASTERS = 32;

async function read(path: 'query' | 'exportImage', params: URLSearchParams, signal: AbortSignal) {
  const client = new BudgetedFetcher({
    maxRequests: 1, maxBytes: path === 'query' ? 32_768 : 327_680, timeoutMs: TIMEOUT, signal,
    fetch: async (url, init) => {
      signal.throwIfAborted();
      const response = await fetch(url, {
        signal: init.signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store',
      });
      const mime = path === 'query' ? 'application/json' : 'image/tiff';
      if (response.status !== 200 || !response.body || response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== mime) {
        await response.body?.cancel();
        throw new Error('USGS did not return the requested data.');
      }
      return response;
    },
  });
  return client.get(`${USGS_IMAGE_SERVER}/${path}?${params}`);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The TIFF declares only horizontal coordinates. Qualify every contributing primary
 * raster in this exact footprint, then lock the export to just those object IDs. */
async function rasterIds(edges: RequestBox, signal: AbortSignal) {
  const bytes = await read('query', new URLSearchParams({
    f: 'json', geometry: edges.join(','), geometryType: 'esriGeometryEnvelope', inSR: '32618',
    spatialRel: 'esriSpatialRelIntersects', where: 'Category=1 AND LowPS=1',
    outFields: 'OBJECTID,Category,ProductName,VerticalDatum,LowPS,Best',
    returnGeometry: 'false', resultRecordCount: String(MAX_RASTERS + 1),
  }), signal);
  const data: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (!record(data) || data.error || data.exceededTransferLimit || data.objectIdFieldName !== 'OBJECTID'
    || !Array.isArray(data.features) || !data.features.length || data.features.length > MAX_RASTERS) {
    throw new Error('Incomplete 3DEP catalogue.');
  }
  const ranks = new Map<number, number>();
  for (const feature of data.features) {
    const a = record(feature) && feature.attributes;
    if (!record(a) || a.Category !== 1 || a.LowPS !== 1 || a.ProductName !== 'USGS_3DEP' || a.VerticalDatum !== NAVD88
      || typeof a.OBJECTID !== 'number' || !Number.isSafeInteger(a.OBJECTID) || a.OBJECTID <= 0 || ranks.has(a.OBJECTID)
      || typeof a.Best !== 'number' || !Number.isFinite(a.Best)) throw new Error('Unqualified 3DEP raster.');
    ranks.set(a.OBJECTID, a.Best);
  }
  // Match the service's ascending Best order, breaking ties deterministically.
  return [...ranks.keys()].sort((a, b) => ranks.get(a)! - ranks.get(b)! || a - b);
}

// Accept only the service's single classic TIFF directory. Limit field sizes before
// parsing, and refuse extra images (including validity masks we cannot honour).
function checkDirectory(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start = view.getUint32(4, true);
  const count = view.getUint16(start, true);
  if (view.getUint32(0, true) !== 0x002a4949 || start !== 8 || count > 32
    || view.getUint32(start + 2 + count * 12, true) !== 0) throw new Error('Unexpected TIFF layout.');
  for (let i = 0; i < count; i++) {
    const entry = start + 2 + i * 12;
    const tag = view.getUint16(entry, true);
    if (view.getUint32(entry + 4, true) > 4096 || tag === 330
      || (tag === 34735 && view.getUint16(entry + 2, true) !== 3)) throw new Error('Unexpected TIFF field.');
  }
}

async function decode(bytes: Uint8Array, { edges, width, height, step }: Window, signal: AbortSignal): Promise<NativeGrid> {
  checkDirectory(bytes);
  const { fromArrayBuffer } = await import('geotiff');
  const image = await (await fromArrayBuffer(bytes.slice().buffer, signal)).getImage();
  const tags = image.getFileDirectory();
  const geo = image.getGeoKeys();
  const [dx, dy] = image.getResolution();
  const ties = await image.getTiePoints();
  const [tie] = ties;
  if (image.getWidth() !== width || image.getHeight() !== height || image.getSamplesPerPixel() !== 1
    || image.getSampleFormat() !== 3 || image.getBitsPerSample() !== 32 || tags.getValue('Compression') !== 1
    || tags.getValue('PhotometricInterpretation') !== 1 || (await tags.loadValue('Orientation') ?? 1) !== 1
    || (await tags.loadValue('Predictor') ?? 1) !== 1 || tags.hasTag('ModelTransformation')
    || tags.hasTag('StripOffsets') || geo?.GTModelTypeGeoKey !== 1 || geo.ProjectedCSTypeGeoKey !== 32618 || geo.GTRasterTypeGeoKey !== 1 || geo.ProjLinearUnitsGeoKey !== 9001
    || (geo.VerticalDatumGeoKey != null && geo.VerticalDatumGeoKey !== 5103)
    || (geo.VerticalCSTypeGeoKey != null && geo.VerticalCSTypeGeoKey !== 5703)
    || (geo.VerticalUnitsGeoKey != null && geo.VerticalUnitsGeoKey !== 9001)
    || ties.length !== 1 || tie.i !== 0 || tie.j !== 0 || tie.x !== edges[0] || tie.y !== edges[3]
    || dx !== step || dy !== -step || image.getTileWidth() !== 128 || image.getTileHeight() !== 128) {
    throw new Error('Unexpected 3DEP grid.');
  }
  const offsets = await tags.loadValue('TileOffsets');
  const sizes = await tags.loadValue('TileByteCounts');
  const tiles = Math.ceil(width / 128) * Math.ceil(height / 128);
  if (!offsets || !sizes || offsets.length !== tiles || sizes.length !== tiles) throw new Error('Missing terrain blocks.');
  for (let i = 0; i < tiles; i++) {
    if (!Number.isSafeInteger(offsets[i]) || offsets[i] < 8 || sizes[i] !== 128 * 128 * 4 || offsets[i] + sizes[i] > bytes.length
      || (i && offsets[i] < offsets[i - 1] + sizes[i - 1])) throw new Error('Invalid terrain block.');
  }
  const missing = image.getGDALNoData();
  const elevations = await image.readRasters({ interleave: true, signal });
  // Reject the entire layer on gaps or implausible NYC heights. Never fill a void with sea level.
  if (!(elevations instanceof Float32Array) || elevations.length !== width * height
    || elevations.some(z => !Number.isFinite(z) || z === missing || z < -50 || z > 200)) throw new Error('Incomplete terrain.');
  return {
    width, height, origin: [edges[0] + dx / 2, edges[3] + dy / 2], spacing: [dx, dy],
    elevations, nodata: new Uint8Array(elevations.length),
  };
}

/** The regional worker is terminated on cancellation. Both responses share a deadline. */
export async function readNycTerrain(bounds: RequestBox) {
  const window = nycTerrainWindow(bounds);
  if (!window) throw new Error('Outside New York City terrain coverage.');
  // Even a hand-written descriptor must reproduce a planner box. The centre of
  // the projected rectangle stays inside the original privacy cell at every radius.
  const cell = requestCell(window.lon, window.lat);
  const [cellWest] = await projectedBox(cell, 0, 'EPSG:32618');
  const radius = SITE_CONTEXT_RADII.find(r => cellWest - bounds[0] === r);
  if (!radius || !nycCovers(geographicBox(cell, radius))) throw new Error('Invalid NYC terrain extent.');
  const expected = await projectedBox(cell, radius, 'EPSG:32618');
  if (bounds.some((value, i) => value !== expected[i])) throw new Error('Invalid NYC terrain extent.');
  const { edges, width, height, step } = window;
  const signal = AbortSignal.timeout(TIMEOUT);
  try {
    const lockRasterIds = await rasterIds(edges, signal);
    const bytes = await read('exportImage', new URLSearchParams({
      bbox: edges.join(','), bboxSR: '32618', imageSR: '32618', size: `${width},${height}`,
      adjustAspectRatio: 'false', format: 'tiff', pixelType: 'F32', interpolation: 'RSP_BilinearInterpolation',
      renderingRule: JSON.stringify({ rasterFunction: 'None' }),
      mosaicRule: JSON.stringify({ mosaicMethod: 'esriMosaicLockRaster', lockRasterIds, mosaicOperation: 'MT_FIRST' }),
      f: 'image',
    }), signal);
    const grid = await decode(bytes, window, signal);
    signal.throwIfAborted();
    return { grid, provenance: {
      sourceUrl: USGS_IMAGE_SERVER, lockRasterIds, verticalDatum: NAVD88, sampleSpacingMetres: step,
      interpolation: 'bilinear', bytes: bytes.length,
    } };
  } catch (cause) {
    // Do not expose request URLs, coordinates or service response text in the panel.
    throw new Error('USGS 3DEP could not supply a complete New York City terrain grid with verified NAVD88 heights.', { cause });
  }
}

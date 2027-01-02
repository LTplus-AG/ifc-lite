/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { openCog } from '@ifc-lite/geodata-ch';
import type { ContextBounds, ContextDatasetDescriptor } from '../catalog/types.js';
import type { ContextSnapshot, ContextSnapshotLayer } from '../snapshot-types.js';
import { countMissing, shareOf } from '../terrain-gaps.js';
import { buildTerrainMeshes, sampleTerrain, type TerrainGrid } from '../terrain-mesh.js';
import { HEIGHT_GRID_ACCURACY, HEIGHT_GRID_CREDIT, HEIGHT_GRID_URL, WIENER_NULL, loadHeightGrid, type AustrianHeights } from './austria-heights.js';
import { elevationRangeClient } from './elevation-range.js';
import { lzwBlocks } from './lzw-blocks.js';

const ROOT = 'https://data.bev.gv.at/download/ALS/DTM/20250915/';
const PRODUCT = 'https://www.bev.gv.at/Services/Produkte/Digitales-Gelaendehoehenmodell/ALS-Hoehenraster.html';
const ADAPTER = 'bev-als-dtm-cog-v1';
/** Side of a published file in EPSG:3035 metres. A file is up to 8 GB, so only byte ranges of it are ever read. */
const TILE = 50_000;
/** The files of the series, `N/E` of their south-west corners in units of 50 km. Nothing else is asked for. */
const TILES: ReadonlySet<string> = new Set(([
  [51, 93, 93], [52, 86, 95], [53, 85, 96], [54, 85, 96], [55, 90, 97], [56, 90, 96], [57, 92, 96],
] as const).flatMap(([n, first, last]) => Array.from({ length: last - first + 1 }, (_, i) => `${n}/${first + i}`)));
/** The panel's largest radius around a grid cell. */
const MAX_SIDE = 1200;
/** At most this many samples per side, plus the last one: 1 m up to 400 m, then the overviews of 2 m and 4 m. */
const MAX_INTERVALS = 400;
const BLOCK = 512;
const TIMEOUT = 30_000;
const BUDGET = { maxRequests: 48, maxBytes: 12 * 1024 * 1024, maxDecodedBytes: 16 * 1024 * 1024, maxSamples: (MAX_INTERVALS + 4) ** 2 };
/** Austrian ground lies between 114 m and 3,798 m. The files also hold a few heights far below that, which are no ground. */
const HEIGHTS = [90, 3900] as const;

/** Austria in bands of latitude, from Natural Earth 1:10m (public domain), widened by 1 to 3 km. */
const AUSTRIAN_BANDS: ContextBounds[] = [
  [12.65, 46.34, 15.55, 46.66], [9.84, 46.64, 11.17, 46.96], [12.10, 46.64, 16.26, 46.96], [9.51, 46.94, 16.53, 47.26],
  [9.50, 47.24, 16.71, 47.56], [9.70, 47.54, 9.84, 47.86], [10.39, 47.54, 10.68, 47.86], [11.55, 47.54, 17.10, 47.86],
  [12.71, 47.84, 17.17, 48.16], [12.77, 48.14, 17.02, 48.46], [13.41, 48.44, 16.98, 48.76], [13.78, 48.74, 13.90, 49.06],
  [14.76, 48.74, 16.09, 49.06], [16.37, 48.74, 16.68, 49.06],
];

export interface AustriaTerrainOptions {
  /** West/south/east/north in EPSG:3035 metres, at most 1,200 m per side. */
  bounds: readonly [west: number, south: number, east: number, north: number];
  /** The height system to return: as published (the default), or converted to Trieste heights or Wiener Null. */
  heights?: AustrianHeights;
  signal?: AbortSignal;
  fetch?: typeof globalThis.fetch;
}

/**
 * The 2025 series. Heights are EVRF2000 Austria (EPSG:9274). The series of 2021 uses another height
 * system (EPSG:5778), so a newer series may only replace this one after its height system was checked.
 */
export const AUSTRIA_TERRAIN_DATASET: ContextDatasetDescriptor = {
  providerId: 'bev', datasetId: 'als-dtm-1m', adapterId: ADAPTER, adapterRevision: '1',
  sourceRevision: 'als-dtm-20250915', release: '2025-09-15', layers: ['terrain'],
  coverage: { bounds: AUSTRIAN_BANDS, confidence: 'hint' },
  status: 'supported', health: 'unknown', requiredCapabilities: [ADAPTER],
  frame: { crs: 'EPSG:3035', verticalCrs: 'EPSG:9274', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
  attribution: [{ datasetId: 'als-dtm-1m', text: 'Bundesamt für Eich- und Vermessungswesen (BEV), ALS DTM 15.09.2025', licence: 'CC BY 4.0', termsUrl: PRODUCT,
    restrictions: ['Name the BEV, link the licence https://creativecommons.org/licenses/by/4.0/ and state changes: the terrain is cropped, sampled at 1 to 4 m and drawn as a surface.'],
    termsVerifiedOn: '2026-12-22' }],
  policyId: 'cc-by-4.0', rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' },
  endpoint: { urls: [ROOT], hosts: ['data.bev.gv.at'], credentialScope: null },
  quality: { geometry: '1 m bare-earth DTM in EVRF2000 Austria heights, about 0.5 m accurate, less in high mountains', placement: 'declared', acquiredOn: null },
  priority: 15, expectedWork: 2,
};

const HEIGHT_NAMES = { 'EPSG:5778': 'Trieste heights', 'EPSG:8881': 'Wiener Null' } as const;
const converted = (heights: keyof typeof HEIGHT_NAMES, id: string, bounds: ContextBounds[]): ContextDatasetDescriptor => ({
  ...AUSTRIA_TERRAIN_DATASET, datasetId: `als-dtm-1m-${id}`, adapterId: `${ADAPTER}-${id}`, requiredCapabilities: [`${ADAPTER}-${id}`],
  coverage: { bounds, confidence: 'hint' }, frame: { ...AUSTRIA_TERRAIN_DATASET.frame, verticalCrs: heights },
  attribution: [...AUSTRIA_TERRAIN_DATASET.attribution, HEIGHT_GRID_CREDIT],
  quality: { ...AUSTRIA_TERRAIN_DATASET.quality, geometry: `1 m bare-earth DTM, about 0.5 m accurate, less in high mountains; heights converted to ${HEIGHT_NAMES[heights]} within ${HEIGHT_GRID_ACCURACY * 100} cm` },
});

/** The same terrain in each height system Austrian projects use, the everyday ones first. Wiener Null is only used in Vienna. */
export const AUSTRIA_TERRAIN_DATASETS: readonly ContextDatasetDescriptor[] = [
  converted('EPSG:5778', 'trieste', AUSTRIAN_BANDS),
  converted('EPSG:8881', 'vienna', [[16.18, 48.11, 16.59, 48.33]]),
  AUSTRIA_TERRAIN_DATASET,
];

/**
 * One axis of one resolution level, over all files as if they were one raster. Sample `i` of file `k` has the
 * number `k * count + i`. A file covers 50,001 m, half a metre more than its 50 km on either side, so that the
 * first and last 1 m sample lie on its edges and are also in its neighbours; the last one is not counted here.
 * An overview divides the same 50,001 m by its own number of pixels, which makes its step a little over 2 or 4 m.
 */
function levelAxis(level: number) {
  const count = Math.floor(TILE / 2 ** level);
  const step = (TILE + 1) / (level ? count : TILE + 1);
  return {
    count,
    at: (sample: number) => Math.floor(sample / count) * TILE - 0.5 + (((sample % count) + count) % count + 0.5) * step,
    /** The last sample at or before `position`. */
    before: (position: number) => {
      const file = Math.floor(position / TILE);
      return file * count + Math.min(count - 1, Math.floor((position - file * TILE + 0.5) / step - 0.5 + 1e-9));
    },
  };
}
type LevelAxis = ReturnType<typeof levelAxis>;

interface Mosaic { axis: LevelAxis; col: number; row: number; width: number; height: number; values: Float32Array }
interface FilePin { url: string; etag: string; byteLength: number }
interface Session { signal: AbortSignal; fetch: typeof globalThis.fetch; usage: { requests: number; bytes: number; reservedBytes: number; decodedBytes: number } }

const fileName = (n: number, e: number) => `ALS_DTM_CRS3035RES50000mN${n * TILE}E${e * TILE}.tif`;

async function pinFile(url: string, { signal, fetch, usage }: Session): Promise<FilePin> {
  usage.requests++;
  const { headers } = await fetch(url, { method: 'HEAD', signal });
  const etag = headers.get('etag'), byteLength = Number(headers.get('content-length'));
  if (!etag || !/^"[^"\r\n]+"$/.test(etag) || !Number.isSafeInteger(byteLength) || byteLength < 1024) throw new Error('no file length or version');
  return { url, etag, byteLength };
}

/** Copies what file `n/e` has of the mosaic into it. */
async function readFile(n: number, e: number, level: number, mosaic: Mosaic, session: Session): Promise<FilePin> {
  const { signal, usage } = session;
  const { count } = mosaic.axis;
  const pin = await pinFile(ROOT + fileName(n, e), session);
  const client = elevationRangeClient({ ...pin, id: fileName(n, e) }, BUDGET, (url, init) => session.fetch(url, init), signal, undefined, usage);
  try {
    const tiff = await openCog(client, pin.url, { signal });
    const base = await tiff.getImage(0);
    const image = level ? await tiff.getImage(level) : base;
    const keys = base.getGeoKeys();
    const [dx, dy] = base.getResolution();
    const [x, y] = base.getOrigin();
    const size = level ? count : TILE + 1;
    if (keys?.ProjectedCSTypeGeoKey !== 3035 || (keys.GTRasterTypeGeoKey ?? 1) !== 1
      || (keys.VerticalCSTypeGeoKey != null && keys.VerticalCSTypeGeoKey !== 9274)
      || base.getFileDirectory().hasTag('ModelTransformation') || dx !== 1 || dy !== -1
      || x !== e * TILE - 0.5 || y !== (n + 1) * TILE + 0.5 || base.getWidth() !== TILE + 1 || base.getHeight() !== TILE + 1
      || image.getWidth() !== size || image.getHeight() !== size || image.getTileWidth() !== BLOCK || image.getTileHeight() !== BLOCK
      || image.getSamplesPerPixel() !== 1 || image.getSampleFormat() !== 3 || image.getBitsPerSample() !== 32
      || image.getFileDirectory().getValue('Compression') !== 5) throw new Error('not the published layout');
    // Rows count from the north, so the file row is the negated northing.
    const col0 = e * count, row0 = -(n + 1) * count;
    const window = [Math.max(mosaic.col - col0, 0), Math.max(mosaic.row - row0, 0),
      Math.min(mosaic.col + mosaic.width - col0, count), Math.min(mosaic.row + mosaic.height - row0, count)] satisfies [number, number, number, number];
    const blocks = [0, 1].map(axis => Math.ceil(window[axis + 2] / BLOCK) - Math.floor(window[axis] / BLOCK));
    const decoded = blocks[0] * blocks[1] * BLOCK * BLOCK * 4;
    if (decoded > BUDGET.maxDecodedBytes - usage.decodedBytes) throw new RangeError('more blocks than allowed');
    usage.decodedBytes += decoded;
    const samples = await image.readRasters({ window, interleave: true, samples: [0], signal, pool: await lzwBlocks(BLOCK * BLOCK * 4, 'BEV') });
    const width = window[2] - window[0], height = window[3] - window[1];
    if (!(samples instanceof Float32Array) || samples.length !== width * height) throw new Error('malformed samples');
    for (let row = 0; row < height; row++) {
      const to = (row0 + window[1] + row - mosaic.row) * mosaic.width + col0 + window[0] - mosaic.col;
      for (let col = 0; col < width; col++) {
        const value = samples[row * width + col];
        if (value >= HEIGHTS[0] && value <= HEIGHTS[1]) mosaic.values[to + col] = value;
      }
    }
    return pin;
  } catch (error) {
    // The reader reports a failed range only as a failed request.
    throw client.failure ?? error;
  }
}

/** The samples around the area from every file that has some, and the grid that converts them if one is needed. Every failure has one sentence the panel can show. */
async function readMosaic(level: number, mosaic: Mosaic, files: Array<readonly [n: number, e: number]>, options: AustriaTerrainOptions) {
  const failed = (cause: string) => new Error(`The Austrian terrain (BEV) was not loaded: ${cause}`);
  const deadline = AbortSignal.timeout(TIMEOUT);
  // One file that fails ends the reads of the others.
  const stop = new AbortController();
  const signal = AbortSignal.any([stop.signal, deadline, ...(options.signal ? [options.signal] : [])]);
  const usage = { requests: 0, bytes: 0, reservedBytes: 0, decodedBytes: 0 };
  let cause = '';
  const fetcher: typeof globalThis.fetch = async (url, init) => {
    signal.throwIfAborted();
    // The service lets browsers send `Range` and no other header of their own. The file version is compared in every answer.
    const range = new Headers(init?.headers).get('range');
    let response: Response;
    try {
      response = await (options.fetch ?? globalThis.fetch)(url, { method: init?.method ?? 'GET', ...(range ? { headers: { Range: range } } : {}),
        signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: init?.cache ?? 'no-store' });
    } catch (error) {
      if (!signal.aborted) cause ||= `The BEV could not be reached (${error instanceof Error && error.message ? error.message : String(error)}).`;
      throw error;
    }
    if (response.ok) return response;
    cause ||= `The BEV answered with HTTP ${response.status}.`;
    await response.body?.cancel();
    throw new Error(cause);
  };
  try {
    const session: Session = { signal, fetch: fetcher, usage };
    const { heights = 'EPSG:9274' } = options;
    const [heightGrid, ...pins] = await Promise.all([heights === 'EPSG:9274' ? null : loadHeightGrid(heights, session),
      ...files.map(([n, e]) => readFile(n, e, level, mosaic, session))]);
    signal.throwIfAborted();
    return { heightGrid, pins, usage };
  } catch (error) {
    stop.abort();
    options.signal?.throwIfAborted();
    if (cause) throw failed(cause);
    if (deadline.aborted) throw failed(`The BEV did not answer within ${TIMEOUT / 1000} seconds.`);
    throw failed(`The BEV sent a raster that cannot be used (${error instanceof Error ? error.message : String(error)}).`);
  }
}

/** Heights at whole multiples of `resolution`, linear between the four samples around each. No sample, no height. */
function resample({ axis, col, row, width, values }: Mosaic, grid: Omit<TerrainGrid, 'values'>): Float32Array {
  const weigh = (length: number, start: number, first: number) => Array.from({ length }, (_, i) => {
    const position = start + i * grid.resolution;
    const sample = axis.before(position), from = axis.at(sample);
    const part = (position - from) / (axis.at(sample + 1) - from);
    return { index: sample - first, part: Math.abs(part) < 1e-6 ? 0 : part };
  });
  const cols = weigh(grid.width, grid.origin.x, col), rows = weigh(grid.height, -grid.origin.y, row);
  const mix = (a: number, b: number, part: number) => part ? a + (b - a) * part : a;
  const out = new Float32Array(grid.width * grid.height);
  rows.forEach((r, i) => cols.forEach((c, j) => {
    const at = r.index * width + c.index;
    out[i * grid.width + j] = mix(mix(values[at], values[at + 1], c.part), mix(values[at + width], values[at + width + 1], c.part), r.part);
  }));
  return out;
}

/** Measured bare earth of Austria in EPSG:3035 and metres of the chosen height system, read in byte ranges from the BEV's files. */
export async function loadAustriaTerrain(options: AustriaTerrainOptions): Promise<ContextSnapshot> {
  options.signal?.throwIfAborted();
  const { bounds, heights = 'EPSG:9274' } = options;
  const [west, south, east, north] = bounds;
  if (bounds.length !== 4 || !bounds.every(Number.isFinite) || !(east - west >= 4) || !(north - south >= 4)
    || east - west > MAX_SIDE || north - south > MAX_SIDE) throw new RangeError('Expected an EPSG:3035 area of 4 to 1,200 m per side');
  const dataset = AUSTRIA_TERRAIN_DATASETS.find(({ frame }) => frame.verticalCrs === heights);
  if (!dataset) throw new RangeError('Expected EPSG:5778, EPSG:8881 or EPSG:9274 heights');
  const level = Math.max(0, Math.ceil(Math.log2(Math.max(east - west, north - south) / MAX_INTERVALS)));
  const resolution = 2 ** level;
  const origin = { x: Math.floor(west / resolution) * resolution, y: Math.ceil(north / resolution) * resolution };
  const width = Math.ceil((east - origin.x) / resolution) + 1, height = Math.ceil((origin.y - south) / resolution) + 1;
  const received: [number, number, number, number] = [origin.x, origin.y - (height - 1) * resolution, origin.x + (width - 1) * resolution, origin.y];

  const axis = levelAxis(level);
  const [col, row] = [axis.before(origin.x), axis.before(-origin.y)];
  const mosaic: Mosaic = { axis, col, row, width: axis.before(received[2]) + 2 - col, height: axis.before(-received[1]) + 2 - row, values: new Float32Array() };
  const files: Array<readonly [number, number]> = [];
  for (let r = Math.floor(row / axis.count); r * axis.count < row + mosaic.height; r++) {
    for (let e = Math.floor(col / axis.count); e * axis.count < col + mosaic.width; e++) if (TILES.has(`${-r - 1}/${e}`)) files.push([-r - 1, e]);
  }
  if (!files.length) throw new Error('The Austrian terrain model (BEV) does not cover this area.');
  mosaic.values = new Float32Array(mosaic.width * mosaic.height).fill(NaN);
  const { heightGrid, pins, usage } = await readMosaic(level, mosaic, files, options);

  const grid: TerrainGrid = { origin, resolution, width, height, values: resample(mosaic, { origin, resolution, width, height }) };
  const open = countMissing(grid.values);
  if (heightGrid) {
    const shift = heightGrid.within(received);
    for (let i = 0; i < grid.values.length; i++) {
      grid.values[i] -= shift(origin.x + i % width * resolution, origin.y - Math.floor(i / width) * resolution);
    }
  }
  const missing = countMissing(grid.values), unconverted = missing - open;
  if (unconverted && missing === grid.values.length) throw new Error('The height grid of the BEV has no value for this area, so its terrain cannot be converted.');
  const x = (west + east) / 2, y = (south + north) / 2;
  const centre = sampleTerrain(grid, x, y);
  const reference = Number.isFinite(centre) ? centre : grid.values.find(Number.isFinite) ?? 0;
  const { chunks } = buildTerrainMeshes(grid, reference);
  if (!chunks.length) throw new Error('The Austrian terrain model (BEV) has no ground in this area.');

  const gaps = [
    ...(open ? [{ count: open, message: `${shareOf(open, grid.values.length)} of this area has no ground in the Austrian terrain model (BEV) and stays open, for example land outside Austria.` }] : []),
    ...(unconverted ? [{ count: unconverted, message: `${shareOf(unconverted, grid.values.length)} of this area lies outside the height grid of the BEV and stays open.` }] : []),
  ];
  const reasons = gaps.map(({ message }) => message);
  const conversion = heights === 'EPSG:9274' ? null
    : `The BEV publishes this terrain in EVRF2000 Austria heights (EPSG:9274). They were converted to ${heights} with its height grid, whose stated accuracy is ${HEIGHT_GRID_ACCURACY * 100} cm.`;
  const layer: ContextSnapshotLayer = {
    kind: 'terrain', complete: !missing, attribution: dataset.attribution,
    issues: [
      ...gaps.map(gap => ({ code: 'bev-ground-missing', severity: 'warning' as const, ...gap })),
      ...(conversion ? [{ code: 'bev-heights-converted', severity: 'info' as const, message: conversion }] : []),
    ],
    coverage: { status: missing ? 'partial' : 'complete', requestedExtent: [...bounds], receivedExtent: missing ? null : received, reasons },
    provenance: { samplingMetres: resolution, width, height, missingSamples: missing, requests: usage.requests, rangeBytes: usage.bytes },
    features: chunks.map(chunk => {
      const objectId = `${received.join(',')}:${resolution}:${chunk.row}:${chunk.col}`;
      return { id: `terrain:bev:${objectId}`, sourceId: dataset.datasetId, sourceObjectId: objectId, name: 'BEV bare earth',
        ifcType: 'IfcGeographicElement', origin: chunk.origin, mesh: chunk.mesh, attributes: {}, provenance: { cells: chunk.cells } };
    }),
  };
  return {
    frame: { crs: 'EPSG:3035', verticalCrs: heights, origin: [x, y, reference], axes: 'east-north-up', unit: 'metre' },
    originHeight: Number.isFinite(centre) ? { terrainHeight: centre }
      : { terrainHeight: null, reason: 'The terrain model has no ground at the centre of the area; origin Z is a frame anchor only.' },
    requiredCapabilities: ['source-provenance', 'usage-policy'],
    sources: [{
      id: dataset.datasetId, providerId: dataset.providerId, datasetId: dataset.datasetId, release: dataset.release, frame: dataset.frame, rights: dataset.rights,
      operation: { kind: conversion ? 'converted' : 'identity', accuracyMetres: conversion ? HEIGHT_GRID_ACCURACY : null,
        description: [conversion, heights === 'EPSG:8881' && `Wiener Null is ${WIENER_NULL} m above the zero of the Trieste heights.`, level ? `Heights from the ${resolution} m overview, linear between its samples.` : `Positions${conversion ? '' : ' and heights'} as published at 1 m.`].filter(Boolean).join(' ') },
      provenance: { files: pins.map(pin => ({ ...pin })), ...(heightGrid ? { heightGrid: { url: HEIGHT_GRID_URL, etag: heightGrid.etag } } : {}), adapterRevision: dataset.adapterRevision, sourceRevision: dataset.sourceRevision, retrievedOn: new Date().toISOString() },
    }],
    layers: [layer],
  };
}

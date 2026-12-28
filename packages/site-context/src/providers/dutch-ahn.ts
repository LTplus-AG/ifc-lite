/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { BudgetedFetcher } from '@ifc-lite/tiles3d';
import type { ContextDatasetDescriptor } from '../catalog/types.js';
import type { ContextSnapshot, ContextSnapshotLayer } from '../snapshot-types.js';
import { interpolateTerrainGaps } from '../terrain-gaps.js';
import { buildTerrainMeshes, sampleTerrain, type TerrainGrid } from '../terrain-mesh.js';
import { boundedBlocks } from './bounded-blocks.js';
import { DUTCH_BANDS, type DutchContextBounds } from './dutch-catalog.js';

const ENDPOINT = 'https://service.pdok.nl/rws/ahn/wcs/v1_0';
const COVERAGE = 'dtm_05m';
const ADAPTER = 'pdok-ahn-wcs-v1';
/** What the service covers, in RD New metres. It answers a request that reaches past this with other pixels than asked for. */
const EXTENT = [10_000, 306_250, 280_000, 618_750] as const;
/** The panel's largest radius around a grid cell. */
const MAX_SIDE = 1200;
/** Whole metres per sample are whole groups of 0.5 m source samples, which the service averages without a shift. */
const MAX_INTERVALS = 400;
/** The model has no ground under buildings and on water. Wider gaps than this stay open. */
const MAX_GAP = 100;
/** Read around the area, so that a building on its edge has ground on both sides. */
const MARGIN = 50;
const TIMEOUT = 15_000;
/** Dutch ground lies between -8 m and 322 m NAP. */
const HEIGHTS = [-50, 400] as const;

export interface DutchTerrainOptions {
  /** West/south/east/north in RD New metres, at most 1,200 m per side. */
  bounds: DutchContextBounds;
  signal?: AbortSignal;
  fetch?: typeof globalThis.fetch;
}

/**
 * Neither the address nor the rasters name the AHN version, only the service description. If PDOK moves on,
 * `release`, the credit and the survey years here are wrong; `scripts/live-smoke-netherlands.mjs` checks for that.
 */
export const DUTCH_TERRAIN_DATASET: ContextDatasetDescriptor = {
  providerId: 'pdok', datasetId: 'ahn4-dtm-05m', adapterId: ADAPTER, adapterRevision: '1',
  sourceRevision: 'wcs-v1_0', release: 'AHN4', layers: ['terrain'],
  coverage: { bounds: DUTCH_BANDS, confidence: 'hint' },
  status: 'supported', health: 'unknown', requiredCapabilities: [ADAPTER],
  frame: { crs: 'EPSG:28992', verticalCrs: 'EPSG:5709', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
  attribution: [{ datasetId: 'ahn4-dtm-05m', text: 'Actueel Hoogtebestand Nederland (AHN4) via PDOK', licence: 'CC0-1.0',
    termsUrl: 'https://www.nationaalgeoregister.nl/geonetwork/srv/dut/catalog.search#/metadata/41daef8b-155e-4608-b49c-c87ea45d931c', restrictions: [], termsVerifiedOn: '2026-12-22' }],
  policyId: 'pdok-ahn4-cc0', rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' },
  endpoint: { urls: [ENDPOINT], hosts: ['service.pdok.nl'], credentialScope: null },
  quality: { geometry: '0.5 m bare-earth DTM in NAP, surveyed 2020 to 2022, averaged to 1 to 3 m', placement: 'declared', acquiredOn: null },
  priority: 15, expectedWork: 1,
};

/** The samples of the area, and the part of them, with the margin, that the service has. */
function sampleWindow([west, south, east, north]: DutchContextBounds) {
  const resolution = Math.max(1, Math.ceil(Math.max(east - west, north - south) / MAX_INTERVALS));
  const origin = { x: Math.floor(west), y: Math.ceil(north) };
  const width = Math.ceil((east - origin.x) / resolution) + 1;
  const height = Math.ceil((origin.y - south) / resolution) + 1;
  const margin = Math.ceil(MARGIN / resolution);
  const half = resolution / 2;
  const cols = [Math.max(-margin, Math.ceil((EXTENT[0] + half - origin.x) / resolution)),
    Math.min(width + margin, Math.floor((EXTENT[2] - half - origin.x) / resolution) + 1)];
  const rows = [Math.max(-margin, Math.ceil((origin.y - EXTENT[3] + half) / resolution)),
    Math.min(height + margin, Math.floor((origin.y - EXTENT[1] - half) / resolution) + 1)];
  const read = { col: cols[0], row: rows[0], width: cols[1] - cols[0], height: rows[1] - rows[0] };
  /** Samples are pixel centres, so the pixel edges lie half a sample further out. */
  const edges = [origin.x + cols[0] * resolution - half, origin.y - (rows[1] - 1) * resolution - half,
    origin.x + (cols[1] - 1) * resolution + half, origin.y - rows[0] * resolution + half];
  return { origin, width, height, resolution, read, edges };
}
type SampleWindow = ReturnType<typeof sampleWindow>;

function coverageUrl({ read, edges: [west, south, east, north] }: SampleWindow): string {
  const params = new URLSearchParams({ SERVICE: 'WCS', VERSION: '2.0.1', REQUEST: 'GetCoverage', COVERAGEID: COVERAGE, FORMAT: 'image/tiff' });
  params.append('SUBSET', `x(${west},${east})`);
  params.append('SUBSET', `y(${south},${north})`);
  params.append('SCALESIZE', `x(${read.width}),y(${read.height})`);
  params.append('INTERPOLATION', 'AVERAGE');
  return `${ENDPOINT}?${params}`;
}

async function decodeRaster(bytes: Uint8Array, { read, edges, resolution }: SampleWindow, signal: AbortSignal): Promise<Float32Array> {
  const { fromArrayBuffer } = await import('geotiff');
  const image = await (await fromArrayBuffer(bytes.slice().buffer, signal)).getImage();
  const keys = image.getGeoKeys();
  const [dx, dy] = image.getResolution();
  const [x, y] = image.getOrigin();
  if (image.getWidth() !== read.width || image.getHeight() !== read.height || image.getSamplesPerPixel() !== 1
    || image.getSampleFormat() !== 3 || image.getBitsPerSample() !== 32 || keys?.ProjectedCSTypeGeoKey !== 28992
    || (keys.GTRasterTypeGeoKey ?? 1) !== 1 || (keys.VerticalCSTypeGeoKey != null && keys.VerticalCSTypeGeoKey !== 5709)
    || [dx - resolution, dy + resolution, x - edges[0], y - edges[3]].some(off => !(Math.abs(off) < 1e-3))
    || ![8, 32946].includes(image.getFileDirectory().getValue('Compression') ?? 1)
    || image.getTileWidth() > read.width || image.getTileHeight() > read.height) throw new Error('Not the requested raster');
  const samples = await image.readRasters({ interleave: true, signal,
    pool: await boundedBlocks(image.getTileWidth() * image.getTileHeight() * 4, 'AHN') });
  if (!(samples instanceof Float32Array) || samples.length !== read.width * read.height) throw new Error('Malformed samples');
  return samples.map(value => value >= HEIGHTS[0] && value <= HEIGHTS[1] ? value : NaN);
}

/** One request. Every failure has one sentence the panel can show. */
async function readRaster(window: SampleWindow, url: string, options: DutchTerrainOptions): Promise<Float32Array> {
  const failed = (cause: string) => new Error(`The Dutch terrain (AHN) was not loaded: ${cause}`);
  const deadline = AbortSignal.timeout(TIMEOUT);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  let refused = '';
  const client = new BudgetedFetcher({ maxRequests: 1, maxBytes: window.read.width * window.read.height * 4 + 65_536, timeoutMs: TIMEOUT, signal,
    fetch: async (target, init) => {
      signal.throwIfAborted(); // An abort just before this point has not reached init.signal.
      const response = await (options.fetch ?? globalThis.fetch)(target, { signal: init.signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store' });
      if (!response.ok) refused = `PDOK answered with HTTP ${response.status}.`;
      else if (!/^image\/tiff(?:;|$)/i.test(response.headers.get('content-type') ?? '')) refused = 'PDOK sent something other than a terrain raster.';
      if (refused) {
        await response.body?.cancel();
        throw new Error(refused);
      }
      return response;
    } });
  let bytes: Uint8Array | undefined;
  try {
    bytes = await client.get(url);
    return await decodeRaster(bytes, window, signal);
  } catch (error) {
    options.signal?.throwIfAborted();
    if (deadline.aborted) throw failed(`PDOK did not answer within ${TIMEOUT / 1000} seconds.`);
    if (refused) throw failed(refused);
    const detail = error instanceof Error && error.message ? error.message : String(error);
    throw failed(bytes ? `PDOK sent a raster that cannot be used (${detail}).` : `PDOK could not be reached (${detail}).`);
  }
}

const share = (part: number, whole: number) => part / whole < 0.01 ? 'Less than 1 %' : `${Math.round(100 * part / whole)} %`;
const countMissing = (values: Float32Array) => values.reduce((count, value) => count + Number(!Number.isFinite(value)), 0);

/** Cut the area out of a raster that starts at `read`. Samples the raster does not have stay missing. */
function cutArea(values: Float32Array, { width, height, read, origin, resolution }: SampleWindow): TerrainGrid {
  const area = new Float32Array(width * height).fill(NaN);
  for (let row = Math.max(0, read.row); row < Math.min(height, read.row + read.height); row++) {
    for (let col = Math.max(0, read.col); col < Math.min(width, read.col + read.width); col++) {
      area[row * width + col] = values[(row - read.row) * read.width + col - read.col];
    }
  }
  return { origin, resolution, width, height, values: area };
}

/** Measured bare earth of the Netherlands in RD New and metres NAP, read from PDOK's coverage service. */
export async function loadDutchTerrain(options: DutchTerrainOptions): Promise<ContextSnapshot> {
  options.signal?.throwIfAborted();
  const { bounds } = options;
  const [west, south, east, north] = bounds;
  if (bounds.length !== 4 || !bounds.every(Number.isFinite) || !(east - west >= 4) || !(north - south >= 4)
    || east - west > MAX_SIDE || north - south > MAX_SIDE) throw new RangeError('Expected an RD New area of 4 to 1,200 m per side');
  const window = sampleWindow(bounds);
  const { read, resolution, width, height, origin } = window;
  if (read.width < 2 || read.height < 2) throw new Error('The Dutch terrain model (AHN) does not cover this area.');
  const url = coverageUrl(window);
  const raster = await readRaster(window, url, options);
  options.signal?.throwIfAborted();
  const closed = interpolateTerrainGaps({ values: raster, width: read.width, height: read.height, resolution, origin }, MAX_GAP);
  const measured = cutArea(raster, window);
  const grid = cutArea(closed, window);
  const unmeasured = countMissing(measured.values);
  if (unmeasured === measured.values.length) throw new Error('The Dutch terrain model (AHN) has no ground in this area.');
  const open = countMissing(grid.values);

  const x = (west + east) / 2, y = (south + north) / 2;
  const centre = sampleTerrain(grid, x, y);
  const reference = Number.isFinite(centre) ? centre : grid.values.find(Number.isFinite) ?? 0;
  const { chunks } = buildTerrainMeshes(grid, reference);
  if (!chunks.length) throw new Error('The Dutch terrain model (AHN) has no ground in this area.');

  const dataset = DUTCH_TERRAIN_DATASET;
  const reasons = open ? [`${share(open, grid.values.length)} of this area has no ground in the AHN and stays open, for example wide water or land outside the Netherlands.`] : [];
  const interpolated = unmeasured - open;
  const received: DutchContextBounds = [origin.x, origin.y - (height - 1) * resolution, origin.x + (width - 1) * resolution, origin.y];
  const layer: ContextSnapshotLayer = {
    kind: 'terrain', complete: !open, attribution: dataset.attribution,
    issues: [
      ...reasons.map(message => ({ code: 'ahn-ground-missing', severity: 'warning' as const, message, count: open })),
      ...(interpolated ? [{ code: 'ahn-ground-interpolated', severity: 'warning' as const, count: interpolated,
        message: `${share(interpolated, grid.values.length)} of the ground was not measured, mostly under buildings and on water. It is interpolated between the ground around it, across at most ${MAX_GAP} m.` }] : []),
    ],
    coverage: { status: open ? 'partial' : 'complete', requestedExtent: [...bounds], receivedExtent: open ? null : [...received], reasons },
    provenance: { samplingMetres: resolution, width, height, interpolatedSamples: interpolated, missingSamples: open, maxInterpolatedGapMetres: MAX_GAP },
    features: chunks.map(chunk => {
      const objectId = `${received.join(',')}:${resolution}:${chunk.row}:${chunk.col}`;
      return { id: `terrain:ahn:${objectId}`, sourceId: dataset.datasetId, sourceObjectId: objectId, name: 'AHN bare earth',
        ifcType: 'IfcGeographicElement', origin: chunk.origin, mesh: chunk.mesh, attributes: {}, provenance: { cells: chunk.cells } };
    }),
  };
  return {
    frame: { crs: 'EPSG:28992', verticalCrs: 'EPSG:5709', origin: [x, y, reference], axes: 'east-north-up', unit: 'metre' },
    originHeight: Number.isFinite(sampleTerrain(measured, x, y)) ? { terrainHeight: centre }
      : { terrainHeight: null, reason: 'The AHN has no measured ground at the centre of the area; origin Z is a frame anchor only.' },
    requiredCapabilities: ['source-provenance', 'usage-policy'],
    sources: [{
      id: dataset.datasetId, providerId: dataset.providerId, datasetId: dataset.datasetId, release: dataset.release, frame: dataset.frame, rights: dataset.rights,
      operation: { kind: 'identity', description: `RD New positions and NAP heights as published, averaged from 0.5 m to ${resolution} m by the service.`, accuracyMetres: null },
      provenance: { url, adapterRevision: dataset.adapterRevision, sourceRevision: dataset.sourceRevision, retrievedOn: new Date().toISOString() },
    }],
    layers: [layer],
  };
}

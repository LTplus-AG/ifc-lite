/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The Environment Agency's lidar composites, read in byte ranges: the bare ground, and the surface with buildings and trees. */

import { openCog } from '@ifc-lite/geodata-ch';
import type { ContextDatasetDescriptor } from '../catalog/types.js';
import type { ContextSnapshotSource } from '../snapshot-types.js';
import { boundedBlocks } from './bounded-blocks.js';
import { elevationRangeClient } from './elevation-range.js';
import type { ElevationCogSource } from './elevation-types.js';

/** Pixel edges or a requested AOI in EPSG:27700 metres, west/south/east/north. */
export type EnglandTerrainBounds = readonly [number, number, number, number];

export interface EnglandTerrainOptions {
  bounds: EnglandTerrainBounds;
  signal?: AbortSignal;
  fetch?: typeof globalThis.fetch;
}

type EnglandTerrainGapCode = 'invalid-request' | 'budget-exceeded' | 'outside-source' | 'no-data'
  | 'unavailable' | 'cancelled' | 'timeout';
interface EnglandTerrainTransfer { requests: number; bytes: number }

export type EnglandTerrainResult =
  | { kind: 'gap'; code: EnglandTerrainGapCode; message: string; transport: EnglandTerrainTransfer }
  | {
    kind: 'grid';
    grid: {
      id: string;
      bounds: EnglandTerrainBounds;
      width: number; height: number;
      /** NW pixel centre with eastward columns and southward rows. */
      origin: readonly [number, number];
      spacing: readonly [1, -1] | readonly [2, -2];
      elevations: Float32Array;
      /** 1 marks a source gap. Corresponding elevation is NaN. */
      nodata: Uint8Array;
      missingSamples: number;
    };
    source: ContextSnapshotSource;
    coverage: { status: 'complete' | 'partial'; reasons: string[] };
    attribution: ContextDatasetDescriptor['attribution'];
    transport: EnglandTerrainTransfer;
    decodedBytes: number;
  };

/** Samples of 1 m on one axis: the 1,000 m up to which the terrain is read at 1 m, and one more on either side. */
const MAX_FINE_SIDE = 1002;
/** The same for 1,120 m. The widest box that the viewer makes for a radius of 500 m in England has 1,118 m. */
const MAX_SIDE = 1122;
/** Extent of the composite in British National Grid metres. */
const DOMAIN = [80000, 4000, 656000, 665000] as const;

const ROOT = 'https://data.source.coop/rebalance-earth/ea-dem/';
const ADAPTER = 'ea-dtm-cog-v1';
const TILE = 5000;
// Decoded: a window of `MAX_SIDE` touches at most 4 by 4 blocks of 1 MiB, also where four tiles meet.
const BUDGET = { maxRequests: 128, maxBytes: 16 * 1024 * 1024, maxDecodedBytes: 16 * 1024 * 1024, maxSamples: MAX_SIDE ** 2 };
const SOURCE_NODATA = Math.fround(-3.4028234663852886e38);

export const englandCogTerrainDataset: ContextDatasetDescriptor = {
  providerId: 'environment-agency',
  datasetId: 'ea-lidar-composite-dtm-1m-cog',
  adapterId: ADAPTER,
  adapterRevision: '1',
  sourceRevision: 'ea-2022-rebalance-earth-cog',
  release: '2022',
  layers: ['terrain'],
  coverage: { bounds: [[-5.781242539866758, 49.94385255100779, 1.7781957655486482, 55.833229298343845]], confidence: 'hint' },
  status: 'supported',
  health: 'unknown',
  requiredCapabilities: [ADAPTER],
  frame: { crs: 'EPSG:27700', verticalCrs: 'EPSG:5701', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
  attribution: [{
    datasetId: 'ea-lidar-composite-dtm-1m',
    text: '© Environment Agency copyright and/or database right 2022. All rights reserved.',
    licence: 'Open Government Licence v3.0',
    termsUrl: 'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/',
    restrictions: ['Credit the Environment Agency and the Open Government Licence when distributing derived outputs.'],
    termsVerifiedOn: '2026-12-16',
  }, {
    datasetId: 'ea-lidar-composite-dtm-1m-cog',
    text: 'Cloud-optimized conversion by Rebalance Earth, hosted by Source Cooperative',
    licence: 'Open Government Licence v3.0', termsUrl: 'https://source.coop/rebalance-earth/ea-dem',
    restrictions: [], termsVerifiedOn: '2026-12-22',
  }],
  policyId: 'uk-ogl-3',
  rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' },
  endpoint: { urls: [ROOT], hosts: ['data.source.coop'], credentialScope: null },
  quality: { geometry: 'Bare-earth composite DTM in Ordnance Datum Newlyn, surveys from 2000 to 2022: 1 m, or its 2 m averages for an area over 1,000 m per side', placement: 'declared', acquiredOn: null },
  priority: 15,
  expectedWork: 2,
};

/** What a building without a height in its source is measured against. Read for the box of the loaded terrain only. */
export const englandSurfaceDataset: ContextDatasetDescriptor = {
  ...englandCogTerrainDataset,
  datasetId: 'ea-lidar-composite-fz-dsm-1m-cog',
  adapterId: 'ea-fz-dsm-cog-v1',
  layers: ['buildings'],
  requiredCapabilities: ['ea-fz-dsm-cog-v1'],
  attribution: [
    { ...englandCogTerrainDataset.attribution[0], datasetId: 'ea-lidar-composite-fz-dsm-1m',
      text: `${englandCogTerrainDataset.attribution[0].text} Lidar surface model (first return), surveyed 2016 to 2022`, termsVerifiedOn: '2026-12-23' },
    { ...englandCogTerrainDataset.attribution[1], datasetId: 'ea-lidar-composite-fz-dsm-1m-cog' },
  ],
  quality: { geometry: '1 m composite of first lidar returns in Ordnance Datum Newlyn, with buildings and trees, surveys from 11 November 2016 to 5 May 2022', placement: 'declared', acquiredOn: null },
};

/**
 * One of the two composites. Both have the same tiles, grid and height system. `hasCoarse`: a large area
 * is read from the 2 m overview. Not for the surface: at 2 m small buildings have too few samples, and
 * 9 % of those in Westminster were drawn more than 2 m off their height at 1 m.
 */
interface EnglandRaster { hasCoarse: boolean; label: 'DTM' | 'DSM'; folder: 'DTM' | 'FZ_DSM'; collection: string; dataset: ContextDatasetDescriptor }
const TERRAIN: EnglandRaster = { hasCoarse: true, label: 'DTM', folder: 'DTM', collection: 'ea-lidar-dtm-1m.json', dataset: englandCogTerrainDataset };
const SURFACE: EnglandRaster = { hasCoarse: false, label: 'DSM', folder: 'FZ_DSM', collection: 'ea-lidar-fz-dsm-1m.json', dataset: englandSurfaceDataset };

interface TilePin { id: string; url: string; etag: string; byteLength: number }

function tileId({ folder }: EnglandRaster, e: number, n: number) {
  const e100 = Math.floor(e / 100000), n100 = Math.floor(n / 100000);
  const alphabet = 'ABCDEFGHJKLMNOPQRSTUVWXYZ';
  const first = (19 - n100) - (19 - n100) % 5 + Math.floor((e100 + 10) / 5);
  const second = (19 - n100) * 5 % 25 + e100 % 5;
  return `${alphabet[first]}${alphabet[second]}${Math.floor(e / 10000) % 10}${Math.floor(n / 10000) % 10}${n % 10000 ? 'n' : 's'}${e % 10000 ? 'e' : 'w'}_${folder}_1m`;
}

/** The 2 m overview: bilinear averages of 4 by 4 samples. It has no georeference of its own, so its size has to fit. */
async function readOverview(tiff: Awaited<ReturnType<typeof openCog>>, label: string) {
  if (await tiff.getImageCount() < 2) throw new Error(`${label} tile has no 2 m overview`);
  const image = await tiff.getImage(1);
  if (image.getWidth() !== TILE / 2 || image.getHeight() !== TILE / 2) throw new Error(`${label} tile has no 2 m overview`);
  return image;
}

async function readTile(raster: EnglandRaster, spacing: 1 | 2, e: number, n: number, bounds: EnglandTerrainBounds, fetcher: typeof fetch,
  signal: AbortSignal, usage: { requests: number; bytes: number; reservedBytes: number; decodedBytes: number }) {
  // The STAC collection publishes assets at this deterministic OS 5 km grid path.
  const { label, folder, dataset } = raster;
  const id = tileId(raster, e, n), url = `${ROOT}${folder}/DEFLATE/${id}.tif`;
  if (usage.requests >= BUDGET.maxRequests) throw new RangeError(`${label} request budget exhausted`);
  usage.requests++;
  const metadata = await fetcher(url, { method: 'HEAD', signal });
  if (metadata.status !== 200) throw new Error(`HTTP ${metadata.status}`);
  const etag = metadata.headers.get('etag'), byteLength = Number(metadata.headers.get('content-length'));
  if (!etag || !/^"[^"\r\n]+"$/.test(etag) || !Number.isSafeInteger(byteLength) || byteLength < 1024 || byteLength > 200 * 1024 * 1024) {
    throw new Error('Missing bounded source length or strong ETag');
  }
  const pin: TilePin = { id, url, etag, byteLength };
  const source: ElevationCogSource = {
    ...pin, revision: dataset.sourceRevision, kind: label, frame: dataset.frame, rights: dataset.rights,
    bounds: [e, n, e + TILE, n + TILE], attribution: dataset.attribution[0].text,
    modifiedAttribution: null, liabilityNotice: null, noticeClauses: [], termsUrl: dataset.attribution[0].termsUrl,
    rightsConditions: dataset.attribution[0].restrictions, accuracyMetres: null, uncertainty: [], acquisition: null, overviewResampling: 'unknown',
  };
  const client = elevationRangeClient(source, BUDGET, fetcher, signal, undefined, usage);
  const tiff = await openCog(client, url, { signal, blockSize: 16384 });
  const base = await tiff.getImage();
  const keys = base.getGeoKeys();
  const [dx, dy] = base.getResolution();
  const tie = await base.getTiePoints();
  if (keys?.ProjectedCSTypeGeoKey !== 27700 || (keys.GTRasterTypeGeoKey ?? 1) !== 1
    || (keys.VerticalCSTypeGeoKey != null && keys.VerticalCSTypeGeoKey !== 5701)
    || base.getFileDirectory().hasTag('ModelTransformation') || dx !== 1 || dy !== -1 || tie.length !== 1
    || tie[0].i !== 0 || tie[0].j !== 0 || tie[0].x !== e || tie[0].y !== n + TILE
    || base.getWidth() !== TILE || base.getHeight() !== TILE) throw new Error('Unsupported native BNG Float32 raster');
  const image = spacing === 1 ? base : await readOverview(tiff, label);
  if (image.getSamplesPerPixel() !== 1 || image.getSampleFormat() !== 3 || image.getBitsPerSample() !== 32
    || ![8, 32946].includes(image.getFileDirectory().getValue('Compression') ?? 1)) throw new Error('Unsupported native BNG Float32 raster');
  const [w, s, r, t] = bounds;
  const [x0, y0, x1, y1] = [Math.max(w - e, 0), Math.max(n + TILE - t, 0), Math.min(r - e, TILE), Math.min(n + TILE - s, TILE)].map(metres => metres / spacing);
  const window: [number, number, number, number] = [x0, y0, x1, y1];
  const bw = image.getTileWidth(), bh = image.getTileHeight();
  const blocks = (Math.ceil(window[2] / bw) - Math.floor(window[0] / bw)) * (Math.ceil(window[3] / bh) - Math.floor(window[1] / bh));
  const bytes = blocks * bw * bh * 4;
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > BUDGET.maxDecodedBytes - usage.decodedBytes) throw new RangeError(`${label} block budget exceeded`);
  usage.decodedBytes += bytes;
  const samples = await image.readRasters({ window, interleave: true, samples: [0], signal, pool: await boundedBlocks(bw * bh * 4, label) });
  if (!(samples instanceof Float32Array) || samples.length !== (window[2] - window[0]) * (window[3] - window[1])) throw new Error(`Malformed ${label} samples`);
  return { samples, pin, window, noData: image.getGDALNoData() };
}

export const loadEnglandCogTerrain = (options: EnglandTerrainOptions) => loadRaster(TERRAIN, options);
/** The surface with buildings and trees, within the same limits as the terrain. */
export const loadEnglandCogSurface = (options: EnglandTerrainOptions) => loadRaster(SURFACE, options);

/** At most four contiguous OS grid assets. Failed tiles leave their cells missing. */
async function loadRaster(raster: EnglandRaster, options: EnglandTerrainOptions): Promise<EnglandTerrainResult> {
  const { label, dataset } = raster;
  const usage = { requests: 0, bytes: 0, reservedBytes: 0, decodedBytes: 0 };
  const transport = () => ({ requests: usage.requests, bytes: usage.bytes });
  const gap = (code: Extract<EnglandTerrainResult, { kind: 'gap' }>['code'], message: string): EnglandTerrainResult =>
    ({ kind: 'gap', code, message, transport: transport() });
  if (options.signal?.aborted) return gap('cancelled', `England ${label} request cancelled`);
  const [west, south, east, north] = options.bounds;
  if (options.bounds.length !== 4 || !options.bounds.every(Number.isFinite) || west >= east || south >= north) return gap('invalid-request', 'Invalid BNG AOI');
  /** The edges, in metres, of the samples around the area. */
  const around = (size: 1 | 2) => [
    Math.floor(west / size - 0.5) * size, Math.floor(south / size - 0.5) * size,
    (Math.ceil(east / size - 0.5) + 1) * size, (Math.ceil(north / size - 0.5) + 1) * size,
  ] as const;
  const fine = around(1);
  const side = Math.max(fine[2] - fine[0], fine[3] - fine[1]);
  if (side > MAX_SIDE) return gap('budget-exceeded', `${label} area exceeds 1,120 m on one axis`);
  const spacing = raster.hasCoarse && side > MAX_FINE_SIDE ? 2 : 1;
  const window = around(spacing);
  const [minE, minN, maxE, maxN] = DOMAIN;
  const edges = [Math.max(window[0], minE), Math.max(window[1], minN), Math.min(window[2], maxE), Math.min(window[3], maxN)] as const;
  const [w, s, e, n] = edges;
  const width = (e - w) / spacing, height = (n - s) / spacing;
  if (width <= 0 || height <= 0) return gap('outside-source', `Outside the England ${label} extent`);

  const timeout = AbortSignal.timeout(15000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const fetcher: typeof fetch = (url, init) => (options.fetch ?? globalThis.fetch)(url, { ...init, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal });
  const elevations = new Float32Array(width * height).fill(NaN);
  const nodata = new Uint8Array(elevations.length).fill(1);
  const reasons = edges.some((value, i) => value !== window[i]) ? [`Clipped to the ${label} service extent`] : [];
  const pins: TilePin[] = [];
  let missingSamples = elevations.length;
  for (let tn = Math.floor(s / TILE) * TILE; tn < n && !signal.aborted; tn += TILE) {
    for (let te = Math.floor(w / TILE) * TILE; te < e && !signal.aborted; te += TILE) {
      try {
        const tile = await readTile(raster, spacing, te, tn, edges, fetcher, signal, usage);
        signal.throwIfAborted();
        pins.push(tile.pin);
        const [x0, y0, x1, y1] = tile.window;
        const dx = (te - w) / spacing + x0, dy = (n - (tn + TILE)) / spacing + y0;
        const noData = Math.fround(tile.noData ?? SOURCE_NODATA);
        for (let y = 0; y < y1 - y0; y++) {
          for (let x = 0; x < x1 - x0; x++) {
            const h = tile.samples[y * (x1 - x0) + x];
            if (!Number.isFinite(h) || h === noData || h === SOURCE_NODATA) continue;
            const i = (dy + y) * width + dx + x;
            elevations[i] = h;
            nodata[i] = 0;
            missingSamples--;
          }
        }
      } catch (error) {
        reasons.push(`${tileId(raster, te, tn)}: ${error instanceof Error ? error.message : `${label} window unreadable`}`);
      }
    }
  }
  if (options.signal?.aborted) return gap('cancelled', `England ${label} request cancelled`);
  if (timeout.aborted) reasons.push(`${label} request reached its 15 second deadline`);
  if (missingSamples === elevations.length) return gap(timeout.aborted ? 'timeout' : pins.length ? 'no-data' : 'unavailable', reasons.join('; ') || `${label} window has no samples`);
  if (missingSamples) reasons.push(`${label} source has missing samples`);
  return {
    kind: 'grid',
    grid: { id: `${dataset.datasetId}/${edges.join('/')}${spacing === 1 ? '' : `/${spacing}m`}`, bounds: edges, width, height, origin: [w + spacing / 2, n - spacing / 2],
      spacing: spacing === 1 ? [1, -1] : [2, -2], elevations, nodata, missingSamples },
    source: {
      id: dataset.datasetId, providerId: dataset.providerId, datasetId: dataset.datasetId, release: dataset.release,
      frame: dataset.frame, rights: dataset.rights,
      operation: spacing === 1 ? { kind: 'identity', description: 'Native BNG/ODN 1 m samples; no resampling or height conversion.', accuracyMetres: 0 }
        : { kind: 'identity', description: 'BNG/ODN samples of the 2 m overview in the source files, bilinear averages of its 1 m samples; no height conversion.', accuracyMetres: null },
      provenance: { catalogue: `${ROOT}${raster.collection}`, tiles: pins.map(pin => ({ ...pin })), sourceRevision: dataset.sourceRevision },
    },
    coverage: { status: reasons.length ? 'partial' : 'complete', reasons }, attribution: dataset.attribution,
    transport: transport(), decodedBytes: usage.decodedBytes,
  };
}

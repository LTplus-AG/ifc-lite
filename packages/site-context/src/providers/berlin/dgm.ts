/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextBounds } from '../../catalog/types.js';
import type { CityModelSource } from '../../city-model.js';
import type { JsonValue } from '../../types.js';
import { BERLIN_DGM1_DATASET, BERLIN_NATIVE_BOUNDS, DGM_WCS, berlinSource } from './catalog.js';
import { loadDgmArchives } from './dgm-archive.js';
import { berlinError, berlinRequest, coverage, type BerlinAreaOptions } from './request.js';

const COVERAGE_ID = 'el_dgm__EL.ElevationGridCoverage';
const MAX_TRANSFER = 12 * 1024 * 1024;
const MAX_GRID_SIDE = 201;

function gridBounds(bounds: ContextBounds): ContextBounds {
  const [w, s, e, n] = bounds;
  const [minX, minY, maxX, maxY] = BERLIN_NATIVE_BOUNDS;
  const x = Math.max(minX, Math.min(maxX - 2, Math.floor(w)));
  const y = Math.max(minY, Math.min(maxY - 2, Math.floor(s)));
  return [x, y, Math.min(maxX, Math.max(x + 2, Math.ceil(e))), Math.min(maxY, Math.max(y + 2, Math.ceil(n)))];
}

function wcsUrl([w, s, e, n]: ContextBounds) {
  const params = new URLSearchParams({ SERVICE: 'WCS', VERSION: '2.0.1', REQUEST: 'GetCoverage', COVERAGEID: COVERAGE_ID, FORMAT: 'text/plain' });
  params.append('SUBSET', `E(${w},${e})`);
  params.append('SUBSET', `N(${s},${n})`);
  return DGM_WCS + '?' + params;
}

/** Check the returned pixel-centre affine and dimensions before consuming heights. */
function readCoverage(text: string, bounds: ContextBounds, sample: (x: number, y: number, z: number) => void) {
  const [w, s, e, n] = bounds;
  const width = e - w, height = n - s;
  const marker = /\r?\nContents:\r?\nBand 0:\r?\n/.exec(text);
  if (!marker || marker.index > 4096) throw new Error('Unexpected Berlin DGM WCS response');
  const header = text.slice(0, marker.index);
  const range = /Grid range: GridEnvelope2D\[0\.\.(\d+), 0\.\.(\d+)\]/.exec(header);
  const affine = header.slice(header.indexOf('Grid to world:'));
  const parameters = [...affine.matchAll(/PARAMETER\["([^"]+)",\s*([^\]]+)\]/g)].map(([, key, value]) => [key, Number(value)] as const);
  const transform = new Map(parameters);
  if (!header.includes('AUTHORITY["EPSG","25833"]') || !range || +range[1] !== width - 1 || +range[2] !== height - 1
    || transform.size !== 5 || parameters.length !== 5 || !affine.startsWith('Grid to world: PARAM_MT["Affine",')
    || transform.get('num_row') !== 3 || transform.get('num_col') !== 3 || transform.get('elt_1_1') !== -1
    || transform.get('elt_0_2') !== w + 0.5 || transform.get('elt_1_2') !== n - 0.5) {
    throw new Error('Berlin DGM WCS raster frame or dimensions changed');
  }
  const rows = text.slice(marker.index + marker[0].length).trim().split(/\r?\n/);
  if (rows.length !== height) throw new Error('Berlin DGM WCS row count mismatch');
  for (let row = 0; row < height; row++) {
    const values = rows[row].trim().split(/ +/);
    if (values.length !== width) throw new Error('Berlin DGM WCS column count mismatch');
    for (let col = 0; col < width; col++) {
      const val = values[col];
      const z = Number(val);
      if (!Number.isFinite(z)) throw new Error('Invalid Berlin DGM WCS sample');
      // The server emits 0 for areas outside the Berlin raster mask.
      if (z !== 0) sample(w + col, n - row - 1, z);
    }
  }
}

function sampledAxis(start: number, end: number, step: number) {
  const axis = [start];
  for (let next = Math.ceil((start + 1) / step) * step; next < end - 1; next += step) axis.push(next);
  axis.push(end - 1);
  return axis;
}

export interface BerlinDgm1Result {
  bytes: Uint8Array | null;
  source: CityModelSource;
  coverage: ReturnType<typeof coverage>;
  usage: { requests: number; bytes: number; samples: number; validSamples: number };
}

/** The worker passes bytes to the shared Rust height-grid decoder. Masked samples never get synthetic elevations. */
export async function fetchBerlinDgm1(options: BerlinAreaOptions): Promise<BerlinDgm1Result> {
  const { bounds, client, signal } = berlinRequest(options, 1, MAX_TRANSFER, 'no-store', 8_000);
  const extent = gridBounds(bounds);
  const [w, s, e, n] = extent;
  const step = Math.max(1, Math.ceil(Math.max(e - w, n - s) / (MAX_GRID_SIDE - 2)));
  const xs = sampledAxis(w, e, step);
  const ys = sampledAxis(s, n, step);
  const xIndices = new Map(xs.map((v, i) => [v, i]));
  const yIndices = new Map(ys.map((v, i) => [v, i]));
  const positions = ys.flatMap(y => xs.map(x => [x + 0.5, y + 0.5, 0]));
  const valid = positions.map(() => false);
  const sample = (x: number, y: number, z: number) => {
    const row = yIndices.get(y), col = xIndices.get(x);
    if (row === undefined || col === undefined) return;
    const i = row * xs.length + col;
    positions[i][2] = z;
    valid[i] = true;
  };
  const url = wcsUrl(extent);
  const reasons: string[] = [];
  let archiveUsage = { requests: 0, bytes: 0 };
  let provenance: Record<string, JsonValue> = { endpoint: DGM_WCS, coverageId: COVERAGE_ID, route: 'wcs' };
  try {
    const raw = await client.get(url);
    signal.throwIfAborted();
    readCoverage(new TextDecoder('utf-8', { fatal: true }).decode(raw), extent, sample);
  } catch (error) {
    signal.throwIfAborted();
    valid.fill(false);
    for (const point of positions) point[2] = 0;
    const archive = await loadDgmArchives(options, signal, extent, xs, ys, sample);
    archiveUsage = archive.usage;
    reasons.push(...archive.reasons);
    provenance = { route: 'atom', tiles: archive.tiles, wcsFailure: berlinError(error) };
  }
  signal.throwIfAborted();
  const validSamples = valid.filter(Boolean).length;
  if (validSamples < valid.length) reasons.push(`Berlin DGM has ${valid.length - validSamples} missing samples in the requested grid.`);
  if (bounds[0] < w || bounds[1] < s || bounds[2] > e || bounds[3] > n) reasons.push('Berlin DGM grid was clipped to the service envelope.');
  const source = berlinSource(BERLIN_DGM1_DATASET, 'HeightGrid', { ...provenance, sampleStepMetres: step, nativeResolutionMetres: 1 });
  source.outputFrame = { crs: 'EPSG:25833', verticalCrs: 'EPSG:7837' };
  return {
    bytes: validSamples > 0 ? new TextEncoder().encode(JSON.stringify({ width: xs.length, height: ys.length, positions, valid,
      metadata: { referenceSystem: 'EPSG:25833', verticalCrs: 'EPSG:7837', ...provenance, sampleStepMetres: step } })) : null,
    source, coverage: coverage(bounds, reasons, validSamples ? extent : null),
    usage: { requests: client.stats.requests + archiveUsage.requests, bytes: client.stats.bytes + archiveUsage.bytes, samples: valid.length, validSamples },
  };
}

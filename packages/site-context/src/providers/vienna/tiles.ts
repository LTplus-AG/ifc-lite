/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { BudgetedFetcher } from '@ifc-lite/tiles3d';
import { unzipSync } from 'fflate';
import type { ContextBounds, ContextDatasetDescriptor } from '../../catalog/types.js';
import type { ContextSnapshotLayer } from '../../snapshot-types.js';
import { VIENNA_INDEX } from './catalog.js';
import { viennaZipUrl } from './zip-transport.js';

const MiB = 1024 * 1024;
const INDEX_LIMIT = 32;
const TILE_LIMIT = { buildings: 16, terrain: 4 };
const ENTRY_LIMIT = { buildings: 48 * MiB, terrain: 26 * MiB };
const DECODE_LIMIT = { buildings: 288 * MiB, terrain: 104 * MiB };

export interface ViennaAreaOptions {
  /** EPSG:31256 easting/northing metres, [west, south, east, north], up to 1 km per side. */
  bounds: ContextBounds;
  signal?: AbortSignal;
  /** Optional transport for the official URLs, e.g. a same-origin relay for the ZIP host. */
  fetch?: typeof globalThis.fetch;
}

export interface ViennaTile {
  id: string;
  bounds: ContextBounds;
}

type Layer = 'buildings' | 'terrain';

export function validateViennaBounds(bounds: ContextBounds): void {
  const [w, s, e, n] = bounds;
  if (bounds.length !== 4 || !bounds.every(Number.isFinite) || w < -15_000 || e > 25_000
    || s < 325_000 || n > 360_000 || e <= w || n <= s || e - w > 1000 || n - s > 1000) {
    throw new RangeError('Vienna requires a positive EPSG:31256 extent of at most 1 km per side');
  }
}

export function intersects(a: ContextBounds, b: ContextBounds): boolean {
  return a[0] <= b[2] && a[1] <= b[3] && b[0] <= a[2] && b[1] <= a[3];
}

function tileBounds(coordinates: unknown, side: number): ContextBounds {
  const ring = Array.isArray(coordinates) ? coordinates[0] : undefined;
  if (!Array.isArray(ring) || ring.length < 4 || ring.length > 32) throw new Error('Invalid Vienna index ring');
  const bounds: ContextBounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const point of ring) {
    if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite)) throw new Error('Invalid Vienna index point');
    bounds[0] = Math.min(bounds[0], point[0]);
    bounds[1] = Math.min(bounds[1], point[1]);
    bounds[2] = Math.max(bounds[2], point[0]);
    bounds[3] = Math.max(bounds[3], point[1]);
  }
  if (bounds[2] - bounds[0] !== side || bounds[3] - bounds[1] !== side) throw new Error('Unexpected Vienna index cell dimensions');
  return bounds;
}

function readIndex(bytes: Uint8Array, layer: Layer): ViennaTile[] {
  const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (data?.type !== 'FeatureCollection' || data.crs?.properties?.name !== 'urn:ogc:def:crs:EPSG::31256'
    || !Array.isArray(data.features) || data.features.length >= INDEX_LIMIT) {
    throw new Error('Vienna index CRS, format or result count is outside the admitted contract');
  }
  const buildings = layer === 'buildings';
  const byId = new Map<string, ViennaTile>();
  for (const feature of data.features) {
    const id: unknown = feature?.properties?.[buildings ? 'BNR1000' : 'BNR5000'];
    if (typeof id !== 'string' || !(buildings ? /^\d{3}-\d{3}$/ : /^\d{2}\/\d$/).test(id)
      || feature.geometry?.type !== 'Polygon') throw new Error('Invalid Vienna index tile');
    const bounds = tileBounds(feature.geometry.coordinates, buildings ? 500 : 2500);
    const prev = byId.get(id);
    if (prev && !bounds.every((value, i) => value === prev.bounds[i])) throw new Error('Conflicting Vienna index tile');
    byId.set(id, { id, bounds });
  }
  return [...byId.values()];
}

function indexUrl(bounds: ContextBounds, layer: Layer): string {
  // Include neighbouring building owners whose features can extend beyond their sheet.
  const padding = layer === 'buildings' ? 100 : 8;
  const [w, s, e, n] = bounds;
  return VIENNA_INDEX + '?' + new URLSearchParams({
    service: 'WFS', version: '1.0.0', request: 'GetFeature', outputFormat: 'application/json',
    typeName: layer === 'buildings' ? 'ogdwien:MZKBLATT1000OGD' : 'ogdwien:MZKBLATT5000OGD',
    maxFeatures: String(INDEX_LIMIT), srsName: 'EPSG:31256',
    bbox: [w - padding, s - padding, e + padding, n + padding, 'EPSG:31256'].join(','),
  });
}

function prioritize(tiles: ViennaTile[], bounds: ContextBounds): ViennaTile[] {
  const x = (bounds[0] + bounds[2]) / 2;
  const y = (bounds[1] + bounds[3]) / 2;
  const score = ([w, s, e, n]: ContextBounds) => [
    Math.max(w - x, x - e, 0) ** 2 + Math.max(s - y, y - n, 0) ** 2,
    ((w + e) / 2 - x) ** 2 + ((s + n) / 2 - y) ** 2,
  ];
  return tiles.map(tile => ({ tile, score: score(tile.bounds), inside: Number(intersects(tile.bounds, bounds)) }))
    .sort((a, b) => b.inside - a.inside || a.score[0] - b.score[0] || a.score[1] - b.score[1] || a.tile.id.localeCompare(b.tile.id, 'en'))
    .map(entry => entry.tile);
}

function unpack(zip: Uint8Array, layer: Layer, remaining: number): Uint8Array<ArrayBuffer> {
  let admittedName: string | undefined;
  let expected = 0;
  const contents = unzipSync(zip, {
    filter(entry) {
      if (!entry.name.toLowerCase().endsWith(layer === 'buildings' ? '.gml' : '.tif')) return false;
      if (entry.originalSize > remaining) throw new Error('Vienna decoded-input budget reached');
      if (admittedName || entry.originalSize <= 0 || entry.originalSize > ENTRY_LIMIT[layer]) {
        throw new Error('Vienna tile exceeds the archive entry budget');
      }
      admittedName = entry.name;
      expected = entry.originalSize;
      return true;
    },
  });
  const data = admittedName ? contents[admittedName] : undefined;
  if (!data || data.byteLength !== expected) throw new Error('Vienna tile is missing its expected payload');
  return data.buffer instanceof ArrayBuffer && data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
    ? new Uint8Array(data.buffer) : Uint8Array.from(data);
}

export interface ViennaTransport {
  requests: number;
  bytes: number;
  decodedBytes: number;
  tilesLoaded: number;
}

export async function visitViennaTiles(
  options: ViennaAreaOptions, layer: Layer,
  visit: (tile: ViennaTile, bytes: Uint8Array<ArrayBuffer>, signal: AbortSignal) => Promise<void>,
): Promise<{ reasons: string[]; tiles: ViennaTile[]; transport: ViennaTransport }> {
  validateViennaBounds(options.bounds);
  const signal = AbortSignal.any([AbortSignal.timeout(45_000), ...(options.signal ? [options.signal] : [])]);
  const transportOptions = {
    signal, timeoutMs: 15_000,
    fetch: async (url: string, init: RequestInit) => {
      const response = await (options.fetch ?? globalThis.fetch)(url, {
        ...init, credentials: 'omit', redirect: 'error', cache: 'no-cache',
      });
      if (response.ok && !response.body) throw new Error('Vienna transport requires a streaming response body');
      return response;
    },
  };
  const indexFetcher = new BudgetedFetcher({ ...transportOptions, maxRequests: 1, maxBytes: MiB });
  const assetFetcher = new BudgetedFetcher({
    ...transportOptions, maxRequests: TILE_LIMIT[layer], maxBytes: (layer === 'buildings' ? 36 : 64) * MiB,
  });
  const reasons: string[] = [];
  let decodedBytes = 0;
  const loaded: ViennaTile[] = [];
  let tiles: ViennaTile[];
  try {
    const index = await indexFetcher.get(indexUrl(options.bounds, layer));
    tiles = prioritize(readIndex(index, layer), options.bounds);
    if (!tiles.length) reasons.push('No municipal index sheets intersect the request.');
  } catch (error) {
    options.signal?.throwIfAborted();
    reasons.push('Vienna catalogue unavailable: ' + String(error));
    tiles = [];
  }
  if (tiles.length > TILE_LIMIT[layer]) reasons.push('Vienna tile count exceeds the request budget.');
  for (const tile of tiles.slice(0, TILE_LIMIT[layer])) {
    options.signal?.throwIfAborted();
    if (signal.aborted || assetFetcher.exhausted()) {
      reasons.push('Vienna transport deadline or transfer budget reached.');
      break;
    }
    try {
      const url = viennaZipUrl(layer, tile.id);
      if (!url) throw new Error('Invalid Vienna ZIP sheet');
      const data = unpack(await assetFetcher.get(url), layer, DECODE_LIMIT[layer] - decodedBytes);
      decodedBytes += data.byteLength;
      signal.throwIfAborted();
      await visit(tile, data, signal);
      signal.throwIfAborted();
      loaded.push(tile);
    } catch (error) {
      options.signal?.throwIfAborted();
      reasons.push(`Vienna sheet ${tile.id} unavailable: ${String(error)}`);
    }
  }
  options.signal?.throwIfAborted();
  return {
    reasons, tiles: loaded,
    transport: {
      requests: indexFetcher.stats.requests + assetFetcher.stats.requests,
      bytes: indexFetcher.stats.bytes + assetFetcher.stats.bytes,
      decodedBytes, tilesLoaded: loaded.length,
    },
  };
}

export function viennaCoverage(
  bounds: ContextBounds, reasons: string[], complete: boolean,
): ContextSnapshotLayer['coverage'] {
  return {
    status: complete ? 'complete' : 'partial', requestedExtent: [...bounds],
    receivedExtent: complete ? [...bounds] : null, reasons,
  };
}

export function viennaSource(dataset: ContextDatasetDescriptor) {
  return {
    id: dataset.datasetId, name: dataset.quality.geometry, providerId: dataset.providerId,
    datasetId: dataset.datasetId, release: dataset.release, originalFrame: dataset.frame,
    rights: dataset.rights, attribution: dataset.attribution,
  };
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SiteContextAttribution } from '../attribution.js';
import type { ContextBounds } from '../catalog/types.js';
import { decodeStreetMapTile, decodeStreetscapeTile, streetscapeTiles, STREETSCAPE_ZOOM, type StreetMapShape } from './osm-streetscape-tile.js';
import type { StreetscapeGeometry } from './osm-streetscape-geometry.js';

export { STREETSCAPE_ZOOM } from './osm-streetscape-tile.js';
export type { StreetMapShape } from './osm-streetscape-tile.js';
export type { StreetscapeGeometry } from './osm-streetscape-geometry.js';
export type StreetscapeKind = 'road' | 'water' | 'bridge' | 'tree' | 'vegetation' | 'rail';
export type StreetscapeMeshRole = 'road' | 'water' | 'bridge' | 'canopy' | null;
export type StreetscapeGrade = 'at-grade' | 'elevated' | 'subsurface' | 'unknown';
export interface StreetscapeFeature {
  /** Stable fragment within an immutable source release, tile and layer. */
  id: string;
  /** Source MVT feature id, when supplied and representable. This need not be an OSM way ID. */
  sourceFeatureId: string | null;
  sourceLayer: string;
  classification: string;
  kind: StreetscapeKind;
  meshRole: StreetscapeMeshRole;
  geometry: StreetscapeGeometry;
  /** The border of an area that ends at the edge of a tile or of the request, without the cut itself. */
  outline?: [longitude: number, latitude: number][][];
  grade: StreetscapeGrade;
  elevation: null;
  castsShadow: false;
}

export interface StreetscapeOptions {
  /** WGS84 [west, south, east, north], maximum 500 m per side. */
  bounds: ContextBounds;
  /** Call only for classes the municipal provider did not supply. */
  layers?: readonly StreetscapeKind[];
  signal?: AbortSignal;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
}
export interface StreetscapeResult {
  bounds: ContextBounds;
  crs: 'EPSG:4326';
  verticalCrs: null;
  source: {
    providerId: 'openfreemap';
    datasetId: 'osm-openmaptiles';
    release: string | null;
    url: string;
    attribution: string;
    licence: 'ODbL-1.0';
    termsUrl: string;
    tiles: string[];
  };
  features: StreetscapeFeature[];
  coverage: { kind: StreetscapeKind; status: 'received' | 'partial' | 'unknown'; featureCount: number }[];
  gaps: { code: 'invalid-request' | 'source-unavailable' | 'partial-source' | 'cancelled' | 'no-samples'; message: string; tile?: string }[];
  transport: { requests: number; decodedBytes: number; cacheHits: number };
}

const MANIFEST = 'https://tiles.openfreemap.org/planet';
const TERMS = 'https://www.openstreetmap.org/copyright';
/** Host, tile schema and data each ask for a credit with a link to their own page. */
export const OSM_STREETSCAPE_CREDITS: SiteContextAttribution[] = [
  { datasetId: 'openfreemap', text: 'OpenFreeMap', licence: 'Terms of service', termsUrl: 'https://openfreemap.org/tos/',
    restrictions: [], termsVerifiedOn: '2026-12-22' },
  { datasetId: 'openmaptiles', text: '© OpenMapTiles', licence: 'openmaptiles.org', termsUrl: 'https://openmaptiles.org/',
    restrictions: ['Credit OpenMapTiles with a link to openmaptiles.org.'], termsVerifiedOn: '2026-12-22' },
  { datasetId: 'osm-openmaptiles', text: 'Data © OpenStreetMap contributors', licence: 'ODbL-1.0', termsUrl: TERMS,
    restrictions: ['Display with attribution; persistent exports require an ODbL distribution workflow.'], termsVerifiedOn: '2026-12-16' },
];
const KINDS: readonly StreetscapeKind[] = ['road', 'water', 'bridge', 'tree', 'vegetation', 'rail'];
const TIMEOUT_MS = 15_000;
const MANIFEST_BYTES = 128 * 1024;
const TILE_BYTES = 2 * 1024 * 1024;
const TOTAL_TILE_BYTES = 4 * 1024 * 1024;
const MAX_EXPORT_FEATURES = 5000;
const MAX_CACHE_BYTES = 8 * 1024 * 1024;
const FRESH_MANIFEST_MS = 10 * 60 * 1000;
const tileCache = new Map<string, Uint8Array>();
let tileCacheBytes = 0;
let manifestCache: { revision: string; expires: number } | undefined;

function remember(url: string, bytes: Uint8Array) {
  const previous = tileCache.get(url);
  if (previous) tileCacheBytes -= previous.byteLength;
  tileCache.delete(url);
  tileCache.set(url, bytes);
  tileCacheBytes += bytes.byteLength;
  for (const [key, value] of tileCache) {
    if (tileCacheBytes <= MAX_CACHE_BYTES && tileCache.size <= 16) break;
    tileCache.delete(key);
    tileCacheBytes -= value.byteLength;
  }
}

async function fetchBytes(url: string, cap: number, mime: RegExp, signal: AbortSignal,
  fetchImpl: NonNullable<StreetscapeOptions['fetch']>, usage: StreetscapeResult['transport']): Promise<Uint8Array> {
  signal.throwIfAborted();
  if (cap <= 0) throw new Error('Streetscape aggregate byte budget exhausted');
  usage.requests++;
  const response = await fetchImpl(url, { signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'default' });
  if (!response.ok || !mime.test(response.headers.get('content-type') ?? '') || !response.body
    || Number(response.headers.get('content-length')) > cap) {
    await response.body?.cancel();
    throw new Error(`Unexpected or oversized streetscape response (HTTP ${response.status})`);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      usage.decodedBytes += value.length;
      size += value.length;
      if (size > cap) throw new Error('Streetscape response byte limit exceeded');
      chunks.push(value);
    }
  } finally { await reader.cancel(); reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}

function revisionFrom(bytes: Uint8Array): string {
  const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  const template = Array.isArray(data?.tiles) && data.tiles.length === 1 ? data.tiles[0] : null;
  const match = typeof template === 'string'
    ? /^https:\/\/tiles\.openfreemap\.org\/planet\/([0-9]{8}_[0-9]{6}_[a-z]{2,8})\/\{z\}\/\{x\}\/\{y\}\.pbf$/.exec(template)
    : null;
  if (!match || data.maxzoom !== STREETSCAPE_ZOOM) throw new Error('Unqualified OpenFreeMap manifest');
  return match[1];
}

const TILE_MIME = /^application\/(x-protobuf|vnd\.mapbox-vector-tile|octet-stream)\b/i;

async function currentRelease(canCache: boolean, signal: AbortSignal, fetchImpl: NonNullable<StreetscapeOptions['fetch']>,
  usage: StreetscapeResult['transport']): Promise<string> {
  if (canCache && manifestCache && Date.now() < manifestCache.expires) return manifestCache.revision;
  const release = revisionFrom(await fetchBytes(MANIFEST, MANIFEST_BYTES, /^application\/json\b/i, signal, fetchImpl, usage));
  if (canCache) manifestCache = { revision: release, expires: Date.now() + FRESH_MANIFEST_MS };
  return release;
}

/** One zoom 14 tile of the same street data as shapes to draw, for a host that streams a map. */
export async function readStreetMapTile(x: number, y: number,
  options: Pick<StreetscapeOptions, 'fetch' | 'signal'> = {}): Promise<StreetMapShape[]> {
  if (![x, y].every(value => Number.isSafeInteger(value) && value >= 0 && value < 2 ** STREETSCAPE_ZOOM)) throw new Error('No such street map tile');
  const deadline = AbortSignal.timeout(TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const usage = { requests: 0, decodedBytes: 0, cacheHits: 0 };
  const release = await currentRelease(!options.fetch, signal, fetchImpl, usage);
  return decodeStreetMapTile(await fetchBytes(`${MANIFEST}/${release}/${STREETSCAPE_ZOOM}/${x}/${y}.pbf`, TILE_BYTES, TILE_MIME, signal, fetchImpl, usage));
}

function containsSmallAoi([west, south, east, north]: ContextBounds): boolean {
  return [west, south, east, north].every(Number.isFinite) && west >= -180 && east <= 180 && south >= -85 && north <= 85
    && west < east && south < north && (north - south) * 111320 <= 500
    && (east - west) * 111320 * Math.cos(Math.min(Math.abs(south), Math.abs(north)) * Math.PI / 180) <= 500;
}

/** Read tiled OSM-derived planimetry, with explicit source gaps and no inferred heights. */
export async function readOsmStreetscape(options: StreetscapeOptions): Promise<StreetscapeResult> {
  const kinds = new Set(options.layers ?? KINDS);
  const result: StreetscapeResult = {
    bounds: options.bounds, crs: 'EPSG:4326', verticalCrs: null,
    source: { providerId: 'openfreemap', datasetId: 'osm-openmaptiles', release: null,
      url: MANIFEST, attribution: OSM_STREETSCAPE_CREDITS.map(credit => credit.text).join(' · '), licence: 'ODbL-1.0', termsUrl: TERMS, tiles: [] },
    features: [], coverage: [], gaps: [], transport: { requests: 0, decodedBytes: 0, cacheHits: 0 },
  };
  if (!containsSmallAoi(options.bounds) || !kinds.size || (options.layers?.length ?? 0) > KINDS.length
    || [...kinds].some(kind => !KINDS.includes(kind))) {
    result.gaps.push({ code: 'invalid-request', message: 'Expected requested layers and a WGS84 AOI up to 500 m across' });
    return result;
  }
  const tiles = streetscapeTiles(options.bounds);
  if (!tiles.length || tiles.length > 4) {
    result.gaps.push({ code: 'invalid-request', message: 'Streetscape AOI exceeds the four-tile budget' });
    return result;
  }
  const deadline = AbortSignal.timeout(TIMEOUT_MS);
  const expires = performance.now() + TIMEOUT_MS;
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const canCache = !options.fetch;
  try {
    signal.throwIfAborted();
    const release = await currentRelease(canCache, signal, fetchImpl, result.transport);
    result.source.release = release;
    const metadataBytes = result.transport.decodedBytes;
    for (const tile of tiles) {
      signal.throwIfAborted();
      const url = `${MANIFEST}/${release}/${STREETSCAPE_ZOOM}/${tile[0]}/${tile[1]}.pbf`;
      try {
        let bytes = canCache ? tileCache.get(url) : undefined;
        if (bytes) result.transport.cacheHits++;
        else bytes = await fetchBytes(url, Math.min(TILE_BYTES, TOTAL_TILE_BYTES - (result.transport.decodedBytes - metadataBytes)), TILE_MIME, signal, fetchImpl, result.transport);
        signal.throwIfAborted();
        const { features, rejected, expired } = decodeStreetscapeTile(bytes, tile, release, options.bounds, kinds, expires);
        if (canCache && !rejected && !expired) remember(url, bytes);
        const remaining = MAX_EXPORT_FEATURES - result.features.length;
        result.features.push(...features.slice(0, remaining));
        result.source.tiles.push(url);
        if (rejected || features.length > remaining) result.gaps.push({
          code: 'partial-source', message: 'Some tile features exceeded the geometry or output limits', tile: url,
        });
        if (expired) result.gaps.push({ code: 'partial-source', message: 'The time for reading the tiles ran out', tile: url });
        if (expired || features.length > remaining) break;
      } catch (error) {
        if (signal.aborted) throw error;
        result.gaps.push({ code: 'source-unavailable', message: error instanceof Error ? error.message : 'Vector tile unavailable', tile: url });
      }
    }
  } catch (error) {
    result.gaps.push({ code: signal.aborted ? 'cancelled' : 'source-unavailable',
      message: error instanceof Error ? error.message : 'Streetscape source unavailable' });
  }
  const partial = result.gaps.length > 0;
  for (const kind of kinds) {
    const featureCount = result.features.filter(feature => feature.kind === kind).length;
    result.coverage.push({ kind, featureCount, status: featureCount ? (partial ? 'partial' : 'received') : 'unknown' });
  }
  if (result.coverage.some(layer => layer.status === 'unknown')) {
    result.gaps.push({ code: 'no-samples', message: 'Some requested classes had no usable features in the tiles; absence is unverified' });
  }
  return result;
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SiteContextAttribution } from '../attribution.js';
import type { DutchContextBounds } from './dutch-catalog.js';
import type { StreetscapeGrade, StreetscapeMeshRole } from './osm-streetscape.js';

const CRS = 'http://www.opengis.net/def/crs/EPSG/0/28992';
const ENDPOINT = 'https://api.pdok.nl/kadaster/bgt/ogc/v1';
export const BGT_CREDIT: SiteContextAttribution = {
  datasetId: 'nl:bgt', text: 'Kadaster (LV-BGT), via PDOK', licence: 'CC0-1.0',
  termsUrl: `${ENDPOINT}?f=html`, restrictions: [], termsVerifiedOn: '2026-12-16',
};
const COLLECTIONS = ['waterdeel', 'wegdeel', 'overbruggingsdeel', 'vegetatieobject_punt'] as const;
const MAX_PAGES = 8;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
// Fixed per-layer allocations keep a dense road response from consuming the
// budgets for water, bridges and trees. The sum is 16 MiB per AOI.
const COLLECTION_BYTES = { waterdeel: 2048, wegdeel: 8192, overbruggingsdeel: 2048, vegetatieobject_punt: 4096 } as const;

type Collection = typeof COLLECTIONS[number];
type Position = readonly [east: number, north: number];
type Polygon = readonly (readonly Position[])[];
type AreaGeometry = { type: 'Polygon'; coordinates: Polygon } | { type: 'MultiPolygon'; coordinates: readonly Polygon[] };
type SurfaceDisplay = 'water-level-required' | 'terrain-drape-valid-cells-only' | 'independent-deck-height-required' | 'footprint-only';
type Identity = {
  id: string;
  localId: string;
  version: string;
  collection: Collection;
  relativeLevel: number | null;
  /** BGT relative level describes ordering, with no metre height or vertical datum. */
  elevation: null;
  grade: StreetscapeGrade;
  castsShadow: false;
  meshRole: StreetscapeMeshRole;
};
export type BgtContextFeature = Identity & (
  | { kind: 'water' | 'road' | 'bridge-deck' | 'bridge-part'; geometry: AreaGeometry; display: SurfaceDisplay }
  | { kind: 'tree'; geometry: { type: 'Point'; coordinates: Position }; display: 'tree-symbol' }
);
export interface BgtContextOptions {
  bounds: DutchContextBounds;
  signal?: AbortSignal;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
}
interface BgtPageIdentity { collection: Collection; url: string; timestamp: string | null; etag: string | null }
export interface BgtContextResult {
  crs: 'EPSG:28992';
  bounds: DutchContextBounds;
  source: {
    datasetId: 'nl:bgt';
    attribution: string;
    license: 'CC0-1.0';
    termsUrl: string;
    /** Rolling API. The page timestamps and feature versions do not establish a common revision. */
    pages: BgtPageIdentity[];
  };
  features: BgtContextFeature[];
  gaps: { collection: Collection | null; message: string; bounds?: DutchContextBounds }[];
  /** Features intentionally excluded from this view, e.g. historical records and non-tree vegetation. */
  excluded: number;
  transport: { requests: number; decodedBytes: number };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function position(value: unknown): value is Position {
  return Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
}
function polygon(value: unknown): value is Polygon {
  return Array.isArray(value) && value.length > 0 && value.every(ring => Array.isArray(ring) && ring.length >= 4
    && ring.every(position) && ring[0][0] === ring.at(-1)?.[0] && ring[0][1] === ring.at(-1)?.[1]);
}
function area(geometry: Record<string, unknown>): AreaGeometry {
  const { type, coordinates } = geometry;
  if (type === 'Polygon' && polygon(coordinates)) return { type, coordinates };
  if (type === 'MultiPolygon' && Array.isArray(coordinates) && coordinates.length > 0 && coordinates.every(polygon)) return { type, coordinates };
  throw new Error('Expected finite, closed 2D polygon rings');
}
function feature(value: unknown, collection: Collection): BgtContextFeature | null {
  const item = record(value), p = record(item?.properties);
  if (item?.type !== 'Feature' || !p || typeof item.id !== 'string' || !item.id
    || typeof p.lokaal_id !== 'string' || !p.lokaal_id || typeof p.version !== 'string' || !p.version
    || typeof p.status !== 'string' || !('eind_registratie' in p) || !('termination_date' in p)) {
    throw new Error('Feature is missing BGT identity or lifecycle metadata');
  }
  if (p.status !== 'bestaand' || p.eind_registratie !== null || p.termination_date !== null) return null;
  const geometry = record(item.geometry);
  if (!geometry) throw new Error('Feature geometry missing');
  const level = p.relatieve_hoogteligging;
  const relativeLevel = typeof level === 'number' && Number.isSafeInteger(level) ? level : null;
  const grade = relativeLevel === null ? 'unknown' : relativeLevel === 0 ? 'at-grade' : relativeLevel > 0 ? 'elevated' : 'subsurface';
  const identity: Identity = {
    id: item.id, localId: p.lokaal_id, version: p.version, collection,
    relativeLevel, grade, elevation: null, castsShadow: false, meshRole: null,
  };
  switch (collection) {
    case 'vegetatieobject_punt':
      if (p.type !== 'boom' && p.plus_type !== 'boom') return null;
      if (geometry.type !== 'Point' || !position(geometry.coordinates)) throw new Error('Expected a 2D tree point');
      return { ...identity, kind: 'tree', geometry: { type: 'Point', coordinates: geometry.coordinates }, display: 'tree-symbol' };
    case 'waterdeel':
      return { ...identity, kind: 'water', meshRole: 'water', geometry: area(geometry), display: 'water-level-required' };
    case 'wegdeel':
      return { ...identity, kind: 'road', meshRole: 'road', geometry: area(geometry),
        display: identity.relativeLevel === 0 ? 'terrain-drape-valid-cells-only' : 'footprint-only' };
    case 'overbruggingsdeel':
      return p.type_overbruggingsdeel === 'dek'
        ? { ...identity, kind: 'bridge-deck', meshRole: 'bridge', geometry: area(geometry), display: 'independent-deck-height-required' }
        : { ...identity, kind: 'bridge-part', meshRole: 'bridge', geometry: area(geometry), display: 'footprint-only' };
  }
}

async function pageJson(response: Response, budget: { remaining: number }, usage: BgtContextResult['transport']): Promise<Record<string, unknown>> {
  if (!response.ok || response.headers.get('Content-Crs') !== `<${CRS}>` || !response.body) {
    await response.body?.cancel();
    throw new Error(`BGT page unavailable or missing RD New Content-Crs (HTTP ${response.status})`);
  }
  const reader = response.body.getReader(), decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0, json = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      budget.remaining -= chunk.value.byteLength;
      usage.decodedBytes += chunk.value.byteLength;
      if (bytes > MAX_PAGE_BYTES || budget.remaining < 0) throw new Error('BGT response byte budget exceeded');
      json += decoder.decode(chunk.value, { stream: true });
    }
    const page = record(JSON.parse(json + decoder.decode()));
    if (page?.type !== 'FeatureCollection' || !Array.isArray(page.features) || page.features.length > 100
      || page.numberReturned !== page.features.length || !Array.isArray(page.links)) throw new Error('Invalid BGT feature page');
    return page;
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}

function nextPage(page: Record<string, unknown>, first: URL): URL | undefined {
  if (!Array.isArray(page.links)) throw new Error('Missing BGT page links');
  const next = page.links.map(record).filter(link => link?.rel === 'next');
  if (next.length === 0) return undefined;
  const href = next[0]?.href;
  if (next.length !== 1 || typeof href !== 'string') throw new Error('Invalid BGT next link');
  const url = new URL(href, first);
  const cursor = url.searchParams.get('cursor');
  if (url.origin !== first.origin || url.pathname !== first.pathname || url.username || url.password || url.hash
    || !cursor || cursor.length > 2048 || url.searchParams.size !== first.searchParams.size + 1
    || [...first.searchParams].some(([key, value]) => url.searchParams.get(key) !== value)) throw new Error('BGT next link changed the bounded query');
  first.searchParams.forEach((value, key) => url.searchParams.set(key, value));
  url.searchParams.sort();
  return url;
}

type CollectionResult = Pick<BgtContextResult, 'features' | 'gaps' | 'excluded' | 'transport'> & { pages: BgtPageIdentity[] };

async function readWindow(collection: Collection, bounds: DutchContextBounds, signal: AbortSignal,
  fetchPage: NonNullable<BgtContextOptions['fetch']>, budget: { remaining: number; requests: number }): Promise<CollectionResult> {
  const result: CollectionResult = { features: [], gaps: [], excluded: 0, pages: [], transport: { requests: 0, decodedBytes: 0 } };
  const first = new URL(`${ENDPOINT}/collections/${collection}/items`);
  first.search = new URLSearchParams({ bbox: bounds.join(','), 'bbox-crs': CRS, crs: CRS,
    limit: '100', f: 'json', 'filter-lang': 'cql2-text', filter: 'eind_registratie IS NULL' }).toString();
  const seen = new Set<string>();
  let rejected = 0;
  try {
    let url: URL | undefined = first;
    while (url) {
      signal.throwIfAborted();
      if (budget.remaining <= 0 || budget.requests <= 0) throw new Error('BGT collection byte or request budget exhausted');
      if (seen.size === MAX_PAGES || seen.has(url.href)) throw new Error('BGT page limit reached or pagination repeated');
      const firstPage = seen.size === 0;
      seen.add(url.href);
      result.transport.requests++;
      budget.requests--;
      const response = await fetchPage(url.href, { signal, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'default' });
      if (firstPage && first.searchParams.has('filter') && [400, 422, 501].includes(response.status)) {
        // A service without CQL2 can still serve the same bounded AOI. Lifecycle
        // filtering stays in feature(), even when upstream accepts the predicate.
        await response.body?.cancel();
        first.searchParams.delete('filter');
        first.searchParams.delete('filter-lang');
        seen.clear();
        url = first;
        continue;
      }
      const page = await pageJson(response, budget, result.transport);
      result.pages.push({ collection, url: url.href, timestamp: typeof page.timeStamp === 'string' ? page.timeStamp : null,
        etag: response.headers.get('etag') });
      if (Array.isArray(page.features)) for (const item of page.features) {
        try {
          const parsed = feature(item, collection);
          if (!parsed) { result.excluded++; continue; }
          result.features.push(parsed);
        } catch (error) {
          if (!(error instanceof Error)) throw error;
          rejected++;
        }
      }
      url = nextPage(page, first);
    }
  } catch (error) {
    result.gaps.push({ collection, message: error instanceof Error ? error.message : 'BGT page failed' });
  }
  if (rejected) result.gaps.push({ collection, message: `${rejected} invalid features omitted` });
  return result;
}

function collectionWindows(collection: Collection, bounds: DutchContextBounds): DutchContextBounds[] {
  if (collection !== 'wegdeel' && collection !== 'vegetatieobject_punt') return [bounds];
  const [west, south, east, north] = bounds;
  const columns = Math.min(4, Math.ceil((east - west) / 250));
  const rows = Math.min(4, Math.ceil((north - south) / 250));
  const windows = Array.from({ length: rows * columns }, (_, i): DutchContextBounds => {
    const col = i % columns, row = Math.floor(i / columns);
    return [west + (east - west) * col / columns, south + (north - south) * row / rows,
      west + (east - west) * (col + 1) / columns, south + (north - south) * (row + 1) / rows];
  });
  // Spend the finite road/tree budget on the project centre before the fringe.
  const distance = (window: DutchContextBounds) => Math.hypot(window[0] + window[2] - west - east, window[1] + window[3] - south - north);
  return windows.sort((a, b) => distance(a) - distance(b));
}

async function readCollection(collection: Collection, bounds: DutchContextBounds, signal: AbortSignal,
  fetchPage: NonNullable<BgtContextOptions['fetch']>): Promise<CollectionResult> {
  const windows = collectionWindows(collection, bounds);
  const budget = { remaining: COLLECTION_BYTES[collection] * 1024, requests: windows.length === 1 ? 9 : 60 };
  const result: CollectionResult = { features: [], gaps: [], excluded: 0, pages: [], transport: { requests: 0, decodedBytes: 0 } };
  const features = new Map<string, BgtContextFeature>();
  const conflicts = new Set<string>();
  for (let i = 0; i < windows.length; i += 4) {
    const batch = windows.slice(i, i + 4);
    const pages = await Promise.all(batch.map(window => readWindow(collection, window, signal, fetchPage, budget)));
    for (const [index, page] of pages.entries()) {
      result.pages.push(...page.pages);
      result.gaps.push(...page.gaps.map(gap => windows.length > 1 ? { ...gap, bounds: batch[index] } : gap));
      result.transport.requests += page.transport.requests;
      result.transport.decodedBytes += page.transport.decodedBytes;
      result.excluded += page.excluded;
      for (const feature of page.features) {
        const previous = features.get(feature.localId);
        if (previous && (previous.id !== feature.id || previous.version !== feature.version)) {
          conflicts.add(feature.localId);
          features.delete(feature.localId);
        }
        if (!conflicts.has(feature.localId)) features.set(feature.localId, feature);
      }
    }
    if (i + 4 < windows.length && (signal.aborted || budget.remaining <= 0 || budget.requests <= 0)) {
      for (const skipped of windows.slice(i + 4)) {
        result.gaps.push({ collection, bounds: skipped, message: 'BGT window skipped after cancellation or collection budget exhaustion' });
      }
      break;
    }
  }
  if (conflicts.size) result.gaps.push({ collection, message: `${conflicts.size} conflicting active identities omitted` });
  result.features.push(...features.values());
  return result;
}

/** Bounded BGT footprint query. Full source rings are retained for caller-side clipping. */
export async function readBgtContext(options: BgtContextOptions): Promise<BgtContextResult> {
  const result: BgtContextResult = {
    crs: 'EPSG:28992', bounds: options.bounds,
    source: { datasetId: 'nl:bgt', attribution: BGT_CREDIT.text, license: 'CC0-1.0',
      termsUrl: BGT_CREDIT.termsUrl, pages: [] },
    features: [], gaps: [], excluded: 0, transport: { requests: 0, decodedBytes: 0 },
  };
  const [west, south, east, north] = options.bounds;
  if (!options.bounds.every(value => Number.isFinite(value) && Math.abs(value) <= 1000000)
    || east <= west || north <= south || east - west > 2000 || north - south > 2000) {
    result.gaps.push({ collection: null, message: 'Expected positive RD New bounds up to 2 km on each side' });
    return result;
  }
  const timeout = AbortSignal.timeout(15000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const collections = await Promise.all(COLLECTIONS.map(collection => readCollection(collection, options.bounds, signal, options.fetch ?? globalThis.fetch)));
  for (const collection of collections) {
    result.features.push(...collection.features);
    result.gaps.push(...collection.gaps);
    result.source.pages.push(...collection.pages);
    result.excluded += collection.excluded;
    result.transport.requests += collection.transport.requests;
    result.transport.decodedBytes += collection.transport.decodedBytes;
  }
  return result;
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { BudgetedFetcher } from '@ifc-lite/tiles3d';
import type { CityModelSource } from '../city-model.js';
import type { ContextSnapshotLayer } from '../snapshot-types.js';
import { bagObject, THREE_D_BAG_AREA_ATTRIBUTION, THREE_D_BAG_ID, THREE_D_BAG_ITEMS_URL, THREE_D_BAG_RIGHTS } from './three-d-bag.js';

const PAGE_LIMIT = 100;
const MAX_PAGES = 20;
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_VERTICES = 500_000;
const MAX_OBJECTS = 4000;
const TIMEOUT_MS = 30_000;
const CRS = 'https://www.opengis.net/def/crs/EPSG/0/7415';

export interface ThreeDBagAreaOptions {
  /** [west, south, east, north] in RD New metres, at most 2 km per side. */
  bounds: [number, number, number, number];
  signal?: AbortSignal;
  fetch?: typeof globalThis.fetch;
}

export interface ThreeDBagAreaResult {
  /** Independent CityJSON documents. Each retains its response page's quantization transform. */
  pages: Uint8Array[];
  source: CityModelSource;
  coverage: ContextSnapshotLayer['coverage'];
}

export function validateThreeDBagAreaBounds(bounds: unknown): asserts bounds is ThreeDBagAreaOptions['bounds'] {
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite)) throw new RangeError('Expected four finite RD New bounds');
  const [w, s, e, n] = bounds;
  if (w < -10_000 || s < 280_000 || e > 300_000 || n > 630_000 || e <= w || n <= s || e - w > 2000 || n - s > 2000) {
    throw new RangeError('3DBAG requires a positive Dutch RD New extent of at most 2 km per side');
  }
}

function array(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new TypeError(`3DBAG ${label} must be an array`);
  return value;
}

function triple(value: unknown): value is [number, number, number] {
  return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
}

/** CityJSON index rebasing. Rings, winding and quantized coordinates are preserved. */
function offsetBoundaries(value: unknown, base: number, length: number, depth = 0): unknown {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < length) return base + value;
  if (Array.isArray(value) && depth < 5) return value.map(child => offsetBoundaries(child, base, length, depth + 1));
  throw new TypeError('Invalid 3DBAG CityJSON boundary index or nesting');
}

function nextPage(links: unknown, bounds: number[], offset: number): URL | null {
  const next = array(links, 'links').map(link => bagObject(link, 'link')).filter(link => link.rel === 'next');
  if (!next.length) return null;
  if (next.length !== 1 || typeof next[0].href !== 'string') throw new Error('Ambiguous 3DBAG next link');
  const url = new URL(next[0].href, THREE_D_BAG_ITEMS_URL);
  const bbox = url.searchParams.get('bbox')?.split(',').map(Number);
  if (url.origin + url.pathname !== THREE_D_BAG_ITEMS_URL || url.username || url.password || url.hash
    || [...url.searchParams].length !== 3 || !bbox || bbox.length !== 4 || !bbox.every((v, i) => v === bounds[i])
    || url.searchParams.get('limit') !== String(PAGE_LIMIT) || url.searchParams.get('offset') !== String(offset + PAGE_LIMIT)) {
    throw new Error('3DBAG next link changed the query scope or pagination cursor');
  }
  return url;
}

function pageTransform(metadata: Record<string, unknown>) {
  const transform = bagObject(metadata.transform, 'page transform');
  const reference = bagObject(metadata.metadata, 'source metadata').referenceSystem;
  if (metadata.type !== 'CityJSON' || metadata.version !== '2.0'
    || (reference !== CRS && reference !== CRS.replace('https:', 'http:'))
    || !triple(transform.scale) || transform.scale.some(v => v <= 0) || !triple(transform.translate)) {
    throw new Error('3DBAG requires CityJSON 2.0 with a valid page transform and declared EPSG:7415 (RD New + NAP)');
  }
  return { scale: transform.scale, translate: transform.translate };
}

function addFeature(
  feature: Record<string, unknown>,
  id: string,
  vertices: unknown[],
  objects: Map<string, Record<string, unknown>>,
  seenObjects: Set<string>,
): boolean {
  const entries = Object.entries(bagObject(feature.CityObjects, 'CityObjects'));
  if (entries.length > 128 || !entries.some(([key]) => key === id) || seenObjects.size + entries.length > MAX_OBJECTS) {
    throw new Error('Invalid 3DBAG building hierarchy or object budget exceeded');
  }
  const source = array(feature.vertices, 'vertices');
  if (source.length > MAX_VERTICES || !source.every(vertex => triple(vertex) && vertex.every(Number.isSafeInteger))) {
    throw new Error('Invalid 3DBAG quantized vertices or vertex budget exceeded');
  }
  let hasLod22 = false;
  let missingPart = false;
  for (const [key, value] of entries) {
    const object = bagObject(value, 'CityObject');
    if (seenObjects.has(key) || (key === id ? object.type !== 'Building' : object.type !== 'BuildingPart')) {
      throw new Error('Conflicting 3DBAG object identity or unsupported CityObject type');
    }
    const geometries = array(object.geometry ?? [], 'geometry').map(value => bagObject(value, 'geometry'));
    const geometry = geometries.filter(g => g.lod === '2.2' || g.lod === 2.2).map(g => ({
      ...g, boundaries: offsetBoundaries(g.boundaries, vertices.length, source.length),
    }));
    hasLod22 ||= geometry.length > 0;
    missingPart ||= key !== id && geometry.length === 0;
    objects.set(key, { ...object, geometry });
    seenObjects.add(key);
  }
  for (const vertex of source) vertices.push(vertex);
  return hasLod22 && !missingPart;
}

/** Fetch a finite bbox. Failed transport or invalid pages fail the request; exhausted page capacity is explicit partial coverage. */
export async function fetchThreeDBagArea(options: ThreeDBagAreaOptions): Promise<ThreeDBagAreaResult> {
  validateThreeDBagAreaBounds(options.bounds);
  const bounds = [...options.bounds] as ThreeDBagAreaOptions['bounds'];
  const signal = AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(options.signal ? [options.signal] : [])]);
  const fetchPage = options.fetch ?? globalThis.fetch;
  const client = new BudgetedFetcher({
    maxRequests: MAX_PAGES, maxBytes: MAX_BYTES, timeoutMs: TIMEOUT_MS, signal,
    fetch: (url, init) => fetchPage(url, { ...init, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer' }),
  });
  const start = new URL(`${THREE_D_BAG_ITEMS_URL}?bbox=${bounds.join(',')}&limit=${PAGE_LIMIT}`);
  const parents = new Set<string>();
  const objects = new Set<string>();
  const matches = new Set<number>();
  const reasons: string[] = [];
  const pages: Uint8Array[] = [];
  const transforms: Array<ReturnType<typeof pageTransform>> = [];
  let offset = 1;
  let requests = 0;
  let totalVertices = 0;
  let assembledBytes = 0;
  let duplicates = 0;
  let missingLod = 0;
  let url: URL | null = start;
  while (url && requests < MAX_PAGES) {
    const raw = await client.get(url.href);
    signal.throwIfAborted();
    requests += 1;
    const page = bagObject(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)), 'area response');
    const features = array(page.features, 'features');
    const matched = page.numberMatched;
    if (page.type !== 'FeatureCollection' || features.length > PAGE_LIMIT || page.numberReturned !== features.length
      || typeof matched !== 'number' || !Number.isSafeInteger(matched) || matched < features.length) {
      throw new Error('Invalid 3DBAG area response counts or collection type');
    }
    matches.add(matched);
    const vertices: unknown[] = [];
    const cityObjects = new Map<string, Record<string, unknown>>();
    if (features.length) {
      const transform = pageTransform(bagObject(page.metadata, 'CityJSON header'));
      for (const value of features) {
        const feature = bagObject(value, 'CityJSON feature');
        const id = feature.id;
        if (feature.type !== 'CityJSONFeature' || typeof id !== 'string' || !THREE_D_BAG_ID.test(id)) {
          throw new Error('Invalid 3DBAG parent BAG identifier');
        }
        if (parents.has(id)) {
          duplicates += 1;
          continue;
        }
        parents.add(id);
        if (!addFeature(feature, id, vertices, cityObjects, objects)) missingLod += 1;
        if (totalVertices + vertices.length > MAX_VERTICES) throw new RangeError('3DBAG area vertex budget exceeded');
      }
      totalVertices += vertices.length;
      if (cityObjects.size) {
        const document = new TextEncoder().encode(JSON.stringify({
          type: 'CityJSON', version: '2.0', metadata: { referenceSystem: CRS }, transform,
          CityObjects: Object.fromEntries(cityObjects), vertices,
        }));
        assembledBytes += document.byteLength;
        if (assembledBytes > MAX_BYTES) throw new RangeError('3DBAG assembled CityJSON byte budget exceeded');
        pages.push(document);
        transforms.push(transform);
      }
    }
    url = nextPage(page.links, bounds, offset);
    offset += PAGE_LIMIT;
  }
  if (url) reasons.push(`3DBAG page budget reached after ${requests} requests.`);
  if (matches.size !== 1 || !matches.has(parents.size)) {
    reasons.push(`3DBAG reported ${[...matches].sort((a, b) => a - b).join(', ')} matches across pages and returned ${parents.size} unique parent buildings. Query coverage cannot be verified.`);
  }
  if (duplicates) reasons.push(`3DBAG repeated ${duplicates} parent IDs. The first occurrence of each was retained.`);
  if (missingLod) reasons.push(`${missingLod} buildings have missing LoD2.2 geometry for the building or a part.`);
  return {
    pages,
    source: {
      id: '3dbag:area', name: '3DBAG area.city.json', format: 'CityJSON', providerId: '3dbag', datasetId: THREE_D_BAG_AREA_ATTRIBUTION.datasetId, release: null,
      rights: { ...THREE_D_BAG_RIGHTS },
      attribution: [{ ...THREE_D_BAG_AREA_ATTRIBUTION, restrictions: [...THREE_D_BAG_AREA_ATTRIBUTION.restrictions] }],
      provenance: {
        apiUrl: start.href, pages: requests, uniqueParents: parents.size, uniqueParts: objects.size - parents.size,
        reportedMatches: [...matches].sort((a, b) => a - b), pageTransforms: transforms,
        changes: 'Page transforms and whole buildings retained. Feature vertex indices rebased within each page. Only LoD2.2 geometry retained; parent footprints excluded.',
      },
    },
    coverage: { status: reasons.length ? 'partial' : 'complete', requestedExtent: bounds, receivedExtent: reasons.length ? null : bounds, reasons },
  };
}

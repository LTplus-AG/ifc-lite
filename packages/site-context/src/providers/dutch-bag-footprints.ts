/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { BudgetedFetcher } from '@ifc-lite/tiles3d';
import type { ContextDatasetDescriptor } from '../catalog/types.js';
import type { ContextSnapshotLayer } from '../snapshot-types.js';
import { validateThreeDBagAreaBounds, type ThreeDBagAreaOptions } from './three-d-bag-area.js';
import { bagObject } from './three-d-bag.js';

const ENDPOINT = 'https://api.pdok.nl/kadaster/bag/ogc/v2/collections/pand/items';
const CRS = 'http://www.opengis.net/def/crs/EPSG/0/28992';
const PAGE_SIZE = 250;
const MAX_PAGES = 8;
const MAX_POINTS = 120_000;
/** Buildings that stand: in use or not, under conversion, or with a demolition permit that is not used yet. */
const STANDING = new Set(['Pand in gebruik', 'Pand in gebruik (niet ingemeten)', 'Pand buiten gebruik', 'Verbouwing pand', 'Sloopvergunning verleend']);

export const DUTCH_BAG_FOOTPRINTS_DATASET: ContextDatasetDescriptor = {
  providerId: 'pdok-kadaster', datasetId: 'bag-pand', adapterId: 'pdok-bag-footprints-v1', adapterRevision: '1',
  sourceRevision: 'live-api', release: null, layers: ['buildings'],
  coverage: { bounds: [[3.2, 50.7, 7.3, 53.7]], confidence: 'hint' },
  status: 'experimental', health: 'unknown', requiredCapabilities: ['bag-rd-footprints'],
  frame: { crs: 'EPSG:28992', verticalCrs: null, horizontalUnitToMetres: 1, verticalUnitToMetres: null, axes: null },
  attribution: [{ datasetId: 'bag-pand', text: 'Kadaster (LV-BAG) via PDOK', licence: 'Public Domain Mark 1.0',
    termsUrl: 'https://api.pdok.nl/kadaster/bag/ogc/v2?f=html&lang=en', restrictions: [], termsVerifiedOn: '2026-12-16' }],
  policyId: 'pdok-bag-pdm-1.0', rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' },
  endpoint: { urls: [ENDPOINT], hosts: ['api.pdok.nl'], credentialScope: null },
  quality: { geometry: 'Footprints of standing buildings; no elevation', placement: 'declared', acquiredOn: null },
  priority: 0, expectedWork: 2,
};

type Point = [number, number];
type Polygon = Point[][];
type Footprint = { parentId: string; status: string; polygons: Polygon[]; elevation: null };

function polygon(value: unknown, budget: { remaining: number }): value is Polygon {
  return Array.isArray(value) && value.length > 0 && value.every(ring => {
    if (!Array.isArray(ring) || ring.length < 4 || ring.length > budget.remaining) return false;
    budget.remaining -= ring.length;
    const first: unknown = ring[0];
    const last: unknown = ring[ring.length - 1];
    return Array.isArray(first) && Array.isArray(last) && first[0] === last[0] && first[1] === last[1] &&
      ring.every(point => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite) &&
        point[0] >= -10_000 && point[0] <= 300_000 && point[1] >= 280_000 && point[1] <= 630_000);
  });
}

/** BAG outlines of the buildings that stand today. No heights are declared. */
export async function readDutchBagFootprints(options: ThreeDBagAreaOptions) {
  validateThreeDBagAreaBounds(options.bounds);
  const bounds = options.bounds.slice() as ThreeDBagAreaOptions['bounds'];
  const reasons: string[] = [];
  const coverage: ContextSnapshotLayer['coverage'] = { status: 'unknown', requestedExtent: bounds, receivedExtent: null, reasons };
  const initial = new URL(ENDPOINT);
  const params = { bbox: bounds.join(','), 'bbox-crs': CRS, crs: CRS, f: 'json', limit: String(PAGE_SIZE) };
  initial.search = new URLSearchParams(params).toString();
  const deadline = AbortSignal.timeout(12_000);
  const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
  const client = new BudgetedFetcher({
    signal, maxRequests: MAX_PAGES, maxBytes: 4 * 1024 * 1024, timeoutMs: 12_000,
    fetch: async (url, init) => {
      const response = await (options.fetch ?? globalThis.fetch)(url, {
        ...init, cache: 'default', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
      });
      if (!response.ok || !response.body || response.headers.get('Content-Crs') !== `<${CRS}>`) {
        if (response.body) await response.body.cancel();
        throw new Error(response.ok ? 'BAG did not supply a readable RD New response' : `BAG returned HTTP ${response.status}`);
      }
      return response;
    },
  });
  const footprints = new Map<string, Footprint>();
  const cursors = new Set<string>();
  const vertices = { remaining: MAX_POINTS };
  let url: URL | null = initial;
  let excluded = 0, invalid = 0, pages = 0;
  const observed = new Set<string>();
  const totals = new Set<number>();
  while (url && pages < MAX_PAGES) {
    options.signal?.throwIfAborted();
    try {
      const page = bagObject(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await client.get(url.href))), 'BAG page');
      signal.throwIfAborted();
      if (page.type !== 'FeatureCollection' || !Array.isArray(page.features) || page.features.length > PAGE_SIZE ||
        page.numberReturned !== page.features.length || !Array.isArray(page.links) || page.links.length > 32) {
        throw new Error('BAG returned invalid page declarations');
      }
      if (page.numberMatched !== undefined) {
        const count = page.numberMatched;
        if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) totals.add(count);
        else reasons.push('BAG supplied an invalid match count.');
      }
      for (const value of page.features) {
        try {
          const item = bagObject(value, 'BAG feature');
          const props = bagObject(item.properties, 'BAG properties');
          if (item.type !== 'Feature' || typeof props.identificatie !== 'string' || !/^\d{16}$/.test(props.identificatie) ||
            typeof props.status !== 'string') throw new Error('Invalid BAG identity or status');
          const parentId = `NL.IMBAG.Pand.${props.identificatie}`;
          if (observed.has(parentId)) throw new Error('Repeated BAG identity');
          observed.add(parentId);
          if (!STANDING.has(props.status)) { excluded += 1; continue; }
          const geometry = bagObject(item.geometry, 'BAG geometry');
          const parts = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.type === 'MultiPolygon' ? geometry.coordinates : null;
          if (!Array.isArray(parts) || parts.length === 0 || !parts.every(part => polygon(part, vertices))) throw new Error('Invalid or oversized BAG polygon');
          footprints.set(parentId, { parentId, status: props.status, polygons: parts, elevation: null });
        } catch (error) { // Invalid records contribute to the explicit coverage gap below.
          if (!(error instanceof Error)) throw error;
          invalid += 1;
        }
      }
      pages += 1;
      const links = page.links.map(value => bagObject(value, 'BAG link')).filter(link => link.rel === 'next');
      if (!links.length) { url = null; continue; }
      if (links.length !== 1 || typeof links[0].href !== 'string' || links[0].href.length > 2048) throw new Error('Invalid BAG continuation');
      const next = new URL(links[0].href);
      const cursor = next.searchParams.get('cursor');
      if (next.origin + next.pathname !== ENDPOINT || next.username || next.password || next.hash ||
        [...next.searchParams.keys()].length !== 6 || Object.entries(params).some(([key, value]) => next.searchParams.get(key) !== value) ||
        !cursor || cursor.length > 256 || cursors.has(cursor)) throw new Error('BAG continuation left the original query or repeated a cursor');
      cursors.add(cursor);
      url = next;
    } catch (error) {
      options.signal?.throwIfAborted();
      reasons.push((error instanceof Error ? error.message : 'BAG request failed').slice(0, 240));
      break;
    }
  }
  options.signal?.throwIfAborted();
  if (url && pages === MAX_PAGES && !reasons.length) reasons.push('BAG pagination reached its page budget.');
  if (totals.size && (totals.size !== 1 || !totals.has(observed.size))) {
    reasons.push(`BAG reported ${[...totals].join(', ')} matches but returned ${observed.size} distinct buildings.`);
  }
  if (invalid) reasons.push(`BAG omitted ${invalid} invalid, repeated, or oversized features.`);
  if (!observed.size && !reasons.length) reasons.push('BAG returned no records; local footprint coverage is unverified.');
  if (!reasons.length) { coverage.status = 'complete'; coverage.receivedExtent = bounds; }
  else if (footprints.size) coverage.status = 'partial';
  return {
    horizontalCrs: 'EPSG:28992' as const,
    verticalCrs: null,
    source: { ...structuredClone(DUTCH_BAG_FOOTPRINTS_DATASET), queryUrl: initial.href },
    footprints: [...footprints.values()].sort((a, b) => a.parentId.localeCompare(b.parentId)),
    coverage, receipt: { pages, requests: client.stats.requests, bytes: client.stats.bytes, excluded, invalid },
  };
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { BudgetedFetcher } from '@ifc-lite/tiles3d';
import type { CityModelSource } from '../city-model.js';
import type { ContextSnapshotLayer } from '../snapshot-types.js';
import { assembleAreaPage, nextPage, readAreaPage, type BagBounds } from './three-d-bag-area-page.js';
import { AreaPageLimit, areaMetadataLimit } from './three-d-bag-area-work.js';
import { THREE_D_BAG_AREA_ATTRIBUTION, THREE_D_BAG_ITEMS_URL, THREE_D_BAG_RIGHTS } from './three-d-bag.js';

const PAGE_LIMIT = 100;
const SMALL_PAGE_LIMIT = 25;
const MAX_REQUESTS = 20;
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const MAX_VERTICES = 500_000;
const MAX_OBJECTS = 4000;
const MAX_BOUNDARY_INDICES = 400_000;
// A page takes one to three seconds, and close to 20 when the service is slow, whatever its size.
const TIMEOUT_MS = 60_000;
const PAGE_TIMEOUT_MS = 30_000;
// Native coverage envelope from the publisher's /collections/pand metadata.
// This is a request guard; it does not establish land or data coverage within the rectangle.
const COLLECTION_EXTENT: BagBounds = [10000, 306250, 287760, 623690];

/** More matches than this never fit into the requests. The service counts about two matches for each building. */
const MAX_WHOLE_AREA_MATCHES = MAX_REQUESTS * PAGE_LIMIT;

/** Start of the error for an area that `requireAll` refuses. */
export const THREE_D_BAG_AREA_INCOMPLETE = 'The 3DBAG buildings of this area cannot be loaded completely.';

export interface ThreeDBagAreaOptions {
  /** [west, south, east, north] in RD New metres, at most 2 km per side. */
  bounds: BagBounds;
  /**
   * Fail with {@link THREE_D_BAG_AREA_INCOMPLETE} if the area exceeds the collection extent or buildings would be
   * left out. Missing LoD2.2 geometry and counts that cannot be verified are still only reported.
   */
  requireAll?: boolean;
  signal?: AbortSignal;
  fetch?: typeof globalThis.fetch;
}

export interface ThreeDBagAreaResult {
  /** Independent CityJSON documents. Each retains its response page's quantization transform. */
  pages: Uint8Array[];
  source: CityModelSource;
  coverage: ContextSnapshotLayer['coverage'];
}

export function validateThreeDBagAreaBounds(bounds: unknown): asserts bounds is BagBounds {
  if (!Array.isArray(bounds) || bounds.length !== 4 || !Array.from(bounds).every(Number.isFinite)) throw new RangeError('Expected four finite RD New bounds');
  const [w, s, e, n] = bounds;
  if (w < -10_000 || s < 280_000 || e > 300_000 || n > 630_000 || e <= w || n <= s || e - w > 2000 || n - s > 2000) {
    throw new RangeError('3DBAG requires a positive Dutch RD New extent of at most 2 km per side');
  }
}

function clippedBounds([w, s, e, n]: BagBounds): BagBounds | null {
  const [cw, cs, ce, cn] = COLLECTION_EXTENT;
  const clipped: BagBounds = [Math.max(w, cw), Math.max(s, cs), Math.min(e, ce), Math.min(n, cn)];
  return clipped[0] < clipped[2] && clipped[1] < clipped[3] ? clipped : null;
}

function quadrants([w, s, e, n]: BagBounds): BagBounds[] {
  const x = w + (e - w) / 2;
  const y = s + (n - s) / 2;
  return [[w, s, x, y], [x, s, e, y], [w, y, x, n], [x, y, e, n]];
}

function startUrl(bounds: BagBounds, limit: number): URL {
  return new URL(`${THREE_D_BAG_ITEMS_URL}?bbox=${bounds.join(',')}&limit=${limit}`);
}

interface WindowQuery {
  bounds: BagBounds;
  url: URL;
  limit: number;
  offset: number;
  matches: Set<number>;
  parents: Set<string>;
  pages: number;
  terminal: boolean;
}

function windowQuery(bounds: BagBounds, limit = PAGE_LIMIT): WindowQuery {
  return { bounds, url: startUrl(bounds, limit), limit, offset: 1, matches: new Set(), parents: new Set(), pages: 0, terminal: false };
}

function label(window: WindowQuery): string {
  return `RD New [${window.bounds.join(', ')}]`;
}

interface RequestBudget {
  requests: number;
  admittedBytes: number;
  chargedBytes: number;
  fetch: typeof globalThis.fetch;
  signal: AbortSignal;
}

class UpstreamStatus extends Error {
  constructor(readonly status: number) {
    super(`3DBAG API returned HTTP ${status}`);
  }
}

async function readPage(url: URL, budget: RequestBudget): Promise<Uint8Array> {
  const maxBytes = Math.min(MAX_PAGE_BYTES, MAX_BYTES - budget.chargedBytes);
  const client = new BudgetedFetcher({
    maxRequests: 1, maxBytes, timeoutMs: PAGE_TIMEOUT_MS, signal: budget.signal,
    fetch: async (href, init) => {
      const response = await budget.fetch(href, { ...init, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
      if (!response.ok) {
        if (response.body) await response.body.cancel();
        throw new UpstreamStatus(response.status);
      }
      if (!response.body) throw new Error('3DBAG response has no bounded readable body');
      return response;
    },
  });
  budget.requests += 1;
  let refusedBytes = false;
  try {
    return await client.get(url.href);
  } catch (error) {
    if (error instanceof Error && error.name === 'BudgetExhaustedError') {
      refusedBytes = true;
      throw new AreaPageLimit('3DBAG response exceeds its decoded byte cap');
    }
    if (error instanceof UpstreamStatus && error.status === 413) throw new AreaPageLimit(error.message);
    throw error;
  } finally {
    budget.admittedBytes += client.stats.bytes;
    budget.chargedBytes += refusedBytes ? maxBytes : client.stats.bytes;
  }
}

function windowReceipt(window: WindowQuery): string | null {
  if (!window.parents.size && window.matches.has(0)) return `3DBAG returned no buildings in ${label(window)}. An empty response does not establish source coverage.`;
  if (window.matches.size === 1 && window.matches.has(window.parents.size)) return null;
  return `3DBAG reported ${sortedMatches(window.matches).join(', ')} matches in ${label(window)} and returned ${window.parents.size} unique parent buildings. Query coverage cannot be verified.`;
}

function sortedMatches(matches: Set<number>): number[] {
  return [...matches].sort((a, b) => a - b);
}

/** Fetch and admit finite CityJSON pages under one budget, preserving complete pages if later work fails. */
export async function fetchThreeDBagArea(options: ThreeDBagAreaOptions): Promise<ThreeDBagAreaResult> {
  validateThreeDBagAreaBounds(options.bounds);
  options.signal?.throwIfAborted();
  const bounds: BagBounds = [...options.bounds];
  const clipped = clippedBounds(bounds);
  const reasons: string[] = [];
  if (!clipped || clipped.some((v, i) => v !== bounds[i])) {
    const reason = 'Part or all of the request falls outside the published 3DBAG collection extent.';
    if (options.requireAll) throw new Error(`${THREE_D_BAG_AREA_INCOMPLETE} ${reason}`);
    reasons.push(reason);
  }
  const signal = AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(options.signal ? [options.signal] : [])]);
  const budget: RequestBudget = { requests: 0, admittedBytes: 0, chargedBytes: 0, fetch: options.fetch ?? globalThis.fetch.bind(globalThis), signal };
  const pending = clipped ? [windowQuery(clipped)] : [];
  const parents = new Map<string, string[]>();
  const objects = new Set<string>();
  const reportedMatches = new Set<number>();
  const pages: Uint8Array[] = [];
  const transforms = [];
  const windows = new Map(pending.map(window => [window.bounds.join(','), window]));
  let accepted = 0;
  let split = false;
  let pageLimitFallbacks = 0;
  let totalVertices = 0;
  let totalIndices = 0;
  let assembledBytes = 0;
  let metadataWork = 0;
  let duplicates = 0;
  let overlaps = 0;
  let membershipConflicts = 0;
  let missingLod = 0;
  let omitted = false;

  while (pending.length && budget.requests < MAX_REQUESTS && budget.chargedBytes < MAX_BYTES && !signal.aborted
    && !(options.requireAll && omitted)) {
    const window = pending.shift()!;
    const unstarted = window.offset === 1;
    try {
      const receipt = readAreaPage(await readPage(window.url, budget), window.limit);
      signal.throwIfAborted();
      reportedMatches.add(receipt.matched);
      if (options.requireAll && receipt.matched > MAX_WHOLE_AREA_MATCHES) {
        reasons.push(`3DBAG reported ${receipt.matched} matches in ${label(window)}; more than ${MAX_WHOLE_AREA_MATCHES} cannot be loaded.`);
        omitted = true;
        break;
      }
      const next = nextPage(receipt.page.links, window.bounds, window.offset, window.limit);
      // Sample the exact request first. Split once when its advertised rows cannot fit in the remaining
      // requests. Round-robin cursors then give each quadrant admission time under the same ledger.
      const [w, s, e, n] = window.bounds;
      if (!split && window.bounds === clipped && unstarted && next && e - w >= 2 && n - s >= 2
        && receipt.matched > window.limit * (MAX_REQUESTS - budget.requests + 1)) {
        const children = quadrants(window.bounds).map(bounds => windowQuery(bounds, window.limit));
        windows.delete(window.bounds.join(','));
        for (const child of children) windows.set(child.bounds.join(','), child);
        pending.push(...children);
        split = true;
        continue;
      }
      const assembled = assembleAreaPage(receipt, parents, objects, window.parents, areaMetadataLimit(objects.size) - metadataWork);
      if (assembledBytes + (assembled.bytes?.byteLength ?? 0) > MAX_BYTES
        || totalVertices + assembled.vertices.length > MAX_VERTICES || totalIndices + assembled.indices > MAX_BOUNDARY_INDICES
        || objects.size + assembled.objects.size > MAX_OBJECTS) {
        reasons.push(`3DBAG area geometry budget reached at ${label(window)}; that page and remaining work were omitted.`);
        omitted = true;
        break;
      }
      if (!assembled.omittedForMetadata || assembled.bytes) accepted += 1;
      if (!assembled.omittedForMetadata || assembled.bytes) window.pages += 1;
      window.matches.add(receipt.matched);
      for (const parent of assembled.observed) window.parents.add(parent);
      for (const [id, keys] of assembled.parents) parents.set(id, keys);
      for (const object of assembled.objects.keys()) objects.add(object);
      totalVertices += assembled.vertices.length;
      metadataWork += assembled.metadataWork;
      totalIndices += assembled.indices;
      missingLod += assembled.missingLod;
      duplicates += assembled.cursorDuplicates;
      overlaps += assembled.windowOverlaps;
      membershipConflicts += assembled.membershipConflicts;
      if (assembled.bytes) {
        pages.push(assembled.bytes);
        transforms.push(assembled.transform);
        assembledBytes += assembled.bytes.byteLength;
      }
      if (assembled.omittedForMetadata) {
        reasons.push(`3DBAG snapshot metadata work budget reached at ${label(window)}; ${assembled.omittedForMetadata} parent groups and any remaining pages were omitted.`);
        omitted = true;
        break;
      }
      if (next) {
        window.url = next;
        window.offset += window.limit;
        pending.push(window);
      } else {
        window.terminal = true;
        const reason = windowReceipt(window);
        if (reason) reasons.push(reason);
      }
    } catch (error) {
      options.signal?.throwIfAborted();
      if (unstarted && error instanceof AreaPageLimit && window.limit === PAGE_LIMIT && !signal.aborted && budget.chargedBytes < MAX_BYTES && budget.requests < MAX_REQUESTS) {
        pageLimitFallbacks += 1;
        const smaller = windowQuery(window.bounds, SMALL_PAGE_LIMIT);
        windows.set(window.bounds.join(','), smaller);
        pending.push(smaller);
        continue;
      }
      // A throttled or unavailable upstream must not fan out into more requests.
      const detail = signal.aborted ? 'area time budget reached' : error instanceof Error ? error.message : String(error);
      if (!accepted && !pending.length) throw new Error(detail, { cause: error });
      reasons.push(`3DBAG omitted work in ${label(window)} at offset ${window.offset}: ${detail}`.slice(0, 512));
      omitted = true;
      if (signal.aborted || (error instanceof UpstreamStatus && (error.status === 429 || error.status >= 500))) break;
    }
  }
  options.signal?.throwIfAborted();
  if (pending.length) {
    const cause = signal.aborted ? 'time budget' : budget.requests >= MAX_REQUESTS ? 'request budget'
      : budget.chargedBytes >= MAX_BYTES ? 'transfer budget' : 'early stop';
    reasons.push(`3DBAG ${cause} left ${pending.length} query window(s) unfinished after ${budget.requests} requests.`);
  }
  if (options.requireAll && (omitted || pending.length)) throw new Error(`${THREE_D_BAG_AREA_INCOMPLETE} ${reasons.join(' ')}`);
  if (duplicates) reasons.push(`3DBAG repeated ${duplicates} parent IDs within a query. The first occurrence was retained.`);
  if (missingLod) reasons.push(`${missingLod} buildings have missing LoD2.2 geometry for the building or a part.`);
  if (membershipConflicts) reasons.push(`3DBAG returned conflicting parts for ${membershipConflicts} repeated parent observations. The first whole building was retained.`);
  return {
    pages,
    source: {
      id: '3dbag:area', name: '3DBAG area.city.json', format: 'CityJSON', providerId: '3dbag', datasetId: THREE_D_BAG_AREA_ATTRIBUTION.datasetId, release: null,
      rights: { ...THREE_D_BAG_RIGHTS },
      attribution: [{ ...THREE_D_BAG_AREA_ATTRIBUTION, restrictions: [...THREE_D_BAG_AREA_ATTRIBUTION.restrictions] }],
      provenance: {
        apiUrl: startUrl(clipped ?? bounds, PAGE_LIMIT).href, pages: accepted, requests: budget.requests,
        admittedBytes: budget.admittedBytes, chargedBytes: budget.chargedBytes, assembledBytes, totalVertices, totalIndices, metadataWork,
        uniqueParents: parents.size, uniqueParts: objects.size - parents.size, reportedMatches: sortedMatches(reportedMatches),
        pageTransforms: transforms, split, pageLimitFallbacks, overlaps, cache: 'unversioned-live-no-store',
        windows: [...windows.values()].map(window => ({
          bounds: window.bounds, pages: window.pages, limit: window.limit, terminal: window.terminal,
          reportedMatches: sortedMatches(window.matches), uniqueParents: window.parents.size,
          status: !window.parents.size ? 'unknown' : window.terminal && !windowReceipt(window) ? 'complete' : 'partial',
        })),
        changes: 'Page transforms and whole buildings retained. Feature vertex indices rebased within each page. Only LoD2.2 geometry retained; parent footprints excluded.',
      },
    },
    coverage: {
      status: reasons.length ? parents.size ? 'partial' : 'unknown' : 'complete',
      requestedExtent: bounds, receivedExtent: reasons.length ? null : bounds, reasons,
    },
  };
}

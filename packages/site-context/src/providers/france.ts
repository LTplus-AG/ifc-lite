/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { yieldToTimer } from '@ifc-lite/data/yield';
import { BudgetedFetcher } from '@ifc-lite/tiles3d';
import type { ContextBounds, ContextDatasetDescriptor } from '../catalog/types.js';
import { buildTerrainMeshes, sampleTerrain, type TerrainGrid } from '../terrain-mesh.js';
import { jsonObject, spend } from '../snapshot-validation-data.js';
import type { ContextSnapshot, ContextSnapshotLayer, ContextSnapshotSource } from '../snapshot-types.js';
import { buildFranceBuilding, franceBuildingIdentity, FranceFootprintBudgetError, FRANCE_MAX_VERTICES } from './france-buildings.js';
import { creditLastUpdate, FRANCE_CONTEXT_DATASETS, FRANCE_FRAME, FRANCE_WFS } from './france-catalog.js';
import { FranceResponseCache } from './france-cache.js';
import { resolveFranceBounds } from './france-bounds.js';
import { parseFranceWfsPage } from './france-wfs.js';
import { decodeFranceTerrain, franceTerrainWindow } from './france-terrain.js';

const PAGE_SIZE = 500;
const PAGE_LIMIT = 24;
const TILE_PAGE_LIMIT = 4;
const TILE_SIZE = 750;
const CONCURRENCY = 3;
// Leave room in v2's 2,000,000-unit JSON validation budget for the sources and terrain layer.
const BUILDING_METADATA_BUDGET = 1_900_000;
const DENSE_PAGE_SIZE = 1500;
const BUILDING_FIELDS = 'cleabs,usage_1,hauteur,altitude_minimale_sol,altitude_minimale_toit,altitude_maximale_toit,methode_d_acquisition_altimetrique,precision_altimetrique,date_modification,geometrie';
const MAX_BYTES = 16 * 1024 * 1024;
const TIMEOUT = 30_000;
/** With several windows, so that a hanging one leaves the others their time. */
const WINDOW_TIMEOUT = 7_000;
const cache = new FranceResponseCache(16, 16 * 1024 * 1024);
type FranceLayer = 'buildings' | 'terrain';

export interface FranceContextOptions {
  /** West/south/east/north in Lambert-93 metres; each side 4–2000 m. */
  bounds: ContextBounds;
  layers?: readonly FranceLayer[];
  signal?: AbortSignal;
  /** Optional injected transport for replay or measurement. Bypasses the shared live cache. */
  fetch?: typeof globalThis.fetch;
  cache?: 'session' | 'bypass';
}

function makeLayer(kind: FranceLayer, bounds: ContextBounds, descriptor: ContextDatasetDescriptor): ContextSnapshotLayer {
  return { kind, features: [], attribution: descriptor.attribution, issues: [], complete: false,
    coverage: { status: 'partial', requestedExtent: bounds, receivedExtent: null, reasons: [] } };
}

function gap(layer: ContextSnapshotLayer, code: string, message: string, count?: number) {
  layer.coverage.reasons.push(message);
  layer.issues.push({ code, severity: 'warning', message, ...(count === undefined ? {} : { count }) });
}

function completeIfCovered(layer: ContextSnapshotLayer, received: ContextBounds) {
  if (layer.coverage.reasons.length) return;
  layer.complete = true;
  layer.coverage.status = 'complete';
  layer.coverage.receivedExtent = received;
}

function source(descriptor: ContextDatasetDescriptor, url: string): ContextSnapshotSource {
  return { id: `ign:${descriptor.datasetId}`, providerId: descriptor.providerId, datasetId: descriptor.datasetId,
    release: null, frame: descriptor.frame, rights: descriptor.rights,
    operation: { kind: 'identity', description: 'Lambert-93 east/north metres and mainland NGF-IGN69 normal heights.',
      accuracyMetres: null },
    provenance: { url, adapterRevision: descriptor.adapterRevision, sourceRevision: descriptor.sourceRevision } };
}

function pageUrl(bounds: ContextBounds, index: number, dense: boolean): string {
  const params = new URLSearchParams({ SERVICE: 'WFS', VERSION: '2.0.0', REQUEST: 'GetFeature',
    TYPENAMES: 'BDTOPO_V3:batiment', OUTPUTFORMAT: 'application/json', SRSNAME: 'EPSG:2154',
    BBOX: `${bounds.join(',')},EPSG:2154`, COUNT: String(dense ? DENSE_PAGE_SIZE : PAGE_SIZE), SORTBY: 'cleabs' });
  if (dense) params.set('PROPERTYNAME', BUILDING_FIELDS);
  if (index) params.set('STARTINDEX', String(index));
  return `${FRANCE_WFS}?${params}`;
}

function describeError(err: unknown) {
  // Provider/XML errors do not belong in a document. Transport errors are local and short.
  return err instanceof Error ? err.message.slice(0, 300) : 'Unknown provider error';
}

function axisCuts(min: number, max: number): number[] {
  const cuts = [min];
  if (max - min > 800) {
    for (let cut = (Math.floor(min / TILE_SIZE) + 1) * TILE_SIZE; cut < max; cut += TILE_SIZE) cuts.push(cut);
  }
  return [...cuts, max];
}

function buildingWindows([west, south, east, north]: ContextBounds): ContextBounds[] {
  const xs = axisCuts(west, east);
  const ys = axisCuts(south, north);
  const x = (west + east) / 2;
  const y = (south + north) / 2;
  const windows: { bounds: ContextBounds; centre: boolean; distance: number }[] = [];
  for (let row = 1; row < ys.length; row++) {
    for (let col = 1; col < xs.length; col++) {
      const bounds: ContextBounds = [xs[col - 1], ys[row - 1], xs[col], ys[row]];
      windows.push({ bounds, centre: x >= bounds[0] && x < bounds[2] && y >= bounds[1] && y < bounds[3],
        distance: Math.hypot((bounds[0] + bounds[2]) / 2 - x, (bounds[1] + bounds[3]) / 2 - y) });
    }
  }
  return windows.sort((a, b) => Number(b.centre) - Number(a.centre) || a.distance - b.distance).map(window => window.bounds);
}

async function readBuildingWindow(bounds: ContextBounds, dense: boolean, client: BudgetedFetcher, allowCache: boolean,
  signal: AbortSignal, caller?: AbortSignal) {
  const key = `ign-france-v1/3:${pageUrl(bounds, 0, dense)}`;
  const hit = allowCache ? cache.read(key) : undefined;
  const observation = { bounds, matched: null as number | null, rows: 0, complete: false, cacheHit: Boolean(hit) };
  const pages: Uint8Array[] = [];
  const stamps: string[] = [];
  const features = new Map<string, ReturnType<typeof franceBuildingIdentity>>();
  let invalid = 0;
  let duplicates = 0;
  let failure: string | null = null;
  const pageLimit = dense ? TILE_PAGE_LIMIT : PAGE_LIMIT;
  try {
    for (let i = 0; i < pageLimit; i++) {
      signal.throwIfAborted();
      const payload = hit?.pages[i] ?? await client.get(pageUrl(bounds, observation.rows, dense));
      const page = parseFranceWfsPage(payload, dense ? DENSE_PAGE_SIZE : PAGE_SIZE);
      if (observation.matched !== null && page.matched !== observation.matched) throw new Error('BD TOPO changed its match count while paging a window');
      const rows = observation.rows + page.features.length;
      if (page.matched !== null && (rows > page.matched || rows < page.matched && !page.features.length)) {
        throw new Error('BD TOPO returned an inconsistent window row count');
      }
      observation.matched = page.matched;
      observation.rows = rows;
      if (page.timestamp) stamps.push(page.timestamp);
      pages.push(payload);
      for (const item of page.features) {
        try {
          const feature = franceBuildingIdentity(item);
          if (features.has(feature.id)) duplicates++;
          else features.set(feature.id, feature);
        } catch {
          invalid++;
        }
      }
      observation.complete = rows === page.matched || (page.matched === null && !page.features.length);
      if (observation.complete) break;
      await yieldToTimer();
    }
  } catch (err) {
    caller?.throwIfAborted();
    failure = describeError(err);
  }
  const capped = !observation.complete && !failure;
  if (allowCache && !hit && !failure && !duplicates && !invalid) cache.write(key, pages, Date.now());
  return { observation, features, stamps, invalid, duplicates, capped, failure, readOn: hit?.readOn ?? Date.now() };
}

async function readBuildings(windows: ContextBounds[], bounds: ContextBounds, layer: ContextSnapshotLayer,
  src: ContextSnapshotSource, terrain: Promise<TerrainGrid | undefined>, client: BudgetedFetcher, allowCache: boolean,
  signal: AbortSignal, caller?: AbortSignal) {
  const ids = new Set<string>();
  const stamps: string[] = [];
  const observations = [];
  const failures = new Set<string>();
  let raw = 0, missing = 0, invalid = 0, duplicates = 0, overlap = 0, usedVertices = 0, cachedWindows = 0, capped = 0;
  let lastRead = 0;
  let admissionLimit: 'vertices' | 'metadata' | null = null;
  const metadataBudget = { remaining: BUILDING_METADATA_BUDGET };
  // Hanging terrain may hold up the other windows once, no longer than one window may take.
  let late: ReturnType<typeof setTimeout> | undefined;
  const ground = windows.length === 1 ? [terrain]
    : [terrain, new Promise<undefined>(done => { late = setTimeout(() => done(undefined), WINDOW_TIMEOUT); })];
  for (let i = 0; i < windows.length && !admissionLimit; i += CONCURRENCY) {
    // Read a small batch concurrently but admit it in geographic priority order.
    const batch = await Promise.all(windows.slice(i, i + CONCURRENCY).map(window =>
      readBuildingWindow(window, windows.length > 1, client, allowCache, signal, caller)));
    const grid = await Promise.race(ground);
    for (const item of batch) {
      caller?.throwIfAborted();
      observations.push(item.observation);
      stamps.push(...item.stamps);
      lastRead = Math.max(lastRead, item.readOn);
      raw += item.observation.rows;
      invalid += item.invalid;
      duplicates += item.duplicates;
      capped += Number(item.capped);
      cachedWindows += Number(item.observation.cacheHit);
      if (item.failure) failures.add(item.failure);
      if (admissionLimit) continue;
      for (const input of item.features.values()) {
        if (ids.has(input.id)) { overlap++; continue; }
        ids.add(input.id);
        try {
          const result = buildFranceBuilding(input, src.id, FRANCE_MAX_VERTICES - usedVertices, grid);
          spend(metadataBudget, 1);
          jsonObject(result.feature.attributes, 'IGN building attributes', metadataBudget);
          jsonObject(result.feature.provenance, 'IGN building provenance', metadataBudget);
          usedVertices += result.vertices;
          if (!result.feature.mesh) missing++;
          layer.features.push(result.feature);
        } catch (err) {
          if (err instanceof FranceFootprintBudgetError) { admissionLimit = 'vertices'; break; }
          if (metadataBudget.remaining < 0) { admissionLimit = 'metadata'; break; }
          invalid++;
        }
      }
      // Yield between windows so cached or already-fetched neighbours can be cancelled.
      await yieldToTimer();
    }
    if (signal.aborted) break;
  }
  clearTimeout(late);
  const reachedEnd = observations.length === windows.length && observations.every(window => window.complete);
  if (admissionLimit || capped || (!reachedEnd && client.exhausted())) {
    gap(layer, 'ign-buildings-budget', 'BD TOPO reached its request, window page, byte, footprint or metadata budget.');
  }
  for (const failure of failures) gap(layer, 'ign-buildings-incomplete', failure);
  if (!reachedEnd && !layer.coverage.reasons.length) gap(layer, 'ign-buildings-incomplete', 'BD TOPO did not finish the area query.');
  if (reachedEnd && raw === 0) gap(layer, 'ign-buildings-empty', 'BD TOPO returned no buildings; local source coverage is unconfirmed.');
  if (duplicates) gap(layer, 'ign-buildings-duplicate', 'Duplicate CLEABS within a query window were deduplicated; the live query may have changed.', duplicates);
  if (invalid) gap(layer, 'ign-buildings-invalid', 'Some BD TOPO footprints could not be meshed.', invalid);
  if (missing) gap(layer, 'ign-buildings-missing-height', 'Some BD TOPO footprints lack a usable height or base and have no volume.', missing);
  src.provenance.geometry = 'Flat footprint extrusion using declared height to the highest gutter.';
  src.provenance.featureBaseCodes = { default: 'Source altitude_minimale_sol when no feature base override is present',
    RGE_ALTI: 'Ground sampled at the first exterior vertex', unavailable: 'Null; feature origin Z is a placeholder.' };
  src.provenance.responseTimestamps = stamps;
  src.provenance.retrievedOn = lastRead ? new Date(lastRead).toISOString() : null;
  layer.provenance = { matched: windows.length === 1 ? observations[0]?.matched ?? null : null, received: raw,
    cacheHit: observations.length > 0 && cachedWindows === observations.length, cachedWindows, requestedWindows: windows.length,
    usedFootprintVertices: usedVertices, admissionLimit, overlapRows: overlap, windows: observations };
  completeIfCovered(layer, bounds);
}

async function readTerrain(bounds: ContextBounds, layer: ContextSnapshotLayer, src: ContextSnapshotSource,
  client: BudgetedFetcher, allowCache: boolean, signal: AbortSignal, caller?: AbortSignal): Promise<TerrainGrid | undefined> {
  const window = franceTerrainWindow(bounds);
  const key = `ign-france-v1:${window.url}`;
  const hit = allowCache ? cache.read(key) : undefined;
  try {
    signal.throwIfAborted();
    const bytes = hit?.pages[0] ?? await client.get(window.url);
    signal.throwIfAborted();
    const grid = decodeFranceTerrain(bytes, window);
    const meshes = buildTerrainMeshes(grid, 0);
    if (!meshes.chunks.length) gap(layer, 'ign-terrain-empty', 'RGE ALTI returned no complete terrain cells for this area.');
    else if (meshes.droppedCells) gap(layer, 'ign-terrain-nodata', 'Cells with missing RGE ALTI samples were omitted.', meshes.droppedCells);
    for (const chunk of meshes.chunks) {
      const objectId = `${window.extent.join(',')}:${window.resolution}:${chunk.row}:${chunk.col}`;
      layer.features.push({ id: `terrain:ign:${objectId}`, sourceId: src.id, sourceObjectId: objectId,
        name: 'RGE ALTI bare earth', ifcType: 'IfcGeographicElement', origin: chunk.origin,
        mesh: chunk.mesh, attributes: {}, provenance: { cells: chunk.cells } });
    }
    if (allowCache && !hit && meshes.chunks.length) cache.write(key, [bytes], Date.now());
    src.provenance.retrievedOn = new Date(hit?.readOn ?? Date.now()).toISOString();
    layer.provenance = { cacheHit: Boolean(hit), samplingMetres: window.resolution,
      width: window.width, height: window.height, rasterExtent: window.extent };
    completeIfCovered(layer, window.extent);
    return grid;
  } catch (err) {
    caller?.throwIfAborted();
    gap(layer, 'ign-terrain-unavailable', describeError(err));
    return undefined;
  }
}

/** Worker-safe bounded IGN request. Unavailable layers remain explicit so the caller can retain its baseline. */
export async function fetchFranceContext(options: FranceContextOptions): Promise<ContextSnapshot> {
  options.signal?.throwIfAborted();
  const bounds: ContextBounds = Array.isArray(options.bounds) ? [...options.bounds] : options.bounds;
  await resolveFranceBounds(bounds);
  options.signal?.throwIfAborted();
  const requested = new Set(options.layers ?? ['terrain', 'buildings']);
  if (!requested.size || [...requested].some(kind => kind !== 'buildings' && kind !== 'terrain')) throw new RangeError('Expected terrain and/or buildings');
  const signal = AbortSignal.any([AbortSignal.timeout(TIMEOUT), ...(options.signal ? [options.signal] : [])]);
  const allowCache = !options.fetch && options.cache !== 'bypass';
  const fetchPage = options.fetch ?? globalThis.fetch;
  const makeClient = (maxBytes: number, maxRequests: number, timeoutMs = TIMEOUT) => new BudgetedFetcher({ maxBytes, maxRequests,
    timeoutMs, signal, fetch: async (url, init) => {
      const response = await fetchPage(url, { ...init, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
      if (response.ok) {
        const expected = url.startsWith(FRANCE_WFS) ? 'application/json' : 'image/x-bil';
        if (!response.headers.get('content-type')?.toLowerCase().startsWith(expected)) {
          await response.body?.cancel();
          throw new TypeError(`Unexpected IGN response type (expected ${expected})`);
        }
      }
      return response;
    } });
  const window = franceTerrainWindow(bounds);
  const terrainClient = makeClient(window.width * window.height * 4, 1);
  const windows = buildingWindows(bounds);
  const buildingClient = makeClient(MAX_BYTES - 256 * 256 * 4, PAGE_LIMIT, windows.length > 1 ? WINDOW_TIMEOUT : TIMEOUT);
  const [buildings, terrain] = FRANCE_CONTEXT_DATASETS;
  const sources: ContextSnapshotSource[] = [];
  const layers: ContextSnapshotLayer[] = [];
  let pendingTerrain: Promise<TerrainGrid | undefined> = Promise.resolve(undefined);
  if (requested.has('terrain')) {
    const src = source(terrain, window.url);
    const layer = makeLayer('terrain', bounds, terrain);
    pendingTerrain = readTerrain(bounds, layer, src, terrainClient, allowCache, signal, options.signal);
    layers.push(layer);
    sources.push(src);
  }
  if (requested.has('buildings')) {
    const src = source(buildings, pageUrl(windows[0], 0, windows.length > 1));
    const layer = makeLayer('buildings', bounds, buildings);
    await Promise.all([pendingTerrain, readBuildings(windows, bounds, layer, src, pendingTerrain, buildingClient, allowCache, signal, options.signal)]);
    layer.attribution = creditLastUpdate(layer.attribution, layer.features.map(feature => feature.provenance.dateModification));
    layers.push(layer);
    sources.push(src);
  }
  options.signal?.throwIfAborted();
  const x = (bounds[0] + bounds[2]) / 2;
  const y = (bounds[1] + bounds[3]) / 2;
  const grid = await pendingTerrain;
  const h = grid ? sampleTerrain(grid, x, y) : NaN;
  for (const layer of layers) {
    const { stats } = layer.kind === 'terrain' ? terrainClient : buildingClient;
    layer.provenance = { ...layer.provenance, transport: { ...stats } };
  }
  return { frame: { ...FRANCE_FRAME, axes: 'east-north-up', unit: 'metre', origin: [x, y, Number.isFinite(h) ? h : 0] },
    originHeight: Number.isFinite(h) ? { terrainHeight: h } : {
      terrainHeight: null, reason: 'No RGE ALTI sample at the site centre; origin Z is a frame anchor only.',
    }, requiredCapabilities: ['source-provenance', 'usage-policy'], sources, layers };
}

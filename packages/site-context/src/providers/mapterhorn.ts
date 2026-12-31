/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolveTransformOperation, type CrsEngine } from '@ifc-lite/geo';
import type { SiteContextAttribution } from '../attribution.js';
import { contextSnapshotFromCityModel, type CityModelData } from '../city-model.js';
import { elevationTargetFrame } from '../elevation-snapshot.js';
import type { ContextSnapshot } from '../snapshot-types.js';

/**
 * Worldwide terrain from Mapterhorn's public Terrarium tiles: Copernicus 30 m everywhere,
 * national lidar models where they are open. Every tile shares one Web Mercator lattice,
 * so neighbouring tiles join into a single grid and need no seam.
 */
const TILES = 'https://tiles.mapterhorn.com';
const TILE_PIXELS = 512;
/** Terrain is published worldwide to this zoom. */
export const TERRAIN_GLOBAL_ZOOM = 12;
export const TERRAIN_MAX_ZOOM = 17;
const MAX_TILES = 9;
const MAX_SAMPLES = 65_536;
const HALF_WORLD = 20_037_508.342789244;
const ZERO_METRES = 32_768;
// No land lies outside this band; a pixel beyond it is damaged.
const LOWEST_LAND = -1000, HIGHEST_LAND = 9000;

export const MAPTERHORN_CREDIT: SiteContextAttribution = {
  datasetId: 'mapterhorn-terrain',
  text: '© Mapterhorn; produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved; national sources as listed',
  licence: 'Open data, per source', termsUrl: 'https://mapterhorn.com/attribution', restrictions: [], termsVerifiedOn: '2026-12-19',
};

type Bounds = readonly [number, number, number, number];
/** RGBA bytes of one lossless tile; the host supplies the image decoder. */
export type DecodeTile = (bytes: Blob) => Promise<Uint8ClampedArray>;

export interface MapterhornBudget {
  maxRequests: number;
  maxBytes: number;
  maxTileBytes: number;
}
export const DEFAULT_MAPTERHORN_BUDGET: MapterhornBudget = {
  maxRequests: 36,
  maxBytes: 24 * 1024 * 1024,
  maxTileBytes: 4 * 1024 * 1024,
};

interface TileReadOptions {
  bounds: Bounds;
  decodeTile: DecodeTile;
  budget?: Partial<MapterhornBudget>;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
}

export interface TerrainTileOptions extends TileReadOptions {
  buildHeightGrid(bytes: Uint8Array): CityModelData;
  decoderVersion: string;
}

interface Lattice extends Window {
  step: number;
  usage: { requests: number; bytes: number };
  /** Height at a world pixel, or null where no tile is published or the pixel holds no height (transparent or damaged). */
  heightAt(px: number, py: number): number | null;
}

class NoTerrainPublished extends Error {
  constructor() { super('No terrain is published for this area'); }
}

interface Window { zoom: number; left: number; top: number; width: number; height: number }

/** Web Mercator position in pixels from the north-west corner of the world. */
function worldPixel(lon: number, lat: number, zoom: number): [number, number] {
  const world = TILE_PIXELS * 2 ** zoom;
  return [(lon + 180) / 360 * world, (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * world];
}

/** Pixel window, including the ring of neighbours whose centres enclose the bounds. It ends at the date line. */
function windowAt([west, south, east, north]: Bounds, zoom: number): Window {
  const world = TILE_PIXELS * 2 ** zoom;
  const x = (lon: number) => worldPixel(lon, 0, zoom)[0], y = (lat: number) => worldPixel(0, lat, zoom)[1];
  const left = Math.max(0, Math.floor(x(west) - 0.5)), top = Math.max(0, Math.floor(y(north) - 0.5));
  return {
    zoom, left, top,
    width: Math.min(world - 1, Math.ceil(x(east) - 0.5)) - left + 1,
    height: Math.min(world - 1, Math.ceil(y(south) - 0.5)) - top + 1,
  };
}

/** The pixels that share the height at a world position, whose centres lie at half pixels: four, or fewer where some weigh nothing. */
function weighedPixels(x: number, y: number): Array<[column: number, row: number, weight: number]> {
  const px = x - 0.5, py = y - 0.5;
  const left = Math.floor(px), top = Math.floor(py), fx = px - left, fy = py - top;
  const pixels: Array<[number, number, number]> = [
    [left, top, (1 - fx) * (1 - fy)], [left + 1, top, fx * (1 - fy)],
    [left, top + 1, (1 - fx) * fy], [left + 1, top + 1, fx * fy],
  ];
  return pixels.filter(([, , weight]) => weight !== 0);
}

/** Just the pixels that count at one point. It can run past the date line: column -1 is the easternmost one of the world. */
function pointWindow(lon: number, lat: number, zoom: number): Window {
  const pixels = weighedPixels(...worldPixel(lon, lat, zoom));
  const columns = pixels.map(([column]) => column), rows = pixels.map(([, row]) => row);
  const left = Math.min(...columns), top = Math.min(...rows);
  return { zoom, left, top, width: Math.max(...columns) - left + 1, height: Math.max(...rows) - top + 1 };
}

function tilesOf({ left, top, width, height }: Window): Array<{ x: number; y: number }> {
  const tiles: Array<{ x: number; y: number }> = [];
  for (let y = Math.floor(top / TILE_PIXELS); y * TILE_PIXELS < top + height; y++) {
    for (let x = Math.floor(left / TILE_PIXELS); x * TILE_PIXELS < left + width; x++) tiles.push({ x, y });
  }
  return tiles;
}

async function readBoundedTileBlob(
  response: Response,
  cap: number,
  usage: { bytes: number },
  maxTotalBytes: number,
): Promise<Blob> {
  const contentLength = response.headers.get('content-length');
  if (contentLength && /^\d+$/.test(contentLength)) {
    const declared = Number(contentLength);
    if (declared > cap || declared > maxTotalBytes - usage.bytes) {
      await response.body?.cancel();
      throw new Error('Terrain tile exceeds transfer byte budget');
    }
  }
  if (!response.body) {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > cap || buffer.byteLength > maxTotalBytes - usage.bytes) {
      throw new Error('Terrain tile exceeds transfer byte budget');
    }
    usage.bytes += buffer.byteLength;
    return new Blob([buffer], { type: response.headers.get('content-type') || 'image/webp' });
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      usage.bytes += chunk.value.byteLength;
      if (length > cap || usage.bytes > maxTotalBytes) {
        throw new Error('Terrain tile exceeds transfer byte budget');
      }
      chunks.push(chunk.value);
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new Blob([bytes], { type: response.headers.get('content-type') || 'image/webp' });
}

const modulo = (value: number, size: number) => (value % size + size) % size;

async function fetchTile(zoom: number, x: number, y: number, { signal, usage, budget, ...host }: Pick<TileReadOptions, 'decodeTile' | 'fetch'>
  & { signal: AbortSignal; usage: { requests: number; bytes: number }; budget: MapterhornBudget }): Promise<Uint8ClampedArray | null> {
  signal.throwIfAborted();
  if (usage.requests >= budget.maxRequests) throw new Error('Terrain tile request budget exceeded');
  usage.requests += 1;
  const response = await (host.fetch ?? fetch)(`${TILES}/${zoom}/${modulo(x, 2 ** zoom)}/${y}.webp`, {
    signal, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer',
  });
  if (response.status === 404) {
    await response.body?.cancel();
    return null;
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Terrain tiles unavailable (HTTP ${response.status})`);
  }
  const blob = await readBoundedTileBlob(response, budget.maxTileBytes, usage, budget.maxBytes);
  signal.throwIfAborted();
  const pixels = await host.decodeTile(blob);
  signal.throwIfAborted();
  if (pixels.length !== TILE_PIXELS ** 2 * 4) throw new Error('Terrain tile has an unexpected size');
  return pixels;
}

/** Height in metres above sea level (EGM2008) of the pixel at `column`, `row`, or null for nodata. */
const heightOf = (pixels: Uint8ClampedArray, column: number, row: number): number | null => {
  const at = (row * TILE_PIXELS + column) * 4;
  const height = pixels[at] * 256 + pixels[at + 1] + pixels[at + 2] / 256 - ZERO_METRES;
  return pixels[at + 3] !== 0 && height > LOWEST_LAND && height < HIGHEST_LAND ? height : null;
};

export interface TerrainTile {
  /** Pixels along each side; pixel centres carry the heights. */
  size: number;
  /** Metres above sea level at a pixel of this tile, or null when the pixel has no valid elevation. */
  heightAt(column: number, row: number): number | null;
}

/**
 * One tile for a host that streams terrain by level of detail, under the same transfer limits as a site
 * read. Null where none is published: every tile from zoom 13 without an open national model, and open sea.
 */
export async function readTerrainTile(zoom: number, x: number, y: number,
  options: Pick<TileReadOptions, 'decodeTile' | 'fetch' | 'timeoutMs'> & { signal?: AbortSignal }): Promise<TerrainTile | null> {
  const side = 2 ** zoom;
  if (![zoom, x, y].every(value => Number.isSafeInteger(value) && value >= 0) || zoom > TERRAIN_MAX_ZOOM || x >= side || y >= side) {
    throw new Error('No such terrain tile');
  }
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 30_000);
  const pixels = await fetchTile(zoom, x, y, {
    decodeTile: options.decodeTile, fetch: options.fetch, budget: DEFAULT_MAPTERHORN_BUDGET, usage: { requests: 0, bytes: 0 },
    signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
  });
  return pixels && { size: TILE_PIXELS, heightAt: (column, row) => heightOf(pixels, column, row) };
}

/** The finest published lattice that covers the bounds within the sample budget. */
async function readLattice(options: TileReadOptions): Promise<Lattice> {
  const { bounds } = options;
  if (bounds.some(value => !Number.isFinite(value)) || bounds[0] >= bounds[2] || bounds[1] >= bounds[3]
    || bounds[0] < -180 || bounds[2] > 180 || bounds[1] < -85 || bounds[3] > 85) {
    throw new Error('Terrain needs finite site bounds within [-180..180, -85..85]');
  }
  return readWindow(options, zoom => windowAt(bounds, zoom));
}

/** The finest published lattice for a window that is given per zoom. */
async function readWindow(options: Omit<TileReadOptions, 'bounds'>, windowFor: (zoom: number) => Window): Promise<Lattice> {
  const budget = { ...DEFAULT_MAPTERHORN_BUDGET, ...options.budget };
  if (!Object.values(budget).every(value => Number.isSafeInteger(value) && value > 0)) {
    throw new Error('Terrain budget limits must be positive safe integers');
  }
  const timeoutMs = options.timeoutMs ?? 30_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error('Terrain timeout must be a positive safe integer');
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const usage = { requests: 0, bytes: 0 };
  const readTile = (zoom: number, { x, y }: { x: number; y: number }) =>
    fetchTile(zoom, x, y, { signal, usage, budget, decodeTile: options.decodeTile, fetch: options.fetch });

  let window = windowFor(TERRAIN_MAX_ZOOM);
  while (window.zoom > 0 && (window.width * window.height > MAX_SAMPLES || tilesOf(window).length > MAX_TILES)) {
    window = windowFor(window.zoom - 1);
  }
  // Detail above the global zoom exists only where a national model is open.
  let tiles = await Promise.all(tilesOf(window).map(tile => readTile(window.zoom, tile)));
  while (window.zoom > TERRAIN_GLOBAL_ZOOM && tiles.includes(null)) {
    signal.throwIfAborted();
    window = windowFor(window.zoom - 1);
    tiles = await Promise.all(tilesOf(window).map(tile => readTile(window.zoom, tile)));
  }
  if (tiles.every(tile => tile === null)) throw new NoTerrainPublished();

  // Promise.all preserves tilesOf's row-major rectangle, including null holes.
  const firstX = Math.floor(window.left / TILE_PIXELS);
  const firstY = Math.floor(window.top / TILE_PIXELS);
  const stride = Math.ceil((window.left + window.width) / TILE_PIXELS) - firstX;
  return {
    ...window, usage, step: 2 * HALF_WORLD / (TILE_PIXELS * 2 ** window.zoom),
    heightAt(px, py) {
      const col = Math.floor(px / TILE_PIXELS) - firstX;
      const row = Math.floor(py / TILE_PIXELS) - firstY;
      // Guard both horizontal edges so an out-of-window tap cannot wrap a row.
      if (col < 0 || col >= stride) return null;
      const pixels = tiles[row * stride + col];
      if (!pixels) return null;
      const at = ((py % TILE_PIXELS) * TILE_PIXELS + modulo(px, TILE_PIXELS)) * 4;
      const height = pixels[at] * 256 + pixels[at + 1] + pixels[at + 2] / 256 - ZERO_METRES;
      return pixels[at + 3] !== 0 && height > LOWEST_LAND && height < HIGHEST_LAND ? height : null;
    },
  };
}

/** Ground height at projected points, so buildings can stand on terrain that is not loaded as a model. `engine` loads the datum grid that some `crs` need. */
export async function readTerrainGround(options: TileReadOptions & { crs: string; engine?: CrsEngine }): Promise<(x: number, y: number) => number | null> {
  const { step, heightAt } = await readLattice(options);
  const operation = await resolveTransformOperation({
    source: { crs: { name: options.crs }, axisOrder: 'east-north' }, target: { crs: { name: 'EPSG:3857' }, axisOrder: 'east-north' },
    requestedToleranceMetres: 1, accuracyPolicy: 'allow-unestablished', verticalPolicy: 'context-preview-unconverted',
  }, options.engine);
  if (operation.kind === 'refused') throw new Error(`Terrain placement refused: ${operation.reason}`);
  return (x, y) => {
    const point = operation.transform([x, y, 0]);
    if (!point) return null;
    return interpolate(heightAt, (point[0] + HALF_WORLD) / step, (HALF_WORLD - point[1]) / step);
  };
}

/** Bilinear height at a world position in pixels. */
function interpolate(heightAt: Lattice['heightAt'], x: number, y: number): number | null {
  let z = 0;
  // A pixel that does not contribute may lie on a tile that is not published.
  for (const [column, row, weight] of weighedPixels(x, y)) {
    const height = heightAt(column, row);
    if (height === null) return null;
    z += weight * height;
  }
  return z;
}

export interface TerrainHeight {
  /** Metres above the source's own height reference, unconverted. */
  height: number;
  /**
   * True where the tiles are finer than the worldwide 30 m model, so the height is in the height system
   * of a national or regional model. False for the worldwide model (EGM2008) and for the few national
   * models that are no finer, which the tiles do not tell apart.
   */
  detailed: boolean;
  attribution: SiteContextAttribution;
}

/** Terrain height at one WGS84 point from the finest published tile, or null where none is published or a pixel around the point is damaged or transparent. */
export async function readTerrainHeight(options: Omit<TileReadOptions, 'bounds'> & { lat: number; lon: number }): Promise<TerrainHeight | null> {
  const { lat, lon } = options;
  if (!(Math.abs(lat) < 85 && Math.abs(lon) <= 180)) return null;
  let lattice: Lattice;
  try {
    lattice = await readWindow(options, zoom => pointWindow(lon, lat, zoom));
  } catch (error) {
    if (error instanceof NoTerrainPublished) return null;
    throw error;
  }
  // Checked pixel by pixel: a damaged one can carry so little weight that the mixed height looks right.
  const height = interpolate(lattice.heightAt, ...worldPixel(lon, lat, lattice.zoom));
  return height === null ? null : { height, detailed: lattice.zoom > TERRAIN_GLOBAL_ZOOM, attribution: MAPTERHORN_CREDIT };
}

export async function prepareTerrainTileSnapshot(options: TerrainTileOptions): Promise<ContextSnapshot> {
  const { bounds } = options;
  const { zoom, left, top, width, height, step, usage, heightAt } = await readLattice(options);
  const target = elevationTargetFrame(bounds);
  const operation = await resolveTransformOperation({
    source: { crs: { name: 'EPSG:3857' }, axisOrder: 'east-north' }, target: { crs: { name: target }, axisOrder: 'east-north' },
    requestedToleranceMetres: 1, accuracyPolicy: 'allow-unestablished', verticalPolicy: 'context-preview-unconverted',
  });
  if (operation.kind === 'refused') throw new Error(`Terrain placement refused: ${operation.reason}`);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let allValid = true;
  const positions: number[][] = [];
  const valid: boolean[] = [];
  for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
    const px = left + column, py = top + row;
    const sample = heightAt(px, py), z = sample ?? 0;
    const point = operation.transform([(px + 0.5) * step - HALF_WORLD, HALF_WORLD - (py + 0.5) * step, z]);
    if (!point) throw new Error('Terrain lies outside the admitted projection area');
    // The operation returns a fresh tuple and preserves the unconverted height.
    positions.push(point);
    minX = Math.min(minX, point[0]);
    minY = Math.min(minY, point[1]);
    maxX = Math.max(maxX, point[0]);
    maxY = Math.max(maxY, point[1]);
    if (sample === null) allValid = false;
    valid.push(sample !== null);
  }
  const model = options.buildHeightGrid(new TextEncoder().encode(JSON.stringify({ width, height, positions, valid,
    metadata: { format: 'HeightGrid', referenceSystem: target, sourceKind: 'mixed-relief' } })));
  const id = `mapterhorn:${zoom}/${left}/${top}/${width}x${height}`;
  const spacing = step * Math.cos((bounds[1] + bounds[3]) / 2 * Math.PI / 180);
  const complete = model.complete && allValid;
  const extent = (): [number, number, number, number] => [minX, minY, maxX, maxY];
  const snapshot = await contextSnapshotFromCityModel(model, {
    id, name: 'Worldwide terrain', format: 'HeightGrid', providerId: 'mapterhorn', datasetId: 'mapterhorn-terrain', release: null,
    rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' },
    // Exact where only the Copernicus base exists. National models keep their own datum, so there this
    // is a ballpark step of about a metre: stated in the operation and shown as a warning.
    outputFrame: { crs: target, verticalCrs: 'EPSG:3855' },
    originalFrame: { crs: 'EPSG:3857', verticalCrs: null, horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
    operation: { kind: 'converted', description: `${operation.operation.description}; ${zoom === TERRAIN_GLOBAL_ZOOM ? 'source EGM2008 heights unchanged' : 'national heights taken as EGM2008 without a geoid correction'}.`, accuracyMetres: null },
    attribution: [MAPTERHORN_CREDIT],
    provenance: { decoderVersion: options.decoderVersion, zoom, sampleSpacingMetres: spacing, transport: { ...usage }, requestedBounds: [...bounds] },
  });
  const layer = snapshot.layers[0];
  layer.complete = complete;
  layer.coverage = { status: complete ? 'complete' : 'partial', requestedExtent: extent(), receivedExtent: complete ? extent() : null,
    reasons: complete ? [] : ['Some terrain heights for this area are missing or damaged at the source.'] };
  layer.provenance = { ...layer.provenance,
    ...(complete ? { terrainReplacement: { compatibilityKey: `${target}/unknown/mapterhorn/${zoom}`, sourceId: id } } : {}),
    receivedTerrainCoverage: { frame: 'EPSG:4326', complete, patches: complete ? [{ bounds: [...bounds], sourceId: id }] : [] } };
  layer.issues.push({ code: 'context-heights-approximate', severity: 'warning',
    message: `Context terrain at about ${spacing.toFixed(1)} m spacing. Heights keep each source's own vertical datum and can differ from the project datum by a metre or more. Not survey data.` });
  return snapshot;
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SiteContextAttribution } from '../attribution.js';
import { elevationTargetFrame } from '../elevation-snapshot.js';
import type { ContextSnapshot } from '../snapshot-types.js';
import type { TerrainTileOptions } from './mapterhorn.js';
import { HALF_WORLD, readBoundedTileBlob, terrainGridSnapshot, tilesOf, windowAt, type Bounds } from './terrain-grid.js';

const SIZE = 256;
const ZOOM = 14; // Finest nationwide DEM10B level, not the discontinuous 1 m / 5 m surveys.
const MAX_TILE_BYTES = 256 * 1024;
const MAX_TILES = 4;
const credit: SiteContextAttribution = {
  datasetId: 'gsi-dem10b',
  text: '出典：国土地理院（地理院タイル・標高タイル DEM10B）を加工して作成 · GSI Japan',
  licence: 'GSI Tiles (real-time display)',
  termsUrl: 'https://maps.gsi.go.jp/development/ichiran.html',
  termsVerifiedOn: '2026-12-30',
  restrictions: ['Link the processed-data credit to the GSI tile list. Review separate use and redistribution under the Survey Act.'],
};

// Routing hints, not coverage claims. A single Japan bounding box would also send sites
// in Korea, Taiwan and eastern China to GSI. Keep the outlying island chains separate.
const regions: Bounds[] = [
  [139, 41.3, 146.1, 45.6], // Hokkaido
  [136, 34, 142.4, 41.6], [130.8, 32.6, 136.5, 36.6], // Honshu and Shikoku, including the Kumano coast
  [128.4, 30, 132.2, 34.1], [129.1, 34, 129.6, 34.75], // Kyushu, Goto and Tsushima
  [126.6, 25.8, 131.5, 30.1], [122.9, 24, 125.6, 25.1], // Ryukyu, including Kumejima
  [138.5, 24, 142.5, 34], [131, 24.3, 131.5, 26], // Izu, Ogasawara and Daito
  [153.9, 24.2, 154.1, 24.4], [135.9, 20.3, 136.2, 20.6],
];

function covers(bounds: Bounds): boolean {
  const [west, south, east, north] = bounds;
  if (!bounds.every(Number.isFinite) || !(west < east && south < north)
    || !regions.some(([w, s, e, n]) => w <= west && s <= south && east <= e && north <= n)) return false;
  const { width, height } = windowAt(bounds, ZOOM, SIZE);
  return width <= SIZE && height <= SIZE;
}

// Verify the RGB IHDR before allocating a bitmap or canvas. The host decoder then
// validates and decodes the PNG without colour conversion.
async function checkPng(blob: Blob): Promise<void> {
  const h = new DataView(await blob.slice(0, 29).arrayBuffer());
  if (h.byteLength !== 29 || h.getUint32(0) !== 0x89504e47 || h.getUint32(4) !== 0x0d0a1a0a
    || h.getUint32(8) !== 13 || h.getUint32(12) !== 0x49484452
    || h.getUint32(16) !== SIZE || h.getUint32(20) !== SIZE || h.getUint16(24) !== 0x0802) {
    throw new Error('Expected a 256 × 256 RGB GSI elevation PNG');
  }
}

// https://maps.gsi.go.jp/development/demtile.html — signed 24-bit centimetres, with one reserved value.
function metres(tile: Uint8ClampedArray, x: number, y: number): number | null {
  const i = 4 * ((y % SIZE) * SIZE + x % SIZE);
  const raw = (tile[i] << 16) | (tile[i + 1] << 8) | tile[i + 2];
  if (raw === 0x800000 || tile[i + 3] !== 255) return null;
  const z = (raw >= 0x800000 ? raw - 0x1000000 : raw) / 100;
  return z >= -1000 && z <= 4000 ? z : null;
}

async function prepare(options: Omit<TerrainTileOptions, 'budget' | 'timeoutMs'>): Promise<ContextSnapshot> {
  if (!covers(options.bounds)) throw new Error('Outside GSI terrain request limits');
  elevationTargetFrame(options.bounds); // Refuse a box across two UTM zones before any tile is requested.
  const window = windowAt(options.bounds, ZOOM, SIZE);
  const tiles = tilesOf(window, SIZE);
  const timeout = AbortSignal.timeout(10_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const usage = { requests: 0, bytes: 0 };
  const pixels = new Map<number, Uint8ClampedArray>();
  const key = (x: number, y: number) => y * 2 ** ZOOM + x;
  for (const { x, y } of tiles) {
    signal.throwIfAborted();
    usage.requests++;
    const response = await (options.fetch ?? fetch)(`https://cyberjapandata.gsi.go.jp/xyz/dem_png/${ZOOM}/${x}/${y}.png`, {
      signal, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
    });
    if (response.status !== 200 || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'image/png') {
      await response.body?.cancel();
      throw new Error('GSI terrain unavailable');
    }
    const blob = await readBoundedTileBlob(response, MAX_TILE_BYTES, usage, MAX_TILES * MAX_TILE_BYTES);
    await checkPng(blob);
    signal.throwIfAborted();
    const rgba = await options.decodeTile(blob);
    signal.throwIfAborted();
    if (rgba.length !== SIZE * SIZE * 4) throw new Error('Invalid GSI terrain pixel count');
    pixels.set(key(x, y), rgba);
  }

  const heightAt = (x: number, y: number) => {
    const tile = pixels.get(key(Math.floor(x / SIZE), Math.floor(y / SIZE)));
    return tile ? metres(tile, x, y) : null;
  };
  // Do not replace usable worldwide relief with an empty tile or a coastal fringe away from the site.
  if (heightAt(window.left + Math.floor(window.width / 2), window.top + Math.floor(window.height / 2)) === null) {
    throw new Error('No GSI terrain at the site');
  }
  const snapshot = await terrainGridSnapshot(options, {
    ...window, step: 2 * HALF_WORLD / (SIZE * 2 ** ZOOM), usage, heightAt,
  }, {
    providerId: 'gsi-japan', name: 'GSI Japan DEM10B', sourceKind: 'dtm', credit,
    rights: { display: 'allow', analysis: 'unknown', export: 'unknown', offline: 'unknown', cache: 'unknown' },
    verticalCrs: null,
    heightReference: 'JGD2024 tile coordinates treated as WGS84 for preview. GSI elevations unchanged (Tokyo Bay or local island mean sea level), epoch unverified',
    warning: 'GSI DEM10B (10 m source mesh). Heights above Tokyo Bay or local island mean sea level are unconverted and may differ from project heights. Preview only.',
  });
  signal.throwIfAborted();
  if (!snapshot.layers.some(layer => layer.features.some(feature => feature.mesh?.indices.length))) throw new Error('No GSI terrain triangles');
  return snapshot;
}

/** Direct, display-only national terrain. Check the routing hint before requesting tiles. */
export const JAPAN_GSI_TERRAIN = { credit, covers, prepare } as const;

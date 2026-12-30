/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { egm96Undulation } from '@ifc-lite/geo';
import { MAPTERHORN_CREDIT, readTerrainTile, TERRAIN_GLOBAL_ZOOM, TERRAIN_MAX_ZOOM, type TerrainTile } from '@ifc-lite/site-context';
import { decodeTerrainTile } from '@/lib/site-context/terrain-tile-decode';
import { creditLink, onScreenCredit } from './base-map-credit';

/** Spaces between heights along one side of a globe tile. */
const STEPS = 64;
/** A 512 px source tile holds 8 x 8 globe tiles of full detail, so most globe tiles need no download. */
const LEVELS_PER_TILE = 3;
const MAX_KEPT_TILES = 32;
const MAX_LOADS = 6;

export interface OpenTerrainHost {
  /** Ends downloads when the globe closes. */
  signal: AbortSignal;
  /** The globe draws on demand, and does not see downloads made here. */
  requestRender: () => void;
  readTile?: (zoom: number, x: number, y: number, signal: AbortSignal) => Promise<TerrainTile | null>;
}

const readPublicTile: NonNullable<OpenTerrainHost['readTile']> = (zoom, x, y, signal) =>
  readTerrainTile(zoom, x, y, { decodeTile: decodeTerrainTile, signal });

/**
 * Worldwide terrain from the Site panel's own source, streamed by level of detail. Heights are above
 * the WGS84 ellipsoid, as Cesium's terrain sources have them, so readers of the globe need no case for it.
 */
export function createOpenTerrain(C: typeof import('cesium'), host: OpenTerrainHost): import('cesium').TerrainProvider {
  const read = host.readTile ?? readPublicTile;
  const kept = new Map<string, Promise<TerrainTile | null>>();
  /** Source tiles that are not published. Nothing below them is either. */
  const missing = new Set<string>();
  let loading = 0;

  const sourceOf = (x: number, y: number, level: number) => {
    const zoom = Math.max(0, level - LEVELS_PER_TILE), shift = level - zoom;
    return { zoom, shift, column: x >> shift, row: y >> shift };
  };
  const load = (key: string, zoom: number, column: number, row: number) => {
    const known = kept.get(key);
    if (known) {
      kept.delete(key);
      kept.set(key, known);
      return known;
    }
    // Undefined makes CesiumJS ask again later.
    if (loading >= MAX_LOADS) return undefined;
    loading++;
    const tile = read(zoom, column, row, host.signal).catch((error: unknown) => {
      kept.delete(key);
      throw error;
    }).finally(() => {
      loading--;
      host.requestRender();
    });
    kept.set(key, tile);
    for (const oldest of kept.keys()) {
      if (kept.size <= MAX_KEPT_TILES) break;
      kept.delete(oldest);
    }
    return tile;
  };

  const heights = (x: number, y: number, level: number, tile: TerrainTile | null): Float32Array => {
    const { shift, column, row } = sourceOf(x, y, level);
    const size = tile?.size ?? 0, span = size / 2 ** shift, step = span / STEPS;
    const left = (x - column * 2 ** shift) * span - 0.5, top = (y - row * 2 ** shift) * span - 0.5;
    const inside = (pixel: number) => Math.min(size - 1, Math.max(0, pixel));
    const world = 2 ** level;
    const grid = new Float32Array((STEPS + 1) ** 2);
    for (let j = 0; j <= STEPS; j++) {
      const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + j / STEPS) / world))) * 180 / Math.PI;
      const py = inside(top + j * step), y0 = Math.floor(py), y1 = inside(y0 + 1), fy = py - y0;
      for (let i = 0; i <= STEPS; i++) {
        let height = egm96Undulation(lat, (x + i / STEPS) / world * 360 - 180);
        if (tile) {
          const px = inside(left + i * step), x0 = Math.floor(px), x1 = inside(x0 + 1), fx = px - x0;
          height += (tile.heightAt(x0, y0) * (1 - fx) + tile.heightAt(x1, y0) * fx) * (1 - fy)
            + (tile.heightAt(x0, y1) * (1 - fx) + tile.heightAt(x1, y1) * fx) * fy;
        }
        grid[j * (STEPS + 1) + i] = height;
      }
    }
    return grid;
  };

  let warned = false;
  const provider = new C.CustomHeightmapTerrainProvider({
    width: STEPS + 1, height: STEPS + 1, tilingScheme: new C.WebMercatorTilingScheme(),
    credit: onScreenCredit(C, creditLink(MAPTERHORN_CREDIT.termsUrl, '© Mapterhorn')),
    callback: (x, y, level) => {
      const { zoom, column, row } = sourceOf(x, y, level);
      const key = `${zoom}/${column}/${row}`;
      return load(key, zoom, column, row)?.then((tile) => {
        // Up to the worldwide zoom, no tile means open sea.
        if (tile || zoom <= TERRAIN_GLOBAL_ZOOM) return heights(x, y, level, tile);
        missing.add(key);
        throw new Error('No finer terrain is published here');
      }, (error: unknown) => {
        if (!warned && !host.signal.aborted) console.warn('[globe] terrain unavailable:', error);
        warned = true;
        // A globe without its first tile draws nothing at all.
        if (level === 0) return heights(x, y, level, null);
        throw error;
      });
    },
  });
  // A failed tile is drawn from its parent. Without a listener CesiumJS logs each one.
  provider.errorEvent.addEventListener(() => {});
  provider.getTileDataAvailable = (x, y, level) => {
    const { zoom, column, row } = sourceOf(x, y, level);
    if (zoom > TERRAIN_MAX_ZOOM) return false;
    for (let up = 0; zoom - up > TERRAIN_GLOBAL_ZOOM; up++) {
      if (missing.has(`${zoom - up}/${column >> up}/${row >> up}`)) return false;
    }
    return true;
  };
  return provider;
}

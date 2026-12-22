/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import init, { IfcAPI, initExtras, version } from '@ifc-lite/wasm';
import {
  prepareElevationSnapshot,
  prepareTerrainTileSnapshot,
  type CityModelData,
  type ContextSnapshot,
  type DecodeTile,
} from '@ifc-lite/site-context';

// One native 1024 x 1024 block is about 2.5 MB, and a site at a block corner needs four.
export const COPERNICUS_DIRECT_BUDGET = {
  maxRequests: 48,
  maxBytes: 24 * 1024 * 1024,
  maxSamples: 262_144,
  maxDecodedBytes: 48 * 1024 * 1024,
} as const;

export interface ElevationDecodeOptions {
  endpoint?: string;
  signal?: AbortSignal;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  decodeTile?: DecodeTile;
  buildHeightGrid?: (bytes: Uint8Array) => CityModelData;
  buildHeightGridSeam?: (bytes: Uint8Array) => CityModelData | null;
  decoderVersion?: string;
  initWasm?: () => Promise<void>;
}

function defaultBuildHeightGrid(bytes: Uint8Array): CityModelData {
  const api = new IfcAPI();
  try { return JSON.parse(api.buildHeightGridBytes(bytes)) as CityModelData; }
  finally { api.free(); }
}

function defaultBuildHeightGridSeam(bytes: Uint8Array): CityModelData | null {
  const api = new IfcAPI();
  try {
    const raw = typeof api.buildHeightGridSeamBytes === 'function' ? api.buildHeightGridSeamBytes(bytes) : undefined;
    return raw ? JSON.parse(raw) as CityModelData : null;
  } finally { api.free(); }
}

/** Terrarium heights are packed in the colour bytes, so nothing may convert or blend them. */
export async function decodeTerrainTile(blob: Blob): Promise<Uint8ClampedArray> {
  const bitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  try {
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Terrain tiles need a 2D canvas');
    context.drawImage(bitmap, 0, 0);
    return context.getImageData(0, 0, bitmap.width, bitmap.height).data;
  } finally { bitmap.close(); }
}

async function decodePlanetaryOrService(
  bounds: [number, number, number, number],
  mode: 'planetary-computer' | 'service',
  endpoint: string | undefined,
  options: {
    signal?: AbortSignal;
    fetch?: (url: string, init?: RequestInit) => Promise<Response>;
    buildHeightGrid: (bytes: Uint8Array) => CityModelData;
    buildHeightGridSeam: (bytes: Uint8Array) => CityModelData | null;
    decoderVersion: string;
  },
): Promise<ContextSnapshot> {
  // Use native 30 m Copernicus GLO-30 for site-scale extents (<= ~4 km); fall back to overview 3 for regional boxes.
  const spanDeg = Math.max(Math.abs(bounds[2] - bounds[0]), Math.abs(bounds[3] - bounds[1]));
  const imageIndex = spanDeg <= 0.04 ? 0 : 3;
  return prepareElevationSnapshot({
    query: {
      bounds,
      imageIndex,
      haloPixels: 1,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(mode === 'planetary-computer'
        ? { catalog: 'planetary-computer' as const, budget: COPERNICUS_DIRECT_BUDGET, timeoutMs: 45_000 }
        : { catalog: 'service' as const, transport: { kind: 'service' as const, endpoint: endpoint! } }),
    },
    decoderVersion: options.decoderVersion,
    buildHeightGrid: options.buildHeightGrid,
    buildHeightGridSeam: options.buildHeightGridSeam,
  });
}

/**
 * Canonical worker host for worldwide terrain.
 * Without an operator relay, the browser reads Mapterhorn public Terrarium tiles first
 * and falls back automatically to Planetary Computer Copernicus GLO-30 COG tiles on
 * non-cancellation failure. Explicit `VITE_ELEVATION_SERVICE_URL=planetary-computer`
 * selects Copernicus directly; any other URL preserves the configured operator relay.
 */
export async function decodeElevationContext(
  bounds: [number, number, number, number],
  options: ElevationDecodeOptions = {},
): Promise<ContextSnapshot> {
  if (options.signal?.aborted) throw options.signal.reason ?? new Error('Elevation context load cancelled');
  if (options.initWasm) {
    await options.initWasm();
  } else {
    await Promise.all([init(), initExtras()]);
  }
  const buildHeightGrid = options.buildHeightGrid ?? defaultBuildHeightGrid;
  const buildHeightGridSeam = options.buildHeightGridSeam ?? defaultBuildHeightGridSeam;
  const decoderVersion = options.decoderVersion ?? version();
  const endpoint = (options.endpoint !== undefined ? options.endpoint : import.meta.env?.VITE_ELEVATION_SERVICE_URL)?.trim();

  if (!endpoint) {
    try {
      return await prepareTerrainTileSnapshot({
        bounds,
        decodeTile: options.decodeTile ?? decodeTerrainTile,
        buildHeightGrid,
        decoderVersion,
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.fetch ? { fetch: options.fetch } : {}),
      });
    } catch (primaryError) {
      if (options.signal?.aborted) throw options.signal.reason ?? primaryError;
      const primaryMessage = primaryError instanceof Error ? primaryError.message : String(primaryError);
      if (primaryMessage.includes('Terrain needs finite site bounds')) throw primaryError;
      try {
        const fallback = await decodePlanetaryOrService(bounds, 'planetary-computer', undefined, {
          signal: options.signal,
          fetch: options.fetch,
          buildHeightGrid,
          buildHeightGridSeam,
          decoderVersion,
        });
        for (const source of fallback.sources) {
          source.provenance = { ...source.provenance, fallbackFrom: 'mapterhorn', fallbackReason: primaryMessage };
        }
        for (const layer of fallback.layers) {
          layer.issues.push({
            code: 'elevation-provider-fallback',
            severity: 'warning',
            message: `Primary terrain tiles unavailable (${primaryMessage}); loaded Copernicus GLO-30 via Planetary Computer.`,
          });
        }
        return fallback;
      } catch (fallbackError) {
        if (options.signal?.aborted) throw options.signal.reason ?? fallbackError;
        const fallbackMessage = fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
        throw new Error(`Worldwide terrain unavailable (Mapterhorn: ${primaryMessage}; Planetary Computer fallback: ${fallbackMessage})`);
      }
    }
  }

  return decodePlanetaryOrService(
    bounds,
    endpoint === 'planetary-computer' ? 'planetary-computer' : 'service',
    endpoint,
    { signal: options.signal, fetch: options.fetch, buildHeightGrid, buildHeightGridSeam, decoderVersion },
  );
}

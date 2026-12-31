/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CrsEngine } from '@ifc-lite/geo';
import { createContextCrsEngine } from '@/lib/geo/context-crs';
import { NYC_CREDIT, nycCovers } from '@/lib/site-context/nyc-coverage';
import { NYC_BUILDINGS_FALLBACK } from '@/lib/site-context/site-context-issue-codes';
import { readNycFootprints } from './nycFootprints';
import { validateFootprintRequest } from './footprintContextRequest';
import {
  contextSnapshotFromFootprintIntermediate,
  createElevationGridSampler,
  readElevationMosaic,
  readOvertureFootprints,
  readTerrainGround,
  type ContextSnapshot,
  type DecodeTile,
  type FootprintMassingOptions,
  type OvertureFootprints,
} from '@ifc-lite/site-context';
import { COPERNICUS_DIRECT_BUDGET } from './elevationContextDecode';
import { decodeTerrainTile } from '@/lib/site-context/terrain-tile-decode';
import { surfaceForFootprints } from './footprintSurface';
import { sampleTerrainGroundGrid, type TerrainGroundGrid } from './terrainGroundGrid';
import { BUILDING_HEIGHTS_NOT_MEASURED, FOOTPRINT_GROUND_UNAVAILABLE, FOOTPRINT_PREVIEW_UNPLACED } from '@/lib/site-context/site-context-snapshot';

const BYTE_CAP = 16 * 1024 * 1024;

function groundSamplerFromGrid(grid: TerrainGroundGrid): (x: number, y: number) => number | null {
  return (x: number, y: number): number | null => sampleTerrainGroundGrid(grid, x, y);
}

/** Buildings that cross the site edge still need ground under them. */
function withMargin([west, south, east, north]: [number, number, number, number], metres = 100): [number, number, number, number] {
  const lat = metres / 111_320;
  const lon = lat / Math.max(0.01, Math.cos((south + north) / 2 * Math.PI / 180));
  return [west - lon, south - lat, east + lon, north + lat];
}

interface PreparedFootprints {
  value: unknown;
  source: { id: string; name: string };
  providerId: string;
  provenance: Record<string, string | number>;
}

export interface FootprintDecodeDeps {
  signal?: AbortSignal;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  decodeTile?: DecodeTile;
  elevationEndpoint?: string;
  readPublicFootprints?: (bounds: [number, number, number, number], signal?: AbortSignal) => Promise<OvertureFootprints>;
  readTerrainGround?: (bounds: [number, number, number, number], targetCrs: string, signal?: AbortSignal) => Promise<(x: number, y: number) => number | null>;
  extrude?: FootprintMassingOptions['extrude'];
}

/** Fixed operator service -> verified immutable intermediate.
 * Endpoint configuration belongs to the host build; descriptor files supply no URL.
 */
async function fetchPreparedFootprints(
  endpoint: string,
  bounds: [number, number, number, number],
  signal?: AbortSignal,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = fetch,
): Promise<PreparedFootprints> {
  const query = new URLSearchParams(Object.fromEntries(['west', 'south', 'east', 'north'].map((key, index) => [key, String(bounds[index])])));
  const timeout = AbortSignal.timeout(35_000);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const response = await fetchImpl(`${endpoint}?${query}`, { credentials: 'omit', redirect: 'error', cache: 'no-store', signal: requestSignal });
  if (!response.ok) throw new Error(`Prepared footprint service unavailable (HTTP ${response.status})`);
  if (response.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/json') throw new Error('Prepared footprint service requires JSON');
  const etag = response.headers.get('ETag');
  if (!etag || !/^"[a-f0-9]{64}"$/.test(etag)) throw new Error('Prepared footprint service requires an immutable SHA-256 artifact identity');
  const length = response.headers.get('Content-Length');
  if (length && (!/^\d+$/.test(length) || Number(length) > BYTE_CAP)) throw new Error('Prepared footprint artifact exceeds 16 MiB');
  if (!response.body) throw new Error('Prepared footprint response is empty');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > BYTE_CAP) throw new Error('Prepared footprint artifact exceeds 16 MiB');
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
  if (etag !== `"${digest}"`) throw new Error('Prepared footprint artifact digest mismatch');
  return {
    value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
    source: { id: `sha256:${digest}`, name: 'Prepared building footprints — visualization plane only' },
    providerId: 'prepared-footprints',
    // The manifest declares terms, not an artifact-specific use grant or ban.
    // Preserve the adapter's unknown permissions. Frozen export requires allow
    // and therefore remains refused; invented bans would also forbid the
    // canonical viewer's ordinary source retention and make preview unloadable.
    provenance: {
      inputDigest: `sha256:${digest}`,
      transport: 'fixed-local-manifest-service',
      rightsClassification: 'Unknown artifact-specific rights; experimental preview only. ODbL serving and derivative obligations require independent review.',
    },
  };
}

/** No operator service: read the public Overture release here and build the same intermediate. */
async function defaultReadPublicFootprints(
  bounds: [number, number, number, number],
  signal?: AbortSignal,
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>,
): Promise<OvertureFootprints> {
  const { default: init, IfcAPI, initExtras } = await import('@ifc-lite/wasm');
  await Promise.all([init(), initExtras()]);
  return readOvertureFootprints({
    bounds,
    ...(signal ? { signal } : {}),
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
    parseCityJson(bytes) {
      const api = new IfcAPI();
      try { return JSON.parse(api.parseCityJsonBytes(bytes)); }
      finally { api.free(); }
    },
  });
}

async function resolvePublicGroundSampler(
  bounds: [number, number, number, number],
  targetCrs: string,
  engine: CrsEngine,
  deps: FootprintDecodeDeps,
): Promise<{ sampler?: (x: number, y: number) => number | null; warning?: string; source?: string }> {
  const padded = withMargin(bounds);
  if (deps.readTerrainGround) {
    try {
      return { sampler: await deps.readTerrainGround(padded, targetCrs, deps.signal), source: 'custom-terrain-ground' };
    } catch (error) {
      if (deps.signal?.aborted) throw deps.signal.reason ?? error;
      const reason = error instanceof Error ? error.message : String(error);
      return { warning: `Context terrain ground unavailable (${reason}).` };
    }
  }
  try {
    const sampler = await readTerrainGround({
      bounds: padded,
      crs: targetCrs,
      engine,
      decodeTile: deps.decodeTile ?? decodeTerrainTile,
      ...(deps.signal ? { signal: deps.signal } : {}),
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
    });
    return { sampler, source: 'mapterhorn-ground' };
  } catch (primaryError) {
    if (deps.signal?.aborted) throw deps.signal.reason ?? primaryError;
    const primaryMsg = primaryError instanceof Error ? primaryError.message : String(primaryError);
    try {
      const spanDeg = Math.max(Math.abs(padded[2] - padded[0]), Math.abs(padded[3] - padded[1]));
      const mosaic = await readElevationMosaic({
        bounds: padded,
        imageIndex: spanDeg <= 0.04 ? 0 : 3,
        haloPixels: 1,
        catalog: 'planetary-computer',
        budget: COPERNICUS_DIRECT_BUDGET,
        timeoutMs: 30_000,
        ...(deps.signal ? { signal: deps.signal } : {}),
        ...(deps.fetch ? { fetch: deps.fetch } : {}),
      });
      if (deps.signal?.aborted) throw deps.signal.reason ?? new Error('Footprint context load cancelled');
      if (!mosaic.grids.length) {
        const gapMsg = mosaic.gaps[0]?.message ?? 'no elevation coverage';
        return { warning: `Context terrain ground unavailable (Mapterhorn: ${primaryMsg}; Copernicus fallback: ${gapMsg}).` };
      }
      const sampler = await createElevationGridSampler(mosaic.grids, targetCrs, engine);
      return { sampler, source: 'planetary-computer-ground' };
    } catch (fallbackError) {
      if (deps.signal?.aborted) throw deps.signal.reason ?? fallbackError;
      const fallbackMsg = fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
      return { warning: `Context terrain ground unavailable (Mapterhorn: ${primaryMsg}; Copernicus fallback: ${fallbackMsg}).` };
    }
  }
}

async function resolveConfiguredGroundSampler(
  bounds: [number, number, number, number],
  targetCrs: string,
  engine: CrsEngine,
  elevationEndpoint: string,
  deps: FootprintDecodeDeps,
): Promise<{ sampler?: (x: number, y: number) => number | null; warning?: string; source?: string }> {
  const padded = withMargin(bounds);
  const spanDeg = Math.max(Math.abs(padded[2] - padded[0]), Math.abs(padded[3] - padded[1]));
  const isPlanetary = elevationEndpoint === 'planetary-computer';
  try {
    const mosaic = await readElevationMosaic({
      bounds: padded,
      imageIndex: spanDeg <= 0.04 ? 0 : 3,
      haloPixels: 1,
      ...(deps.signal ? { signal: deps.signal } : {}),
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
      ...(isPlanetary
        ? { catalog: 'planetary-computer' as const, budget: COPERNICUS_DIRECT_BUDGET, timeoutMs: 30_000 }
        : { catalog: 'service' as const, transport: { kind: 'service' as const, endpoint: elevationEndpoint } }),
    });
    if (deps.signal?.aborted) throw deps.signal.reason ?? new Error('Footprint context load cancelled');
    if (!mosaic.grids.length) {
      const gapMsg = mosaic.gaps[0]?.message ?? 'no elevation coverage';
      return { warning: `Context terrain ground unavailable (${gapMsg}).` };
    }
    const sampler = await createElevationGridSampler(mosaic.grids, targetCrs, engine);
    return { sampler, source: isPlanetary ? 'planetary-computer-ground' : 'configured-elevation-service' };
  } catch (error) {
    if (deps.signal?.aborted) throw deps.signal.reason ?? error;
    const reason = error instanceof Error ? error.message : String(error);
    return { warning: `Context terrain ground unavailable (${reason}).` };
  }
}

/** Footprints -> the shared snapshot decoder, from the operator service when the build names one. */
export async function decodeFootprintContext(
  bounds: [number, number, number, number],
  targetCrs: string,
  endpoint = import.meta.env?.VITE_FOOTPRINT_SERVICE_URL?.trim(),
  massingMode: FootprintMassingOptions['mode'] = 'planar',
  groundGrid?: TerrainGroundGrid,
  deps: FootprintDecodeDeps = {},
): Promise<ContextSnapshot> {
  if (deps.signal?.aborted) throw deps.signal.reason ?? new Error('Footprint context load cancelled');
  validateFootprintRequest(bounds, targetCrs);
  const configuredEndpoint = endpoint?.trim() || undefined;
  let cityUnavailable = false;
  if (!configuredEndpoint && massingMode !== 'planar' && nycCovers(bounds)) {
    try {
      const nyc = await readNycFootprints(bounds, deps.signal, deps.fetch);
      deps.signal?.throwIfAborted();
      return await placeFootprints(nyc, bounds, targetCrs, massingMode, groundGrid, deps);
    } catch (error) {
      deps.signal?.throwIfAborted();
      // Never combine partial city coverage with another set of outlines.
      console.warn('[site-context] NYC buildings unavailable. Using worldwide footprints.', error);
      cityUnavailable = true;
    }
  }
  let prepared: PreparedFootprints;
  if (configuredEndpoint) {
    prepared = await fetchPreparedFootprints(configuredEndpoint, bounds, deps.signal, deps.fetch);
  } else {
    const overture = deps.readPublicFootprints
      ? await deps.readPublicFootprints(bounds, deps.signal)
      : await defaultReadPublicFootprints(bounds, deps.signal, deps.fetch);
    prepared = {
      value: overture.model,
      source: { id: `overture:${overture.release}:${bounds.join(',')}`, name: `Overture buildings ${overture.release}` },
      providerId: 'overture-maps',
      provenance: {
        transport: 'browser-range-reads',
        release: overture.release,
        requests: overture.transport.requests,
        bytes: overture.transport.bytes,
        rightsClassification: 'ODbL 1.0, read from the public release by this browser. An exported derivative database must stay under ODbL.',
      },
    };
  }
  const snapshot = await placeFootprints(prepared, bounds, targetCrs, massingMode, groundGrid, deps, configuredEndpoint);
  if (cityUnavailable) for (const layer of snapshot.layers) {
    layer.issues.unshift({ code: NYC_BUILDINGS_FALLBACK, severity: 'warning',
      message: 'New York City’s building data could not be used. Overture Maps footprints are shown for the whole area.' });
  }
  return snapshot;
}

async function placeFootprints(
  prepared: PreparedFootprints,
  bounds: [number, number, number, number],
  targetCrs: string,
  massingMode: FootprintMassingOptions['mode'],
  groundGrid: TerrainGroundGrid | undefined,
  deps: FootprintDecodeDeps,
  configuredEndpoint?: string,
): Promise<ContextSnapshot> {
  const engine = createContextCrsEngine();
  const { value: parsed, source: sourceMeta, providerId, provenance } = prepared;
  const city = providerId === 'nyc-oti';
  const hasFootprints = Boolean(
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    && Array.isArray((parsed as { features?: unknown }).features)
    && (parsed as { features: unknown[] }).features.length > 0,
  );
  let sampleGround: ((x: number, y: number) => number | null) | undefined;
  let groundUnavailableReason: string | undefined;
  let groundSource: string | undefined;
  const configuredElevation = (deps.elevationEndpoint !== undefined ? deps.elevationEndpoint : import.meta.env?.VITE_ELEVATION_SERVICE_URL)?.trim() || undefined;
  if (massingMode !== 'planar' && hasFootprints) {
    if (groundGrid) {
      sampleGround = groundSamplerFromGrid(groundGrid);
      groundSource = 'loaded-terrain-grid';
    } else if (configuredElevation) {
      const resolved = await resolveConfiguredGroundSampler(bounds, targetCrs, engine, configuredElevation, deps);
      sampleGround = resolved.sampler;
      groundUnavailableReason = resolved.warning;
      groundSource = resolved.source;
    } else if (!configuredEndpoint) {
      const resolved = await resolvePublicGroundSampler(bounds, targetCrs, engine, deps);
      sampleGround = resolved.sampler;
      groundUnavailableReason = resolved.warning;
      groundSource = resolved.source;
    } else {
      groundUnavailableReason = 'No loaded terrain ground grid is available for 3D building placement.';
    }
  }
  const { surface, unavailable } = await surfaceForFootprints(parsed, massingMode, targetCrs, groundGrid, deps);
  const massing: FootprintMassingOptions | undefined = massingMode !== 'planar' && sampleGround
    ? {
      mode: massingMode,
      extrude: deps.extrude ?? (await import('@ifc-lite/tiles3d')).extrudeContextMassing,
      sampleGroundElevation: sampleGround,
      foundationDepthMetres: 3,
      ...(surface ? { surface } : {}),
    }
    : undefined;
  const snapshot = await contextSnapshotFromFootprintIntermediate(parsed, sourceMeta, targetCrs, massing, engine);
  if (city) {
    // The live service has no release ID. Identify this extract by date and content.
    const retrieved = String(provenance.retrievedAt).slice(0, 10);
    const fingerprint = String(provenance.inputDigest).slice(0, 19);
    const text = `${NYC_CREDIT.text} · ${NYC_CREDIT.datasetId} · ${retrieved} · ${fingerprint} · Roof heights ft → m, extruded on context terrain`;
    for (const layer of snapshot.layers) layer.attribution = [{ ...NYC_CREDIT, text }];
    for (const source of snapshot.sources) source.rights.display = 'allow';
  }
  const outlines = snapshot.sources.filter(source => source !== surface?.source);
  if (unavailable) for (const layer of snapshot.layers) {
    layer.issues.push({ code: BUILDING_HEIGHTS_NOT_MEASURED, severity: 'warning',
      message: `No building height could be measured by lidar, so missing heights are estimated: ${unavailable}` });
  }
  if (sampleGround) {
    if (groundGrid?.verticalCrs) snapshot.frame.verticalCrs = groundGrid.verticalCrs;
    for (const layer of snapshot.layers) {
      let unplaced = 0;
      for (const feature of layer.features) {
        const preview = feature.attributes.FootprintPreview;
        const attributes = preview && typeof preview === 'object' && !Array.isArray(preview) ? preview.Attributes : null;
        const ground = attributes && typeof attributes === 'object' && !Array.isArray(attributes) ? attributes.ground_elevation_m : null;
        const unplacedParts = attributes && typeof attributes === 'object' && !Array.isArray(attributes) ? attributes.unplaced_ground_parts : 0;
        if ((city || feature.mesh) && (typeof ground !== 'number' || !Number.isFinite(ground) || (typeof unplacedParts === 'number' && unplacedParts > 0))) {
          feature.mesh = null;
          unplaced++;
        }
      }
      if (unplaced) {
        const message = `${unplaced} footprints lacked a usable ground sample or height and were omitted from the 3D preview.`;
        layer.complete = false;
        layer.coverage = { ...layer.coverage, status: 'partial', reasons: [...layer.coverage.reasons, message] };
        layer.issues.push({ code: FOOTPRINT_PREVIEW_UNPLACED, severity: 'warning', message, count: unplaced });
      }
    }
  } else if (massingMode !== 'planar' && hasFootprints) {
    const cause = groundUnavailableReason ?? 'Context terrain ground is unavailable.';
    snapshot.originHeight = {
      terrainHeight: null,
      reason: `${cause} 3D building placement suppressed because ground elevation is unavailable.`,
    };
    for (const layer of snapshot.layers) {
      let suppressed = 0;
      for (const feature of layer.features) {
        if (city || feature.mesh !== null) {
          feature.mesh = null;
          suppressed++;
        }
      }
      const message = suppressed > 0
        ? `${cause} 3D building placement suppressed for ${suppressed} fetched footprints to avoid placing them at Z=0; existing placed layers were kept. Retry when terrain recovers or switch to Flat 2D.`
        : `${cause} No building footprints found in this area.`;
      layer.complete = false;
      layer.coverage = {
        ...layer.coverage,
        status: 'partial',
        receivedExtent: null,
        reasons: [...layer.coverage.reasons, message],
      };
      layer.issues = [
        { code: FOOTPRINT_GROUND_UNAVAILABLE, severity: 'warning', message, ...(suppressed > 0 ? { count: suppressed } : {}) },
        ...layer.issues.filter((issue) => issue.code !== 'footprint-visualization-plane-only'),
      ];
    }
  }
  for (const source of outlines) {
    source.providerId = providerId;
    source.provenance = {
      ...source.provenance,
      ...provenance,
      ...(groundSource ? { groundSource } : massingMode !== 'planar' && hasFootprints ? { groundStatus: 'unavailable' } : {}),
    };
  }
  return snapshot;
}

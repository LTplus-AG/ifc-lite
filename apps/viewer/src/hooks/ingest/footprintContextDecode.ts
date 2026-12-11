/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { validateFootprintRequest } from './footprintContextRequest';
import { contextSnapshotFromFootprintIntermediate, type FootprintMassingOptions } from '@ifc-lite/site-context';
import type { TerrainGroundGrid } from './regionalContextClient';

const BYTE_CAP = 16 * 1024 * 1024;

function groundSamplerFromGrid(grid: TerrainGroundGrid): (x: number, y: number) => number | null {
  const { minE, minN, maxE, maxN, cols, rows, heights } = grid;
  const spanE = maxE - minE;
  const spanN = maxN - minN;
  return (x: number, y: number): number | null => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || spanE <= 0 || spanN <= 0) return null;
    const u = Math.max(0, Math.min(1, (x - minE) / spanE)) * (cols - 1);
    const v = Math.max(0, Math.min(1, (y - minN) / spanN)) * (rows - 1);
    const c0 = Math.floor(u), r0 = Math.floor(v);
    const c1 = Math.min(cols - 1, c0 + 1), r1 = Math.min(rows - 1, r0 + 1);
    const fx = u - c0, fy = v - r0;
    const h00 = heights[r0 * cols + c0]!, h10 = heights[r0 * cols + c1]!;
    const h01 = heights[r1 * cols + c0]!, h11 = heights[r1 * cols + c1]!;
    const h = (h00 * (1 - fx) + h10 * fx) * (1 - fy) + (h01 * (1 - fx) + h11 * fx) * fy;
    return Number.isFinite(h) ? h : null;
  };
}

/** Fixed operator service -> verified immutable intermediate -> shared snapshot decoder.
 * Endpoint configuration belongs to the host build; descriptor files supply no URL.
 */
export async function decodeFootprintContext(
  bounds: [number, number, number, number],
  targetCrs: string,
  endpoint = import.meta.env.VITE_FOOTPRINT_SERVICE_URL || '/api/context/footprints',
  massingMode: FootprintMassingOptions['mode'] = 'planar',
  groundGrid?: TerrainGroundGrid,
) {
  validateFootprintRequest(bounds, targetCrs);
  const query = new URLSearchParams(Object.fromEntries(['west', 'south', 'east', 'north'].map((key, index) => [key, String(bounds[index])])));
  const response = await fetch(`${endpoint}?${query}`, { credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(35_000) });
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
  const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  const sourceMeta = { id: `sha256:${digest}`, name: 'Prepared building footprints — visualization plane only' };
  const massing: FootprintMassingOptions | undefined = massingMode === 'planar'
    ? undefined
    : {
      mode: massingMode,
      extrude: (await import('@ifc-lite/tiles3d')).extrudeContextMassing,
      ...(groundGrid ? { sampleGroundElevation: groundSamplerFromGrid(groundGrid), foundationDepthMetres: 3 } : {}),
    };
  const snapshot = await contextSnapshotFromFootprintIntermediate(parsed, sourceMeta, targetCrs, massing);
  if (groundGrid?.verticalCrs && massingMode !== 'planar') {
    snapshot.frame.verticalCrs = groundGrid.verticalCrs;
  }
  for (const source of snapshot.sources) {
    source.providerId = 'prepared-footprints';
    // The manifest declares terms, not an artifact-specific use grant or ban.
    // Preserve the adapter's unknown permissions. Frozen export requires allow
    // and therefore remains refused; invented bans would also forbid the
    // canonical viewer's ordinary source retention and make preview unloadable.
    source.provenance = { ...source.provenance, inputDigest: `sha256:${digest}`, transport: 'fixed-local-manifest-service',
      rightsClassification: 'Unknown artifact-specific rights; experimental preview only. ODbL serving and derivative obligations require independent review.' };
  }
  return snapshot;
}


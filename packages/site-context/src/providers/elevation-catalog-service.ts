/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { ELEVATION_CATALOG } from './elevation.js';
import { DEFAULT_ELEVATION_BUDGET } from './elevation-read.js';
import { ElevationReadError, elevationServiceEndpoint } from './elevation-range.js';
import type { ElevationCogSource, ElevationWindowOptions } from './elevation-types.js';

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ElevationReadError('invalid-request', 'Malformed elevation catalog');
  return value as Record<string, unknown>;
}
function text(value: unknown, maximum: number): string {
  if (typeof value !== 'string' || !value || value.length > maximum) throw new ElevationReadError('invalid-request', 'Unbounded elevation catalog field');
  return value;
}

/** Transport admission only; raster interpretation remains the shared COG path. */
export async function readServiceElevationCatalog(
  options: ElevationWindowOptions,
  signal: AbortSignal,
  usage: { requests: number; bytes: number; reservedBytes?: number } = { requests: 0, bytes: 0, reservedBytes: 0 },
) {
  if (options.transport?.kind !== 'service') throw new ElevationReadError('invalid-request', 'Service catalog requires an explicit elevation service transport');
  const endpoint = elevationServiceEndpoint(options.transport.endpoint);
  const budget = { ...DEFAULT_ELEVATION_BUDGET, ...options.budget };
  if (signal.aborted) throw new ElevationReadError('cancelled', 'Elevation catalog request cancelled');
  if (usage.requests >= budget.maxRequests) {
    throw new ElevationReadError('budget-exceeded', 'Elevation request budget exceeded before catalog discovery');
  }
  const usedBytes = usage.reservedBytes ?? usage.bytes;
  const remainingBytes = budget.maxBytes - usedBytes;
  if (remainingBytes <= 0) {
    throw new ElevationReadError('budget-exceeded', 'Elevation byte budget exceeded before catalog discovery');
  }
  const [west, south, east, north] = options.bounds;
  const url = `${endpoint}/catalog?west=${west}&south=${south}&east=${east}&north=${north}`;
  usage.requests++;
  const response = await (options.fetch ?? fetch)(url, { signal, redirect: 'error', credentials: 'omit' });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new ElevationReadError('source-unavailable', `Elevation catalog unavailable (HTTP ${response.status})`);
  }
  const cap = Math.min(256 * 1024, remainingBytes);
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let length = 0;
  try {
    for (;;) {
      const chunk = await reader.read(); if (chunk.done) break;
      length += chunk.value.byteLength;
      usage.bytes += chunk.value.byteLength;
      if (usage.reservedBytes !== undefined) usage.reservedBytes += chunk.value.byteLength;
      if (length > cap) throw new ElevationReadError('budget-exceeded', 'Elevation catalog exceeds its admitted response bytes');
      chunks.push(chunk.value);
    }
  } finally { await reader.cancel(); reader.releaseLock(); }
  const bytes = new Uint8Array(length); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const catalog = object(JSON.parse(new TextDecoder().decode(bytes)));
  if (catalog.schemaVersion !== 1 || !Array.isArray(catalog.tiles) || catalog.tiles.length > 64) {
    throw new ElevationReadError('invalid-request', 'Unsupported or oversized service elevation catalog');
  }
  const digest = text(catalog.digest, 71);
  if (!/^sha256:[a-f0-9]{64}$/.test(digest)) throw new ElevationReadError('invalid-request', 'Elevation catalog digest is missing');
  text(catalog.revision, 256);
  const seen = new Set<string>();
  const sources: ElevationCogSource[] = catalog.tiles.map(value => {
    const pin = object(value); const id = text(pin.id, 64);
    const match = /^Copernicus_DSM_COG_10_([NS])(\d{2})_00_([EW])(\d{3})_00_DEM$/.exec(id);
    if (!match || seen.has(id)) throw new ElevationReadError('invalid-request', 'Duplicate or unsupported elevation object identity');
    seen.add(id);
    const x = Number(match[4]) * (match[3] === 'W' ? -1 : 1);
    const y = Number(match[2]) * (match[1] === 'S' ? -1 : 1);
    if (x < -180 || x >= 180 || y < -90 || y >= 90) throw new ElevationReadError('invalid-request', 'Elevation tile outside geographic domain');
    const bounds: [number, number, number, number] = [x, y, x + 1, y + 1];
    if (!Array.isArray(pin.bounds) || pin.bounds.length !== 4 || !pin.bounds.every((coordinate, i) => coordinate === bounds[i])) {
      throw new ElevationReadError('invalid-request', 'Elevation bounds disagree with source identity');
    }
    const expected = `https://copernicus-dem-30m.s3.amazonaws.com/${id}/${id}.tif`;
    if (pin.url !== expected) throw new ElevationReadError('invalid-request', 'Elevation catalog names an unapproved asset URL');
    const etag = text(pin.etag, 80);
    if (!/^"[a-fA-F0-9]{32}(?:-\d+)?"$/.test(etag) || typeof pin.byteLength !== 'number'
      || !Number.isSafeInteger(pin.byteLength) || pin.byteLength < 1 || pin.byteLength > 512 * 1024 * 1024) {
      throw new ElevationReadError('invalid-request', 'Invalid elevation object pin');
    }
    const modified = text(pin.lastModified, 64);
    if (!Number.isFinite(Date.parse(modified))) throw new ElevationReadError('invalid-request', 'Invalid elevation modification timestamp');
    return { ...ELEVATION_CATALOG[0], id, url: expected, etag, byteLength: pin.byteLength, bounds,
      revision: `Catalog ${digest}; AWS object Last-Modified ${modified}; ETag ${etag}` };
  });
  return { sources, transport: { requests: 1, bytes: length }, digest };
}

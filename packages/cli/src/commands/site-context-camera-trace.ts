/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { TilesetCameraSession, type CameraSessionFeature, type FetchLike } from '@ifc-lite/tiles3d';
import { SiteContextFormatError } from '@ifc-lite/site-context';
import { readBoundedContextFile, assertDistinctContextOutput, writeDistinctContextOutput } from './site-context-file.js';
import { printJson } from '../output.js';

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SiteContextFormatError('Camera trace requires JSON objects');
  return value as Record<string, unknown>;
}
function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value || value.length > 4096) throw new SiteContextFormatError(`Invalid ${label}`);
  return value;
}

function isLocalhost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

function parseTrustedOrigin(raw: string): URL {
  if (!raw || raw.length > 4096 || /[\s\\?#]/.test(raw)) {
    throw new SiteContextFormatError('Invalid --tileset-origin: expected an origin URL such as https://tiles.example');
  }
  let parsed: URL;
  try { parsed = new URL(raw); } catch {
    throw new SiteContextFormatError('Invalid --tileset-origin: expected an absolute origin URL');
  }
  if (parsed.username || parsed.password) {
    throw new SiteContextFormatError('--tileset-origin must not contain embedded URL credentials');
  }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocalhost(parsed.hostname))) {
    throw new SiteContextFormatError('--tileset-origin requires HTTPS (HTTP is allowed only for localhost)');
  }
  if (parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new SiteContextFormatError('--tileset-origin must specify an origin only (no path, query or fragment)');
  }
  return parsed;
}

function assertDestination(raw: string, trusted: URL, label: string): URL {
  let parsed: URL;
  try { parsed = new URL(raw); } catch {
    throw new SiteContextFormatError(`Invalid ${label}`);
  }
  if (parsed.username || parsed.password) {
    throw new SiteContextFormatError(`Camera trace refuses URL credentials in ${label}`);
  }
  if (parsed.protocol !== trusted.protocol || parsed.origin !== trusted.origin) {
    throw new SiteContextFormatError(`Camera trace refused ${label} outside trusted --tileset-origin (${trusted.origin})`);
  }
  return parsed;
}

/** Finite explicit camera replay; reports residency and source identity without exporting source geometry. */
export async function replayContextCamera(
  input: string,
  output: string,
  tilesetOrigin: string,
  json: boolean,
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>,
): Promise<void> {
  await assertDistinctContextOutput(input, output);
  const trusted = parseTrustedOrigin(tilesetOrigin);
  const bytes = await readBoundedContextFile(input, 1024 * 1024, '--camera-trace');
  const trace = record(JSON.parse(bytes.toString('utf8')));
  if (trace.version !== 1 || !Array.isArray(trace.frames) || trace.frames.length < 1 || trace.frames.length > 256) {
    throw new SiteContextFormatError('Camera trace version 1 requires 1–256 frames');
  }
  const url = assertDestination(text(trace.url, 'tileset URL'), trusted, 'tileset URL').href;
  const identityProperty = text(trace.identityProperty, 'source identity property');
  // Validate the entire finite trace before any network activity.
  const frames = trace.frames.map(value => {
    const frame = record(value);
    if (!Array.isArray(frame.bounds) || frame.bounds.length !== 4 || !frame.bounds.every(n => typeof n === 'number' && Number.isFinite(n))) {
      throw new SiteContextFormatError('Each camera frame requires four finite WGS84 bounds');
    }
    const [west, south, east, north] = frame.bounds as number[];
    if (west < -180 || west > 180 || east < -180 || east > 180 || south < -90 || north > 90 || south > north) {
      throw new SiteContextFormatError('Camera bounds exceed the geographic domain');
    }
    const error = frame.maxGeometricError ?? 0;
    if (typeof error !== 'number' || !Number.isFinite(error) || error < 0) throw new SiteContextFormatError('Invalid camera geometric error');
    return { region: { west, south, east, north }, error };
  });
  const transport = fetchImpl ?? globalThis.fetch;
  if (!transport) throw new SiteContextFormatError('No fetch implementation available for camera replay');
  const guardedFetch: FetchLike = async (requestUrl, init) => {
    assertDestination(requestUrl, trusted, 'tileset request URL');
    const response = await transport(requestUrl, { ...init, redirect: 'error', credentials: 'omit' });
    if (response.url) assertDestination(response.url, trusted, 'tileset response URL');
    return response;
  };
  let displayed: readonly CameraSessionFeature[] = [];
  const session = new TilesetCameraSession(
    {
      url,
      identityProperty,
      allowedProtocols: [trusted.protocol],
      allowedOrigins: [trusted.origin],
      fetch: guardedFetch,
    },
    { replace: features => { displayed = features; } },
  );
  const rows = [];
  try {
    for (const frame of frames) {
      const start = performance.now();
      const result = await session.update(frame.region, frame.error);
      rows.push({ bounds: frame.region, maxGeometricError: frame.error, state: result.state, reason: result.reason,
        elapsedMs: performance.now() - start, stats: session.stats,
        sampleIdentities: displayed.slice(0, 10).map(f => ({ source: f.key, localId: f.localId })),
        issues: result.read?.issues ?? [] });
    }
  } finally { session.dispose(); }
  const report = { version: 1, mode: 'bounded-camera-window-replay', url, identityProperty, frames: rows, disposed: session.stats,
    limitations: ['Headless decoded residency; renderer/codec heaps and GPU adoption are not measured.',
      'Partial queries retain the entire previous view; no per-child progressive adoption.',
      'Source identity is declared by the supplied property, without geometric matching.'] };
  await writeDistinctContextOutput(input, output, new TextEncoder().encode(JSON.stringify(report, null, 2)));
  if (json) printJson(report);
  else process.stdout.write(`Replayed ${rows.length} camera windows into ${output}\n`);
}

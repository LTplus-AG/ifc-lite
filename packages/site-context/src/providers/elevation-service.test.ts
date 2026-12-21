/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { expect, it, vi } from 'vitest';
import { readPinnedElevationWindow } from './elevation-read.js';
import { elevationRangeClient } from './elevation-range.js';
import type { ElevationCogSource } from './elevation-types.js';
import RASTERS from './__fixtures__/elevation-rasters.json' with { type: 'json' };

const data = Uint8Array.from(atob(RASTERS.files.point), c => c.charCodeAt(0));
const source: ElevationCogSource = {
  id: 'fixed-source', url: 'https://upstream.test/pinned.tif', etag: '"fixed"', byteLength: data.length,
  revision: 'synthetic-v1', kind: 'DSM', bounds: [7, 46, 8, 47],
  frame: { crs: 'EPSG:4326', verticalCrs: 'EPSG:3855', horizontalUnitToMetres: null, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
  rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' },
  attribution: 'Synthetic control', modifiedAttribution: null, liabilityNotice: null, noticeClauses: [],
  termsUrl: 'https://upstream.test/terms', rightsConditions: [], accuracyMetres: null, uncertainty: [], acquisition: null, overviewResampling: 'unknown',
};
const budget = { maxRequests: 2, maxBytes: 4 * 1024 * 1024, maxSamples: 100, maxDecodedBytes: 1024 };

it('P2 service transport decodes TIFF through openCog while preserving upstream provenance', async () => {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const request = new URL(url, 'https://viewer.test');
    expect(request.pathname).toBe('/api/context/elevation/fixed-source');
    expect([...new Headers(init?.headers)]).toEqual([]);
    expect(init?.credentials).toBe('omit'); expect(init?.redirect).toBe('error');
    const start = Number(request.searchParams.get('start')), end = Number(request.searchParams.get('end'));
    return new Response(data.slice(start, end + 1), { status: 206, headers: {
      ETag: source.etag, 'Content-Range': `bytes ${start}-${end}/${data.length}`, 'Content-Length': String(end - start + 1),
    } });
  });
  const result = await readPinnedElevationWindow(source, { bounds: [7, 46.25, 7.75, 47], imageIndex: 0,
    haloPixels: 0, fetch, transport: { kind: 'service', endpoint: '/api/context/elevation' } });
  expect(result.kind).toBe('grid');
  if (result.kind !== 'grid') return;
  expect(result.grid.elevations[0]).toBe(10); expect(result.grid.nodata[5]).toBe(1);
  expect(result.grid.source.url).toBe(source.url); expect(result.grid.source.etag).toBe(source.etag);
  expect(fetch).toHaveBeenCalled();
});

it('P2 service refuses oversized ranges and invalid endpoints before network activity', async () => {
  const fetch = vi.fn();
  const large = { ...source, byteLength: 10_000_000 };
  const oversized = elevationRangeClient(large, budget, fetch, undefined, { kind: 'service', endpoint: '/api/context/elevation' });
  await expect(oversized.get(large.url, { headers: { Range: 'bytes=0-2097152' } })).rejects.toThrow('range cap');
  for (const endpoint of ['//other.test/relay', 'http://remote.test/relay', 'https://user:password@service.test/relay', '/relay?token=secret', '/relay#secret', '/\\evil.test']) {
    const invalid = elevationRangeClient(source, budget, fetch, undefined, { kind: 'service', endpoint });
    await expect(invalid.get(source.url, { headers: { Range: 'bytes=0-10' } })).rejects.toThrow();
  }
  expect(fetch).not.toHaveBeenCalled();
});

it('P2 service retains pin validation and cancellation without retry or direct fallback', async () => {
  const fetch = vi.fn(async () => new Response(data.slice(0, 10), { status: 206, headers: { ETag: '"changed"' } }));
  const client = elevationRangeClient(source, budget, fetch, undefined, { kind: 'service', endpoint: 'https://service.test/elevation' });
  await expect(client.get(source.url, { headers: { Range: 'bytes=0-9' } })).rejects.toThrow('ETag');
  expect(fetch).toHaveBeenCalledTimes(1);
  const abort = new AbortController(); abort.abort();
  const cancelled = elevationRangeClient(source, budget, fetch, abort.signal, { kind: 'service', endpoint: '/api/context/elevation' });
  await expect(cancelled.get(source.url, { headers: { Range: 'bytes=0-9' } })).rejects.toThrow('cancelled');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('P2 service cancels an in-progress range body through its passed AbortSignal', async () => {
  const abort = new AbortController();
  let bodyStarted: (() => void) | undefined;
  const started = new Promise<void>(resolve => { bodyStarted = resolve; });
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      init?.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')), { once: true });
      bodyStarted?.();
    },
  }), { status: 206, headers: { ETag: source.etag, 'Content-Range': `bytes 0-9/${source.byteLength}`, 'Content-Length': '10' } }));
  const client = elevationRangeClient(source, budget, fetch, abort.signal, { kind: 'service', endpoint: '/api/context/elevation' });
  const reading = client.get(source.url, { headers: { Range: 'bytes=0-9' } });
  await started; abort.abort();
  await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(client.usage.bytes).toBe(0);
});


it('P2 disabled or protected service reports unavailable instead of a fabricated changed source', async () => {
  for (const status of [401, 403, 404, 429, 502]) {
    const fetch = vi.fn(async () => new Response(null, { status }));
    const client = elevationRangeClient(source, budget, fetch, undefined, { kind: 'service', endpoint: '/api/context/elevation' });
    await expect(client.get(source.url, { headers: { Range: 'bytes=0-9' } })).rejects.toMatchObject({ code: 'source-unavailable' });
    expect(fetch).toHaveBeenCalledTimes(1);
  }
});

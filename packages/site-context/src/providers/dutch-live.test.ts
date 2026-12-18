/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WORLDWIDE_CONTEXT_CATALOG, planContext, readDutchTerrain, readBgtContext } from '../index.js';

const west = { key: 'M_25GN1', bytes: 346218632, etag: '0x8DB16E24BC94A15', fixture: 'ahn-seam-west.tif' };
const east = { key: 'M_25GN2', bytes: 305828970, etag: '0x8DB16E24BC94A16', fixture: 'ahn-seam-east.tif' };
const seam = [124998, 487000, 125002, 487002] as const;
const lastModified = 'Sat, 25 Feb 2023 03:42:19 GMT';

function mockUpstream() {
  const state = { unavailable: '', westEtag: west.etag };
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const tile = [west, east].find(record => String(input).endsWith(`/dtm_05m/${record.key}.tif`));
    if (!tile || tile.key === state.unavailable) return new Response(null, { status: 503 });
    expect(init).toMatchObject({ redirect: 'error', credentials: 'omit' });
    const etag = tile === west ? state.westEtag : tile.etag;
    if (init?.method === 'HEAD') return new Response(null, { headers: {
      etag, 'content-length': String(tile.bytes), 'last-modified': lastModified,
    } });
    const headers = new Headers(init?.headers);
    if (headers.get('if-match') !== etag) return new Response(null, { status: 412 });
    const range = /^bytes=(\d+)-(\d+)$/.exec(headers.get('range') ?? '');
    assertRange(range);
    const start = Number(range[1]), end = Number(range[2]);
    const fixture = readFileSync(new URL(`./__fixtures__/${tile.fixture}`, import.meta.url));
    // A small synthetic GeoTIFF at each selected sheet edge; unused source bytes
    // are virtual padding so the production catalogue length remains authoritative.
    const body = new Uint8Array(end - start + 1);
    body.set(fixture.subarray(start, end + 1));
    return new Response(body, { status: 206, headers: {
      etag, 'content-range': `bytes ${start}-${end}/${tile.bytes}`, 'content-length': String(body.length),
    } });
  });
  return { state, fetch };
}

function assertRange(value: RegExpExecArray | null): asserts value is RegExpExecArray {
  if (!value) throw new Error('Expected one explicit upstream range');
}

function localFetch(handler: (req: Request) => Promise<Response>) {
  return (url: string, init?: RequestInit) => handler(new Request(new URL(url, 'http://localhost'), init));
}

describe('Dutch live provider and same-origin relay', () => {
  // The existing barrel survives production reverts. Fail by assertion before
  // importing the new relay module or calling an absent provider.
  beforeEach(() => expect(typeof readDutchTerrain).toBe('function'));
  afterEach(() => vi.unstubAllGlobals());

  it('discovers adjacent sheets and maps both onto a single pixel-centred NAP grid', async () => {
    const { createDutchAhnRelay } = await import('../../../../server/sources/dutch-ahn-relay.js');
    const upstream = mockUpstream();
    const result = await readDutchTerrain({ bounds: seam, fetch: localFetch(createDutchAhnRelay(upstream.fetch)) });
    expect(result.gaps).toEqual([]);
    expect(result.grid).toMatchObject({ width: 8, height: 4, origin: [124998.25, 487001.75], spacing: [0.5, -0.5],
      frame: { crs: 'EPSG:28992', verticalCrs: 'EPSG:5709' }, validSamples: 32 });
    expect(Array.from(result.grid?.elevations.slice(0, 8) ?? [])).toEqual([2, 2, 2, 2, 3, 3, 3, 3]);
    expect(result.sources.map(source => source.id)).toEqual(['ahn4:dtm_05m:M_25GN1', 'ahn4:dtm_05m:M_25GN2']);
    expect(result.transport.pinRequests).toBe(2);
    expect(result.transport.rangeRequests).toBeGreaterThan(0);

  });

  it('qualifies Dutch catalogue discovery and leaves the baseline selectable without the relay', () => {
    const bounds: [number, number, number, number] = [5.118, 52.089, 5.12, 52.091];
    const availableAdapters = ['ahn4-dtm-05m-v1', 'copernicus-elevation-v1', 'bgt-context-v1'];
    const choose = (availableCapabilities: string[]) => planContext({
      bounds, layers: ['terrain'], availableAdapters, availableCapabilities,
    }, WORLDWIDE_CONTEXT_CATALOG).layers[0].patches[0].choices.map(choice => choice.datasetId);
    expect(choose(['dutch-ahn-relay', 'elevation-relay'])).toEqual(['ahn4-dtm-05m', 'copernicus-dsm-30m']);
    expect(choose(['elevation-relay'])).toEqual(['copernicus-dsm-30m']);
  });

  it('preserves the available side when a sheet fails, leaving missing elevations unknown', async () => {
    const { createDutchAhnRelay } = await import('../../../../server/sources/dutch-ahn-relay.js');
    const upstream = mockUpstream();
    upstream.state.unavailable = east.key;
    const result = await readDutchTerrain({ bounds: seam, fetch: localFetch(createDutchAhnRelay(upstream.fetch)) });
    expect(result.gaps).toEqual([
      expect.objectContaining({ code: 'relay-unavailable', bounds: [125000, 487000, 125002, 487002] }),
      expect.objectContaining({ code: 'no-data' }),
    ]);
    expect(Array.from(result.grid?.nodata.slice(0, 8) ?? [])).toEqual([0, 0, 0, 0, 1, 1, 1, 1]);
    expect(result.grid?.elevations[4]).toBeNaN();
  });

  it('rechecks source revisions before warm reuse, and hands each caller its own mask', async () => {
    const { createDutchAhnRelay } = await import('../../../../server/sources/dutch-ahn-relay.js');
    const upstream = mockUpstream();
    vi.stubGlobal('fetch', localFetch(createDutchAhnRelay(upstream.fetch)));
    const cold = await readDutchTerrain({ bounds: seam });
    expect(cold.transport.cacheHit).toBe(false);
    cold.grid?.nodata.fill(1);
    const warm = await readDutchTerrain({ bounds: seam });
    expect(warm.transport).toMatchObject({ pinRequests: 2, cacheHit: true, rangeBytes: 0, rangeRequests: 0 });
    expect(warm.grid?.nodata[0]).toBe(0);
    upstream.state.westEtag = '0x9DB16E24BC94A15';
    const changed = await readDutchTerrain({ bounds: seam });
    expect(changed.transport.cacheHit).toBe(false);
    expect(changed.sources[0].etag).toBe(upstream.state.westEtag);
  });

  it('reports out-of-catalogue, invalid and cancelled work before transport', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 502 }));
    expect((await readDutchTerrain({ bounds: [0, 0, 1, 1], fetch })).gaps[0].code).toBe('outside-source');
    expect((await readDutchTerrain({ bounds: [0, 0, 251, 1], fetch })).gaps[0].code).toBe('invalid-request');
    expect((await readDutchTerrain({ bounds: seam, signal: AbortSignal.abort(), fetch })).gaps[0].code).toBe('cancelled');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('cancels during the in-flight metadata request', async () => {
    const abort = new AbortController();
    let started: () => void = () => undefined;
    const began = new Promise<void>(resolve => { started = resolve; });
    const fetch = vi.fn(async (_url: string, init?: RequestInit): Promise<Response> => new Promise((_resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      started();
    }));
    const result = readDutchTerrain({ bounds: seam, fetch, signal: abort.signal });
    await began;
    abort.abort();
    expect((await result).gaps.some(gap => gap.code === 'cancelled')).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('rejects unknown sheets, cross-site calls, wildcard pins, and oversized ranges', async () => {
    const { createDutchAhnRelay } = await import('../../../../server/sources/dutch-ahn-relay.js');
    const upstream = mockUpstream();
    const fetch = localFetch(createDutchAhnRelay(upstream.fetch));
    const route = '/api/context/dutch-ahn';
    expect(await (await fetch(route)).json()).toEqual({ capability: 'dutch-ahn-relay', revision: 1 });
    expect((await fetch(`${route}?tile=https://example.com/object`)).status).toBe(404);
    expect((await fetch(`${route}?tile=${west.key}`, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status).toBe(403);
    expect((await fetch(`${route}?tile=${west.key}&start=0&end=1&etag=*`)).status).toBe(400);
    expect((await fetch(`${route}?tile=${west.key}&start=0&end=2097152&etag=${west.etag}`)).status).toBe(400);
    expect(upstream.fetch).not.toHaveBeenCalled();
  });

  it('limits concurrent relay requests instead of queueing them', async () => {
    const { createDutchAhnRelay } = await import('../../../../server/sources/dutch-ahn-relay.js');
    let finish: () => void = () => undefined;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const upstream = mockUpstream();
    const fetch = localFetch(createDutchAhnRelay(async (input, init) => {
      await gate;
      return upstream.fetch(input, init);
    }));
    const url = `/api/context/dutch-ahn?tile=${west.key}`;
    const waiting = Array.from({ length: 4 }, () => fetch(url));
    try { expect((await fetch(url)).status).toBe(429); }
    finally { finish(); }
    expect((await Promise.all(waiting)).every(response => response.status === 200)).toBe(true);
  });

  it('refuses changed pins, full upstream responses, and mismatched actual lengths', async () => {
    const { createDutchAhnRelay } = await import('../../../../server/sources/dutch-ahn-relay.js');
    const url = `/api/context/dutch-ahn?tile=${west.key}&start=0&end=1&etag=${west.etag}`;
    expect((await localFetch(createDutchAhnRelay(async () => new Response(null, { status: 412 })))(url)).status).toBe(412);
    expect((await localFetch(createDutchAhnRelay(async () => new Response('whole object')))(url)).status).toBe(502);
    const headers = { etag: west.etag, 'content-length': '2', 'content-range': `bytes 0-1/${west.bytes}` };
    for (const body of ['x', 'xxx']) {
      expect((await localFetch(createDutchAhnRelay(async () => new Response(body, { headers, status: 206 })))(url)).status).toBe(502);
    }
  });

  it('caps dense BGT pagination per layer and continues the other layers', async () => {
    const fetch = vi.fn(async (href: string) => {
      const url = new URL(href);
      const next = Number(url.searchParams.get('cursor') ?? '0') + 1;
      url.searchParams.set('cursor', String(next));
      return Response.json({ type: 'FeatureCollection', features: [], numberReturned: 0,
        links: href.includes('/wegdeel/') ? [{ rel: 'next', href: url.href }] : [] }, {
        headers: { 'Content-Crs': '<http://www.opengis.net/def/crs/EPSG/0/28992>' },
      });
    });
    const result = await readBgtContext({ bounds: seam, fetch });
    expect(result.transport.requests).toBe(11);
    expect(result.gaps).toEqual([{ collection: 'wegdeel', message: expect.stringContaining('page limit') }]);
    expect(result.source.pages.map(page => page.collection)).toContain('vegetatieobject_punt');
  });

  it('spatially partitions dense roads and trees and deduplicates a shared active road identity', async () => {
    const bounds = [92100, 436800, 93000, 437700] as const;
    const road = { type: 'Feature', id: 'road-shared', properties: { lokaal_id: 'same', version: 'v1',
      status: 'bestaand', eind_registratie: null, termination_date: null, relatieve_hoogteligging: 0 },
    geometry: { type: 'Polygon', coordinates: [[[92100, 436800], [93000, 436800], [93000, 436810], [92100, 436800]]] } };
    const roadWindows = new Set<string>();
    const fetch = vi.fn(async (href: string) => {
      const url = new URL(href);
      const roadLayer = href.includes('/wegdeel/');
      if (roadLayer) roadWindows.add(url.searchParams.get('bbox') ?? '');
      return Response.json({ type: 'FeatureCollection', features: roadLayer ? [road] : [], numberReturned: roadLayer ? 1 : 0, links: [] },
        { headers: { 'Content-Crs': '<http://www.opengis.net/def/crs/EPSG/0/28992>' } });
    });
    const result = await readBgtContext({ bounds, fetch });
    expect(roadWindows.size).toBe(16);
    expect(result.transport.requests).toBe(34);
    expect(result.gaps).toEqual([]);
    expect(result.features).toMatchObject([{ id: 'road-shared', elevation: null, grade: 'at-grade', castsShadow: false, meshRole: 'road' }]);
  });

});

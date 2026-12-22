/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { planContext, WORLDWIDE_CONTEXT_CATALOG } from '../index.js';
import { readBgtContext } from './bgt.js';

const bounds = [120600, 487100, 120800, 487300] as const;
const pages: Record<string, string | undefined> = Object.fromEntries(Object.entries(
  JSON.parse(gunzipSync(readFileSync(new URL('./__fixtures__/amsterdam-bgt.json.gz', import.meta.url))).toString('utf-8')),
).map(([key, page]) => [key, JSON.stringify(page)]));
const contentCrs = '<http://www.opengis.net/def/crs/EPSG/0/28992>';

describe('Amsterdam source fixtures', () => {
  it('follows real PDOK road pages, filters historical records and separates contextual elevations', async () => {
    const fetch = vi.fn(async (href: string) => {
      const url = new URL(href);
      // The archive contains the historic unfiltered GeoJSON service payloads.
      if (url.searchParams.has('filter')) return new Response(null, { status: 400 });
      const collection = url.pathname.split('/').at(-2);
      const cursor = url.searchParams.get('cursor');
      const pageIndex = cursor === 'JHIs|zPIR3g' ? 1 : cursor === 'AQ1WPQ|zPIR3g' ? 2 : 0;
      const data = pages[`${collection}-${pageIndex}`];
      if (!data || (cursor && pageIndex === 0)) throw new Error('Unexpected fixture query');
      return new Response(data, { headers: { 'Content-Crs': contentCrs } });
    });
    const result = await readBgtContext({ bounds, fetch });
    expect(result.gaps).toEqual([]);
    expect(result.source.pages).toHaveLength(6);
    expect(result.transport.requests).toBe(10);
    expect(result.source.license).toBe('CC0-1.0');
    expect(result.excluded).toBe(74);
    const counts = new Map<string, number>();
    for (const { kind } of result.features) counts.set(kind, (counts.get(kind) ?? 0) + 1);
    expect(Object.fromEntries(counts)).toEqual({ water: 5, road: 135, 'bridge-deck': 3, 'bridge-part': 4, tree: 51 });
    expect(result.features.every(f => f.elevation === null && f.version && f.localId)).toBe(true);
    expect(result.features).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'water', display: 'water-level-required' }),
      expect.objectContaining({ kind: 'road', relativeLevel: 0, display: 'terrain-drape-valid-cells-only' }),
      expect.objectContaining({ kind: 'road', relativeLevel: 1, display: 'footprint-only' }),
      expect.objectContaining({ kind: 'bridge-deck', display: 'independent-deck-height-required' }),
      expect.objectContaining({ kind: 'tree', display: 'tree-symbol', geometry: expect.objectContaining({ type: 'Point' }) }),
    ]));
  });

  it('keeps partial coverage explicit when a page changes CRS or expands the query', async () => {
    const fetch = vi.fn(async (href: string) => {
      if (href.includes('/waterdeel/')) return new Response(pages['waterdeel-0']);
      const page = JSON.parse(pages['wegdeel-0'] ?? '{}');
      page.links = [{ rel: 'next', href: new URL('/other', href).href }];
      return Response.json(page, { headers: { 'Content-Crs': contentCrs } });
    });
    const result = await readBgtContext({ bounds, fetch });
    expect(result.gaps).toEqual(expect.arrayContaining([
      { collection: 'waterdeel', message: expect.stringContaining('Content-Crs') },
      { collection: 'wegdeel', message: expect.stringContaining('bounded query') },
    ]));
    expect(result.features.some(f => f.kind === 'road')).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('caps dense BGT pagination per layer and continues the other layers', async () => {
    const fetch = vi.fn(async (href: string) => {
      const url = new URL(href);
      const next = Number(url.searchParams.get('cursor') ?? '0') + 1;
      url.searchParams.set('cursor', String(next));
      return Response.json({ type: 'FeatureCollection', features: [], numberReturned: 0,
        links: href.includes('/wegdeel/') ? [{ rel: 'next', href: url.href }] : [] }, {
        headers: { 'Content-Crs': contentCrs },
      });
    });
    const result = await readBgtContext({ bounds: [124998, 487000, 125002, 487002], fetch });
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

describe('Dutch tree dataset in the worldwide catalogue', () => {
  const treeSources = (lon: number, lat: number) => planContext({
    bounds: [lon - 0.01, lat - 0.01, lon + 0.01, lat + 0.01], layers: ['vegetation'],
    availableAdapters: ['bgt-context-v1'], availableCapabilities: ['bgt-context'],
  }, WORLDWIDE_CONTEXT_CATALOG).layers[0].patches.map(patch => patch.choices.map(choice => choice.datasetId));

  it.each([
    ['Amsterdam', 4.90, 52.37], ['Maastricht', 5.69, 50.85], ['Hulst', 4.05, 51.28], ['Putte', 4.40, 51.355], ['Roermond', 5.99, 51.19],
  ])('covers %s', (_name, lon, lat) => {
    expect(treeSources(lon, lat)).toEqual([['bgt-vegetatieobject_punt']]);
  });

  it.each([
    ['Antwerp', 4.40, 51.22], ['Cologne', 6.96, 50.94], ['Düsseldorf', 6.78, 51.23],
  ])('does not cover %s', (_name, lon, lat) => {
    expect(treeSources(lon, lat)).toEqual([[]]);
  });
});

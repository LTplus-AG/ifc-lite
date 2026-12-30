/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolveCrs } from '@ifc-lite/geo';
import { strToU8, zipSync } from 'fflate';
import { beforeEach, describe, expect, it } from 'vitest';
import * as siteContext from '../src/index.js';
import type { CityModelData } from '../src/index.js';

const { fetchViennaBuildings, fetchViennaTerrain, viennaHeightToAdria } = siteContext;

const controls = [
  // Stadt Wien HOEHENFESTPKTADRIAOGD, PKT_NR DPT and HJM; published in both CRSs.
  { grid: [335.566, 348523.056], geographic: [16.33664978, 48.27505861], vienna: 299.512, adria: 456.192 },
  { grid: [6394.258, 343502.787], geographic: [16.41820003, 48.22988129], vienna: 5.690, adria: 162.370 },
] as const;

function cell(id: string, west: number, south: number, size: number) {
  const east = west + size;
  const north = south + size;
  return {
    geometry: { type: 'Polygon', coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]] },
    properties: { BNR1000: id, BNR5000: id },
  };
}

function index(features: ReturnType<typeof cell>[]) {
  return Response.json({ type: 'FeatureCollection', crs: { properties: { name: 'urn:ogc:def:crs:EPSG::31256' } }, features });
}

function cityModel(): CityModelData {
  return {
    version: '1.0', metadata: { referenceSystem: 'urn:ogc:def:crs,crs:EPSG::31256' }, complete: true, diagnostics: [],
    features: [325, 480].map(east => ({
      id: String(east), object_type: 'Building', origin: [east, 348515, 297], children: [], parents: [], attributes: {},
      mesh: {
        positions: [0, 0, 0, 3, 0, 0, 3, 3, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2],
        parts: [{ name: 'roof', first_index: 0, index_count: 3, geometry_index: 0, surface_index: 0, boundary_path: [], lod: '2', semantic: null }],
      },
    })),
  };
}

describe('Vienna municipal context', () => {
  beforeEach(() => {
    expect(fetchViennaBuildings).toBeTypeOf('function');
    expect(fetchViennaTerrain).toBeTypeOf('function');
    expect(viennaHeightToAdria).toBeTypeOf('function');
  });

  it('places the independent hillside and Danube benchmarks in the national grid and reconciles their two published heights', async () => {
    const projection = await resolveCrs({ epsg: 31256 });
    if (!projection) throw new Error('MGI GK East is unavailable');
    for (const control of controls) {
      const actual = projection.toWgs84([...control.grid]);
      if (!actual) throw new Error('Published Vienna control lies outside the projection');
      expect(Math.abs(actual[0] - control.geographic[0]) * 75_000).toBeLessThan(2);
      expect(Math.abs(actual[1] - control.geographic[1]) * 111_000).toBeLessThan(2);
      expect(viennaHeightToAdria(control.vienna)).toBeCloseTo(control.adria, 3);
    }
  });

  it('links repeated solid polygons to the municipal semantic definition before decoding', async () => {
    const polygon = '<gml:Polygon gml:id="roof"><gml:exterior><gml:LinearRing gml:id="ring"/></gml:exterior></gml:Polygon>';
    const member = '<gml:surfaceMember>' + polygon + '</gml:surfaceMember>';
    const xml = '<core:CityModel xmlns:core="http://www.opengis.net/citygml/1.0" xmlns="http://www.opengis.net/citygml/building/1.0" xmlns:gml="http://www.opengis.net/gml">'
      + '<core:cityObjectMember><Building><lod2Solid>' + member + '</lod2Solid><boundedBy>' + member
      + '</boundedBy><gml:pos>325 348515 299</gml:pos></Building></core:cityObjectMember>'
      + '<core:cityObjectMember><Building gml:id="outside"><gml:pos>1000 348515 299</gml:pos></Building></core:cityObjectMember>'
      + '</core:CityModel>';
    const archive = zipSync({ 'sheet.gml': strToU8(xml) });
    const fetcher: typeof fetch = async url => String(url).includes('data.wien.gv.at')
      ? index([cell('100-098', 0, 348500, 500)])
      : new Response(Uint8Array.from(archive));
    const result = await fetchViennaBuildings({
      bounds: [315, 348510, 350, 348550], fetch: fetcher,
      parseCityGml(bytes) {
        const normalized = new TextDecoder().decode(bytes);
        expect(normalized.match(/gml:id="roof"/g)).toHaveLength(1);
        expect(normalized.match(/gml:id="ring"/g)).toHaveLength(1);
        expect(normalized).toContain('xlink:href="#roof"');
        expect(normalized).toContain('<boundedBy>' + member + '</boundedBy>');
        expect(normalized).not.toContain('gml:id="outside"');
        return cityModel();
      },
    });
    expect(result.snapshot?.layers[0].features).toHaveLength(1);
  });

  it('deduplicates building IDs across sheets, filters the AOI and preserves Wiener Null heights', async () => {
    const archive = zipSync({ 'sheet.gml': strToU8('<test/>') });
    const result = await fetchViennaBuildings({
      bounds: [315, 348510, 350, 348550],
      fetch: async url => String(url).includes('data.wien.gv.at')
        ? index([cell('100-098', 0, 348500, 500), cell('099-098', -500, 348500, 500)])
        : new Response(Uint8Array.from(archive)),
      parseCityGml: cityModel,
    });
    expect(result.transport.tilesLoaded).toBe(2);
    expect(result.snapshot?.layers[0].features.map(feature => feature.id)).toEqual(['325']);
    expect(result.snapshot?.layers[0].features[0].origin).toEqual([325, 348515, 297]);
    expect(result.snapshot?.frame.verticalCrs).toBe('EPSG:8881');
    expect(result.coverage.status).toBe('partial');
  });

  it('requests centre and intersecting building sheets before padded neighbours', async () => {
    const archive = zipSync({ 'sheet.gml': strToU8('<test/>') });
    const requested: string[] = [];
    await fetchViennaBuildings({
      bounds: [315, 348510, 350, 348550],
      fetch: async url => {
        if (String(url).includes('data.wien.gv.at')) {
          return index([cell('099-098', -500, 348500, 500), cell('100-098', 0, 348500, 500)]);
        }
        requested.push(String(url).split('/').at(-1) ?? '');
        return new Response(Uint8Array.from(archive));
      },
      parseCityGml: cityModel,
    });
    expect(requested).toEqual(['100098_lod2_gml.zip', '099098_lod2_gml.zip']);
  });

  it('preserves display tessellation evidence and denies analysis for the derived mesh', async () => {
    const archive = zipSync({ 'sheet.gml': strToU8('<test/>') });
    const result = await fetchViennaBuildings({
      bounds: [315, 348510, 350, 348550],
      fetch: async url => String(url).includes('data.wien.gv.at')
        ? index([cell('100-098', 0, 348500, 500)])
        : new Response(Uint8Array.from(archive)),
      parseCityGml: () => {
        const model = cityModel();
        model.metadata.geometryUse = 'display-only';
        const part = model.features[0].mesh.parts[0];
        model.features[0].mesh.parts[0] = Object.assign(part, {
          semantic: { polygonId: 'municipal-face', sourceId: 'wall-2' },
          display_tessellation: { plane_band_m: 0.005, grid_limit_m: 0.01 },
        });
        return model;
      },
    });
    expect(result.snapshot?.sources[0].rights.analysis).toBe('deny');
    expect(result.snapshot?.sources[0].provenance.metadata).toMatchObject({ geometryUse: 'display-only' });
    expect(result.snapshot?.layers[0].features[0].provenance).toMatchObject({
      surfaces: { rows: [['roof', 0, 0, [], '2', {
        polygonId: 'municipal-face', displayTessellation: { planeBandMetres: 0.005, gridLimitMetres: 0.01 },
      }]] },
    });
  });

  it('normalizes municipal tree points without assigning elevation or shadow rights', async () => {
    expect(siteContext.readViennaTrees).toBeTypeOf('function');
    const result = await siteContext.readViennaTrees({
      bounds: [16.368, 48.206, 16.379, 48.212],
      fetch: async () => Response.json({
        type: 'FeatureCollection', crs: { properties: { name: 'urn:ogc:def:crs:EPSG::4326' } }, numberMatched: 2,
        features: [{ geometry: { type: 'Point', coordinates: [16.3788, 48.2113] }, properties: { BAUM_ID: 12265 } }],
      }),
    });
    expect(result.features).toEqual([{
      id: 'wien-baumkataster:12265', kind: 'tree', geometry: { type: 'Point', coordinates: [16.3788, 48.2113] },
      elevation: null, castsShadow: false, meshRole: null, species: null,
    }]);
    expect(result.gaps).toEqual([expect.stringContaining('did not return every tree')]);
  });

  it('relays only fixed ZIP sheets, forwards validators and stops a truncated stream', async () => {
    const module = await import('../../../server/sources/vienna-zip-relay.js').catch(error => ({ error }));
    expect(module).toHaveProperty('createViennaZipRelay');
    if (!('createViennaZipRelay' in module)) return;
    let calls = 0;
    const relay = module.createViennaZipRelay(async (url: string | URL | Request, init?: RequestInit) => {
      calls++;
      expect(String(url)).toBe('https://www.wien.gv.at/ma41datenviewer/downloads/geodaten/lod2_gml/105082_lod2_gml.zip');
      expect(init?.redirect).toBe('error');
      const etag = '"sheet:1"';
      if (new Headers(init?.headers).get('If-None-Match') === etag) {
        return new Response(null, { status: 304, headers: { ETag: etag } });
      }
      return new Response(new Uint8Array(22), { headers: {
        'Content-Length': '24', 'Content-Type': 'application/zip', ETag: etag,
      } });
    });
    const url = 'https://viewer.example/api/context/vienna?layer=buildings&sheet=105-082';
    expect((await relay(new Request(url + '&url=https://example.org'))).status).toBe(400);
    expect((await relay(new Request(url, { headers: { 'Sec-Fetch-Site': 'cross-site' } }))).status).toBe(403);
    expect(calls).toBe(0);
    const revalidated = await relay(new Request(url, { headers: { 'If-None-Match': '"sheet:1"' } }));
    expect(revalidated.status).toBe(304);
    expect(revalidated.headers.get('Cache-Control')).toContain('max-age=120');
    const truncated = await relay(new Request(url));
    await expect(truncated.arrayBuffer()).rejects.toThrow('Truncated Vienna ZIP');
  });

  it('hands back baseline terrain when no municipal asset can be loaded', async () => {
    const result = await fetchViennaTerrain({
      bounds: [315, 348510, 350, 348550],
      fetch: async url => String(url).includes('data.wien.gv.at') ? index([cell('24/2', 0, 347500, 2500)]) : new Response(null, { status: 403 }),
      buildHeightGrid: () => { throw new Error('No decoded terrain should reach the mesher'); },
    });
    expect(result.snapshot).toBeNull();
    expect(result.fallback).toBe('terrain');
    expect(result.coverage.reasons).toEqual(expect.arrayContaining([expect.stringContaining('403')]));
  });

  it('rejects an oversized AOI before fetching and cancels an in-flight catalogue request', async () => {
    const controller = new AbortController();
    let requests = 0;
    const fetcher: typeof fetch = async (_url, init) => {
      requests++;
      controller.abort(new DOMException('Test cancellation', 'AbortError'));
      init?.signal?.throwIfAborted();
      return index([]);
    };
    const request = { signal: controller.signal, fetch: fetcher, parseCityGml: cityModel };
    await expect(fetchViennaBuildings({ ...request, bounds: [0, 340000, 1001, 340010] })).rejects.toThrow(RangeError);
    expect(requests).toBe(0);
    await expect(fetchViennaBuildings({ ...request, bounds: [0, 340000, 10, 340010] })).rejects.toThrow('Test cancellation');
    expect(requests).toBe(1);
  });
});

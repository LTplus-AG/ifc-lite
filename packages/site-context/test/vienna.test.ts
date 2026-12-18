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

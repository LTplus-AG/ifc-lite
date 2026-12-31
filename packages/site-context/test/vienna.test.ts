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

  it('does not generate cross-member XLinks across or within CityGML batches', async () => {
    const shared = '<gml:Polygon gml:id="shared"><gml:exterior><gml:LinearRing gml:id="shared-ring"/></gml:exterior></gml:Polygon>';
    const local = '<gml:Polygon gml:id="local"><gml:exterior><gml:LinearRing gml:id="local-ring"/></gml:exterior></gml:Polygon>';
    const sharedMember = '<gml:surfaceMember>' + shared + '</gml:surfaceMember>';
    const localMember = '<gml:surfaceMember>' + local + '</gml:surfaceMember>';
    const filler = (n: number) =>
      `<core:cityObjectMember><Building gml:id="b${n}"><gml:pos>325 348515 299</gml:pos></Building></core:cityObjectMember>`;
    const xml = '<core:CityModel xmlns:core="http://www.opengis.net/citygml/1.0" xmlns="http://www.opengis.net/citygml/building/1.0" xmlns:gml="http://www.opengis.net/gml">'
      + '<core:cityObjectMember><Building gml:id="b1"><lod2Solid>' + localMember + sharedMember + '</lod2Solid>'
      + '<boundedBy>' + localMember + '</boundedBy><gml:pos>325 348515 299</gml:pos></Building></core:cityObjectMember>'
      + Array.from({ length: 15 }, (_, i) => filler(i + 2)).join('')
      + '<core:cityObjectMember><Building gml:id="b17"><boundedBy>' + sharedMember
      + '</boundedBy><gml:pos>325 348515 299</gml:pos></Building></core:cityObjectMember>'
      + '</core:CityModel>';
    const batches: string[] = [];
    const archive = zipSync({ 'sheet.gml': strToU8(xml) });
    await fetchViennaBuildings({
      bounds: [315, 348510, 350, 348550],
      fetch: async url => String(url).includes('data.wien.gv.at')
        ? index([cell('100-098', 0, 348500, 500)])
        : new Response(Uint8Array.from(archive)),
      parseCityGml(bytes) {
        batches.push(new TextDecoder().decode(bytes));
        return cityModel();
      },
    });
    expect(batches).toHaveLength(2);
    expect(batches[0]).toContain('xlink:href="#local"');
    expect(batches[0]).not.toContain('xlink:href="#shared"');
    expect(batches[0].match(/gml:id="shared"/g)).toHaveLength(1);
    expect(batches[1]).not.toContain('xlink:href="#shared"');
    expect(batches[1].match(/gml:id="shared"/g)).toHaveLength(1);
  });

  it('splits adjacent members sharing a polygon ID into separate batches without dangling links', async () => {
    const shared = '<gml:Polygon gml:id="dup"><gml:exterior><gml:LinearRing gml:id="dup-ring"/></gml:exterior></gml:Polygon>';
    const member = '<gml:surfaceMember>' + shared + '</gml:surfaceMember>';
    const xml = '<core:CityModel xmlns:core="http://www.opengis.net/citygml/1.0" xmlns="http://www.opengis.net/citygml/building/1.0" xmlns:gml="http://www.opengis.net/gml">'
      + '<core:cityObjectMember><Building gml:id="a"><lod2Solid>' + member + '</lod2Solid><gml:pos>325 348515 299</gml:pos></Building></core:cityObjectMember>'
      + '<core:cityObjectMember><Building gml:id="b"><boundedBy>' + member + '</boundedBy><gml:pos>325 348515 299</gml:pos></Building></core:cityObjectMember>'
      + '</core:CityModel>';
    const batches: string[] = [];
    const archive = zipSync({ 'sheet.gml': strToU8(xml) });
    await fetchViennaBuildings({
      bounds: [315, 348510, 350, 348550],
      fetch: async url => String(url).includes('data.wien.gv.at')
        ? index([cell('100-098', 0, 348500, 500)])
        : new Response(Uint8Array.from(archive)),
      parseCityGml(bytes) {
        batches.push(new TextDecoder().decode(bytes));
        return cityModel();
      },
    });
    expect(batches).toHaveLength(2);
    for (const batch of batches) {
      expect(batch).not.toContain('xlink:href="#dup"');
      expect(batch.match(/gml:id="dup"/g)).toHaveLength(1);
    }
  });

  it('rolls back a sheet that hits the batch budget so provenance and features stay aligned', async () => {
    const makeSheet = (members: number, tag: string) => zipSync({
      'sheet.gml': strToU8(
        '<core:CityModel xmlns:core="http://www.opengis.net/citygml/1.0" xmlns="http://www.opengis.net/citygml/building/1.0" xmlns:gml="http://www.opengis.net/gml">'
        + Array.from({ length: members }, (_, i) =>
          `<core:cityObjectMember><Building gml:id="${tag}-${i}"><gml:pos>325 348515 299</gml:pos></Building></core:cityObjectMember>`,
        ).join('')
        + '</core:CityModel>',
      ),
    });
    // Sheet 1 uses 255 batches (4080 members); sheet 2 starts batch 256 then hits the 256-batch limit on batch 257.
    const sheet1 = makeSheet(255 * 16, 's1');
    const sheet2 = makeSheet(2 * 16, 's2');
    let parsedBatches = 0;
    const result = await fetchViennaBuildings({
      bounds: [315, 348510, 350, 348550],
      fetch: async url => {
        const href = String(url);
        if (href.includes('data.wien.gv.at')) {
          return index([cell('100-098', 0, 348500, 500), cell('099-098', -500, 348500, 500)]);
        }
        return new Response(Uint8Array.from(href.includes('100098') ? sheet1 : sheet2));
      },
      parseCityGml(bytes) {
        parsedBatches++;
        const text = new TextDecoder().decode(bytes);
        const fromSheet2 = text.includes('gml:id="s2-');
        const model = cityModel();
        model.features[0].id = fromSheet2 ? 'from-failed-sheet' : 'from-loaded-sheet';
        return model;
      },
    });
    expect(parsedBatches).toBe(256);
    expect(result.transport.tilesLoaded).toBe(1);
    expect(result.snapshot?.layers[0].features.map(feature => feature.id)).toEqual(['from-loaded-sheet']);
    expect(result.snapshot?.sources[0].provenance.provider).toMatchObject({
      sheets: ['100-098'],
      sheetExtents: [[0, 348500, 500, 349000]],
    });
    expect(result.coverage.reasons).toEqual(expect.arrayContaining([
      expect.stringContaining('Vienna sheet 099-098 unavailable'),
      expect.stringContaining('batch budget reached'),
    ]));
  });

  it('splits adjacent members with distinct Polygon IDs that share a LinearRing gml:id', async () => {
    const memberA = '<gml:surfaceMember><gml:Polygon gml:id="poly-a"><gml:exterior><gml:LinearRing gml:id="shared-ring"/></gml:exterior></gml:Polygon></gml:surfaceMember>';
    const memberB = '<gml:surfaceMember><gml:Polygon gml:id="poly-b"><gml:exterior><gml:LinearRing gml:id="shared-ring"/></gml:exterior></gml:Polygon></gml:surfaceMember>';
    const xml = '<core:CityModel xmlns:core="http://www.opengis.net/citygml/1.0" xmlns="http://www.opengis.net/citygml/building/1.0" xmlns:gml="http://www.opengis.net/gml">'
      + '<core:cityObjectMember><Building gml:id="b-a"><boundedBy>' + memberA + '</boundedBy><gml:pos>325 348515 299</gml:pos></Building></core:cityObjectMember>'
      + '<core:cityObjectMember><Building gml:id="b-b"><boundedBy>' + memberB + '</boundedBy><gml:pos>325 348515 299</gml:pos></Building></core:cityObjectMember>'
      + '</core:CityModel>';
    const batches: string[] = [];
    const archive = zipSync({ 'sheet.gml': strToU8(xml) });
    await fetchViennaBuildings({
      bounds: [315, 348510, 350, 348550],
      fetch: async url => String(url).includes('data.wien.gv.at')
        ? index([cell('100-098', 0, 348500, 500)])
        : new Response(Uint8Array.from(archive)),
      parseCityGml(bytes) {
        batches.push(new TextDecoder().decode(bytes));
        return cityModel();
      },
    });
    expect(batches).toHaveLength(2);
    expect(batches[0]).toContain('gml:id="poly-a"');
    expect(batches[1]).toContain('gml:id="poly-b"');
    for (const batch of batches) {
      expect(batch.match(/gml:id="shared-ring"/g)).toHaveLength(1);
    }
  });

  it('rolls back an entire sheet when parseCityGml throws mid-sheet', async () => {
    const makeSheet = (members: number, tag: string) => zipSync({
      'sheet.gml': strToU8(
        '<core:CityModel xmlns:core="http://www.opengis.net/citygml/1.0" xmlns="http://www.opengis.net/citygml/building/1.0" xmlns:gml="http://www.opengis.net/gml">'
        + Array.from({ length: members }, (_, i) =>
          `<core:cityObjectMember><Building gml:id="${tag}-${i}"><gml:pos>325 348515 299</gml:pos></Building></core:cityObjectMember>`,
        ).join('')
        + '</core:CityModel>',
      ),
    });
    const sheet1 = makeSheet(1, 'ok');
    const sheet2 = makeSheet(17, 'bad');
    let sheet2Batch = 0;
    const result = await fetchViennaBuildings({
      bounds: [315, 348510, 350, 348550],
      fetch: async url => {
        const href = String(url);
        if (href.includes('data.wien.gv.at')) {
          return index([cell('100-098', 0, 348500, 500), cell('099-098', -500, 348500, 500)]);
        }
        return new Response(Uint8Array.from(href.includes('100098') ? sheet1 : sheet2));
      },
      parseCityGml(bytes) {
        const text = new TextDecoder().decode(bytes);
        if (text.includes('gml:id="bad-')) {
          if (++sheet2Batch === 2) throw new Error('Malformed CityGML batch');
          const model = cityModel();
          model.features[0].id = 'leaked-from-batch-1';
          return model;
        }
        const model = cityModel();
        model.features[0].id = 'from-good-sheet';
        return model;
      },
    });
    expect(sheet2Batch).toBe(2);
    expect(result.transport.tilesLoaded).toBe(1);
    expect(result.snapshot?.layers[0].features.map(feature => feature.id)).toEqual(['from-good-sheet']);
    expect(result.snapshot?.sources[0].provenance.provider).toMatchObject({
      sheets: ['100-098'],
      sheetExtents: [[0, 348500, 500, 349000]],
    });
    expect(result.coverage.reasons).toEqual(expect.arrayContaining([
      expect.stringContaining('Vienna sheet 099-098 unavailable'),
      expect.stringContaining('Malformed CityGML batch'),
    ]));
  });

  it('accepts the standard OGC EPSG:31256 URN and rejects unrelated CityGML CRS declarations', async () => {
    const archive = zipSync({ 'sheet.gml': strToU8('<test/>') });
    const fetcher: typeof fetch = async url => String(url).includes('data.wien.gv.at')
      ? index([cell('100-098', 0, 348500, 500)])
      : new Response(Uint8Array.from(archive));
    const accepted = await fetchViennaBuildings({
      bounds: [315, 348510, 350, 348550], fetch: fetcher,
      parseCityGml: () => {
        const model = cityModel();
        model.metadata.referenceSystem = 'urn:ogc:def:crs:EPSG::31256';
        return model;
      },
    });
    expect(accepted.transport.tilesLoaded).toBe(1);
    expect(accepted.snapshot?.layers[0].features.map(feature => feature.id)).toEqual(['325']);

    const rejected = await fetchViennaBuildings({
      bounds: [315, 348510, 350, 348550], fetch: fetcher,
      parseCityGml: () => {
        const model = cityModel();
        model.metadata.referenceSystem = 'urn:ogc:def:crs:EPSG::25833';
        return model;
      },
    });
    expect(rejected.snapshot).toBeNull();
    expect(rejected.transport.tilesLoaded).toBe(0);
    expect(rejected.coverage.reasons).toEqual(expect.arrayContaining([
      expect.stringContaining('Vienna CityGML must declare EPSG:31256'),
    ]));
  });

  it('passes relative URLs through unchanged and preserves Request properties on Vienna ZIP rewrites', async () => {
    const seen: Array<{ input: RequestInfo | URL; init: RequestInit | undefined }> = [];
    const wrapped = siteContext.createViennaSameOriginFetch('https://viewer.example', async (input, init) => {
      seen.push({ input, init });
      return new Response(null, { status: 204 });
    });

    const relativeInit: RequestInit = { headers: { 'X-Check': '1' } };
    await wrapped('/api/status', relativeInit);
    expect(seen[0].input).toBe('/api/status');
    expect(seen[0].init).toBe(relativeInit);

    const controller = new AbortController();
    const request = new Request('https://www.wien.gv.at/ma41datenviewer/downloads/geodaten/lod2_gml/105082_lod2_gml.zip', {
      method: 'POST',
      headers: { 'If-None-Match': '"sheet:2"', 'X-Client': 'viewer' },
      body: 'payload',
      signal: controller.signal,
    });
    await wrapped(request);
    expect(String(seen[1].input)).toBe('https://viewer.example/api/context/vienna?layer=buildings&sheet=105-082');
    expect(seen[1].init?.method).toBe('POST');
    expect(new Headers(seen[1].init?.headers).get('if-none-match')).toBe('"sheet:2"');
    expect(new Headers(seen[1].init?.headers).get('x-client')).toBe('viewer');
    expect(seen[1].init?.signal).toBe(request.signal);
    expect(seen[1].init?.body).toBe(request.body);
    expect(seen[1].init).toMatchObject({ cache: 'default', credentials: 'omit', redirect: 'error', duplex: 'half' });
    const rebuilt = new Request(seen[1].input, seen[1].init);
    expect(rebuilt.method).toBe('POST');
    expect(await rebuilt.text()).toBe('payload');

    const overrideController = new AbortController();
    const getRequest = new Request('https://www.wien.gv.at/ma41datenviewer/downloads/geodaten/dgm_tif/35_4_dgm_tif.zip', {
      headers: { 'If-None-Match': '"dgm:1"' },
      signal: controller.signal,
    });
    await wrapped(getRequest, {
      headers: { 'If-None-Match': '"dgm:2"' },
      signal: overrideController.signal,
      credentials: 'include',
      redirect: 'follow',
    });
    expect(String(seen[2].input)).toBe('https://viewer.example/api/context/vienna?layer=terrain&sheet=35%2F4');
    expect(seen[2].init?.method).toBe('GET');
    expect(new Headers(seen[2].init?.headers).get('if-none-match')).toBe('"dgm:2"');
    expect(seen[2].init?.signal).toBe(overrideController.signal);
    expect(seen[2].init).toMatchObject({ cache: 'default', credentials: 'omit', redirect: 'error' });

    const postToGet = new Request('https://www.wien.gv.at/ma41datenviewer/downloads/geodaten/lod2_gml/105082_lod2_gml.zip', {
      method: 'POST',
      body: 'dropped',
      signal: controller.signal,
    });
    await wrapped(postToGet, { method: 'get', signal: undefined });
    expect(seen[3].init?.signal).toBe(postToGet.signal);
    expect(seen[3].init?.body).toBeUndefined();
    const rebuiltGet = new Request(seen[3].input, seen[3].init);
    expect(rebuiltGet.method).toBe('GET');
    expect(rebuiltGet.body).toBeNull();
  });

  it('hands back baseline buildings when the asset host returns 403 and rewrites ZIP URLs for same-origin relay', async () => {
    const forwarded: string[] = [];
    const sameOriginFetch = siteContext.createViennaSameOriginFetch('https://viewer.example', async input => {
      const href = String(input);
      forwarded.push(href);
      return href.includes('data.wien.gv.at')
        ? index([cell('100-098', 0, 348500, 500)])
        : new Response(null, { status: 403 });
    });
    const result = await fetchViennaBuildings({
      bounds: [315, 348510, 350, 348550],
      fetch: sameOriginFetch,
      parseCityGml: () => { throw new Error('No decoded buildings should reach the parser'); },
    });
    expect(result.snapshot).toBeNull();
    expect(result.fallback).toBe('buildings');
    expect(result.transport.tilesLoaded).toBe(0);
    expect(result.coverage.reasons).toEqual(expect.arrayContaining([expect.stringContaining('403')]));
    expect(forwarded[0]).toContain('https://data.wien.gv.at/daten/geo?');
    expect(forwarded[1]).toBe('https://viewer.example/api/context/vienna?layer=buildings&sheet=100-098');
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

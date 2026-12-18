/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { crc32, deflateRawSync } from 'node:zlib';
import { createCrsEngine } from '@ifc-lite/geo';
import { describe, expect, it } from 'vitest';
import * as context from '../src/index.js';
import { parseContextCatalog } from '../src/catalog/validate.js';
import type { CityModelData } from '../src/city-model.js';

const { BERLIN_DGM1_DATASET, BERLIN_LOD2_DATASET, berlinLod2Snapshot, fetchBerlinDgm1, fetchBerlinLod2 } = context;

const bounds: [number, number, number, number] = [391844, 5819714, 391846, 5819716];
const compound = 'urn:adv:crs:ETRS89_UTM33*DE_DHHN2016_NH';
const feed = (root: string, names: string[]) => new Response(names.map(name => `<link href="https://gdi.berlin.de/data/${root}/atom/${name}.zip" rel="section"/>`).join('\n'));

function zip(name: string, text: string) {
  const bytes = Buffer.from(text);
  const compressed = deflateRawSync(bytes);
  const start = Buffer.alloc(30);
  const directory = Buffer.alloc(46);
  const end = Buffer.alloc(22);
  for (const [record, offset] of [[start, 0], [directory, 2]] as const) {
    record.writeUInt16LE(20, offset + 4);
    record.writeUInt16LE(8, offset + 8);
    record.writeUInt32LE(crc32(bytes), offset + 14);
    record.writeUInt32LE(compressed.length, offset + 18);
    record.writeUInt32LE(bytes.length, offset + 22);
    record.writeUInt16LE(name.length, offset + 26);
  }
  start.writeUInt32LE(0x04034b50);
  directory.writeUInt32LE(0x02014b50);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(directory.length + name.length, 12);
  end.writeUInt32LE(start.length + name.length + compressed.length, 16);
  return new Uint8Array(Buffer.concat([start, Buffer.from(name), compressed, directory, Buffer.from(name), end]));
}

function member(id: string, x: number, interior = '') {
  return `<core:cityObjectMember><bldg:Building gml:id="${id}">
    <gml:Polygon><gml:exterior><gml:LinearRing><gml:posList srsDimension="3">${x} 5819714 36 ${x + 1} 5819715 36 ${x} 5819714 36</gml:posList></gml:LinearRing></gml:exterior>
    ${interior}</gml:Polygon></bldg:Building></core:cityObjectMember>`;
}

function city(members: string, crs = compound) {
  return `<core:CityModel xmlns:core="http://www.opengis.net/citygml/1.0" xmlns:bldg="http://www.opengis.net/citygml/building/1.0" xmlns:gml="http://www.opengis.net/gml">
  <gml:boundedBy><gml:Envelope srsName="${crs}"/></gml:boundedBy>${members}</core:CityModel>`;
}

function wcs(rows: string, pixelX = 391844.5) {
  return new Response(`Grid bounds: GeneralBounds[(391844.0, 5819714.0), (391846.0, 5819716.0)]
Grid CRS: PROJCS["ETRS89 / UTM zone 33N", AUTHORITY["EPSG","25833"]]
Grid range: GridEnvelope2D[0..1, 0..1]
Grid to world: PARAM_MT["Affine",
  PARAMETER["num_row", 3],
  PARAMETER["num_col", 3],
  PARAMETER["elt_0_2", ${pixelX}],
  PARAMETER["elt_1_1", -1.0],
  PARAMETER["elt_1_2", 5819715.5]]
Contents:
Band 0:
${rows}
`);
}

describe('Berlin official city context', () => {
  it('exposes two routable descriptors with a common declared metre frame and mutable releases', () => {
    const catalog = parseContextCatalog({ schemaVersion: 1, revision: 'test', datasets: [BERLIN_DGM1_DATASET, BERLIN_LOD2_DATASET] });
    for (const dataset of catalog.datasets) {
      expect(dataset.frame).toMatchObject({ crs: 'EPSG:25833', verticalCrs: 'EPSG:7837' });
      expect(dataset.release).toBeNull();
    }
  });

  it('agrees with the Berlin SAPOS horizontal control at Preußenpark', async () => {
    // Berlin navigation control flyer, Preußenpark south rondel (geographic values rounded to 0.0001 arcmin).
    const crs = await createCrsEngine().resolveCrs({ epsg: 25833 });
    const projected = crs?.fromWgs84([13 + 18.7607 / 60, 52 + 29.5608 / 60]);
    if (!projected) throw new Error('Berlin control did not project');
    const [east, north] = projected;
    expect(Math.hypot(east - 385444.7, north - 5817176)).toBeLessThan(0.15);
  });

  it('crops whole objects, preserves courtyard rings and deduplicates a cross-tile source ID', async () => {
    const interior = '<gml:interior><gml:LinearRing><gml:posList srsDimension="3">391844 5819714 36 391845 5819715 36 391844 5819714 36</gml:posList></gml:LinearRing></gml:interior>';
    const building = member('courtyard', 391844, interior);
    const fetch: typeof globalThis.fetch = async (input, init) => {
      expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', cache: 'no-cache' });
      const path = String(input);
      if (path.endsWith('0.atom')) return feed('a_lod2', ['LoD2_391_5819', 'LoD2_392_5819']);
      if (path.endsWith('391_5819.zip')) return new Response(zip('LoD2_33_391_5819_1_BE.xml', city(building + member('outside', 391500))));
      return new Response(zip('LoD2_33_392_5819_1_BE.xml', city(building)));
    };
    const result = await fetchBerlinLod2({ bounds: [391844, 5819714, 391851, 5819716], fetch });
    expect(result.usage).toMatchObject({ tiles: 2, buildings: 1 });
    expect(result.coverage.status).toBe('complete');
    expect(result.pages).toHaveLength(1);
    const xml = new TextDecoder().decode(result.pages[0]);
    expect(xml).toContain(interior);
    expect(xml).not.toContain('outside');
    const decoded: CityModelData = { version: '1.0', metadata: { referenceSystem: compound }, complete: true, diagnostics: [], features: [] };
    const snapshot = await berlinLod2Snapshot(result, () => decoded);
    expect(snapshot.frame.verticalCrs).toBe('EPSG:7837');
    expect(snapshot.layers[0].coverage.status).toBe('complete');
  });

  it('keeps recovered roof ranges and source provenance in a display-only snapshot round trip', async () => {
    const result = await fetchBerlinLod2({ bounds, fetch: async input => String(input).endsWith('0.atom')
      ? feed('a_lod2', ['LoD2_391_5819'])
      : new Response(zip('LoD2_33_391_5819_1_BE.xml', city(member('roof', 391844)))) });
    const roof = {
      name: 'RoofSurface', first_index: 0, index_count: 3, geometry_index: 0, surface_index: 0,
      boundary_path: [11], lod: '2', semantic: { polygonId: 'roof-source' },
      display_tessellation: { plane_band_m: 0.004, grid_limit_m: 0.005 },
    };
    const decoded: CityModelData = {
      version: '1.0', metadata: { referenceSystem: compound, geometryUse: 'display-only' }, complete: false,
      diagnostics: [{ code: 'surface_refused', object_id: 'roof', message: 'Different source face was refused.' }],
      features: [{
        id: 'roof', object_type: 'Building', parents: [], children: [], attributes: {}, origin: [391844, 5819714, 36],
        mesh: { positions: [0, 0, 0, 1, 0, 0.1, 0, 1, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2], parts: [roof] },
      }],
    };
    const display = await berlinLod2Snapshot(result, () => decoded, { geometryUse: 'display-only' });
    const replayed = await context.decodeContextSnapshotGlb(await context.encodeContextSnapshotGlb(display));
    expect(replayed.sources[0]).toMatchObject({ rights: { analysis: 'deny', display: 'allow' }, provenance: { geometryUse: 'display-only' } });
    expect(replayed.layers[0]).toMatchObject({
      complete: false, coverage: { status: 'partial' }, provenance: { decoderDiagnostics: { surface_refused: 1 } },
      features: [{ id: 'roof', mesh: { parts: [{ name: 'roof', firstIndex: 0, indexCount: 3 }] },
        provenance: { displayRepairs: [[0, 3, 'roof-source', 11, 0.004, 0.005]] } }],
    });
    expect(result.source.rights?.analysis).toBe('allow');
    expect((await berlinLod2Snapshot(result, () => decoded)).layers[0]).toMatchObject({
      features: [], coverage: { status: 'partial', reasons: [expect.stringContaining('does not match snapshot mode')] },
    });
    const controller = new AbortController();
    const stop = new Error('obsolete display job');
    const aborted = berlinLod2Snapshot(result, () => {
      controller.abort(stop);
      return decoded;
    }, { geometryUse: 'display-only', signal: controller.signal });
    await expect(aborted).rejects.toBe(stop);
  });

  it('keeps successful tiles while reporting a changed frame or uncovered core area', async () => {
    const result = await fetchBerlinLod2({ bounds: [391990, 5819710, 392015, 5819730], fetch: async input => String(input).endsWith('0.atom')
      ? feed('a_lod2', ['LoD2_391_5819'])
      : new Response(zip('LoD2_33_391_5819_1_BE.xml', city(member('x', 391995), 'EPSG:5556'))) });
    expect(result.coverage.status).toBe('partial');
    expect(result.coverage.reasons.join(' ')).toMatch(/no tile 392_5819.*frame/);
    expect(result.pages).toHaveLength(0);
  });

  it('preserves WCS half-metre centres, north/south row order and missing samples', async () => {
    const result = await fetchBerlinDgm1({ bounds, fetch: async (input, init) => {
      expect(new URL(String(input)).searchParams.getAll('SUBSET')).toEqual(['E(391844,391846)', 'N(5819714,5819716)']);
      expect(init?.cache).toBe('no-store');
      return wcs('35.1 35.2\n0.0 35.4');
    } });
    expect(result.coverage.status).toBe('partial');
    expect(JSON.parse(new TextDecoder().decode(result.bytes!))).toMatchObject({
      positions: [[391844.5, 5819714.5, 0], [391845.5, 5819714.5, 35.4], [391844.5, 5819715.5, 35.1], [391845.5, 5819715.5, 35.2]],
      valid: [false, true, true, true],
    });
  });

  it('falls back to admitted ATOM XYZ tiles if the WCS pixel lattice changes', async () => {
    const result = await fetchBerlinDgm1({ bounds, fetch: async input => {
      const url = String(input);
      if (url.includes('GetCoverage')) return wcs('35 35\n35 35', 391844);
      if (url.endsWith('0.atom')) return feed('dgm1', ['DGM1_390_5818']);
      return new Response(zip('dgm1_33_390_5818_2_be_2025.xyz',
        '391844.500 5819714.500 37\r\n391845.500 5819714.500 38\r\n391844.500 5819715.500 39\r\n391845.500 5819715.500 40\r\n'));
    } });
    expect(result.coverage.status).toBe('complete');
    expect(result.source.provenance).toMatchObject({ route: 'atom', tiles: ['390_5818'] });
    expect(result.usage).toMatchObject({ requests: 3, validSamples: 4 });
  });

  it('loads only selected municipal layers, preserves bridge identity and exposes WFS gaps', async () => {
    const urls: URL[] = [];
    const collection = (features: unknown[], numberMatched: number) => Response.json({
      type: 'FeatureCollection', crs: { properties: { name: 'urn:ogc:def:crs:CRS::84' } },
      features, numberReturned: features.length, numberMatched,
    });
    const result = await context.readBerlinStreetscape({
      bounds: [13.4036, 52.5142, 13.4093, 52.5183], layers: ['bridge', 'tree'],
      fetch: async (input, init) => {
        const url = new URL(String(input));
        urls.push(url);
        expect(init).toMatchObject({ cache: 'no-store', credentials: 'omit', redirect: 'error' });
        if (url.pathname.endsWith('/baumbestand')) return new Response(null, { status: 503 });
        return collection([{
          id: 'b_bauwerke.44830', type: 'Feature', properties: { bauwerksart: 'BR', bauwerksname: 'Rathausbrücke' },
          geometry: { type: 'MultiLineString', coordinates: [[[13.404, 52.517], [13.405, 52.518]], [[13.405, 52.518], [13.406, 52.518]]] },
        }], 2);
      },
    });
    expect(urls.map(url => url.pathname)).toEqual(['/services/wfs/detailnetz', '/services/wfs/baumbestand']);
    expect(urls[0].searchParams.get('CQL_FILTER')).toContain("bauwerksart = 'BR'");
    expect(result.features.map(feature => [feature.sourceId, feature.id, feature.geometry.type])).toEqual([
      ['b_bauwerke.44830', 'bridge:b_bauwerke.44830:0', 'LineString'],
      ['b_bauwerke.44830', 'bridge:b_bauwerke.44830:1', 'LineString'],
    ]);
    expect(result.coverage).toMatchObject({ bridge: { status: 'partial' }, tree: { status: 'partial' } });
    expect(result.source).toMatchObject({ crs: 'OGC:CRS84', verticalCrs: null, geometryUse: 'display-only' });
  });

  it('accepts an explicit empty municipal water result without a coordinate declaration', async () => {
    const result = await context.readBerlinStreetscape({
      bounds: [13.3099, 52.4908, 13.3159, 52.4948], layers: ['water'],
      fetch: async () => Response.json({ type: 'FeatureCollection', crs: null, numberMatched: 0, numberReturned: 0, features: [] }),
    });
    expect(result.features).toHaveLength(0);
    expect(result.coverage.water).toEqual({ status: 'complete', reasons: [] });
  });

  it('aborts municipal transport and refuses a request outside its area budget', async () => {
    const controller = new AbortController();
    const reason = new Error('obsolete streetscape');
    let requests = 0;
    await expect(context.readBerlinStreetscape({
      bounds: [13.4036, 52.5142, 13.4093, 52.5183], signal: controller.signal,
      fetch: async () => {
        requests++;
        controller.abort(reason);
        return new Response(null, { status: 503 });
      },
    })).rejects.toBe(reason);
    expect(requests).toBe(1);
    await expect(context.readBerlinStreetscape({ bounds: [13.4036, 52.5142, 13.42, 52.5183] })).rejects.toThrow('500 m');
  });

  it('stops after caller abort without starting a fallback', async () => {
    const controller = new AbortController();
    const stop = new Error('superseded');
    let requests = 0;
    await expect(fetchBerlinDgm1({ bounds, signal: controller.signal, fetch: async () => {
      requests++;
      controller.abort(stop);
      return new Response('unavailable', { status: 503 });
    } })).rejects.toBe(stop);
    expect(requests).toBe(1);
    await expect(fetchBerlinLod2({ bounds: [0, 0, 4000, 4000] })).rejects.toThrow('EPSG:25833');
  });
});

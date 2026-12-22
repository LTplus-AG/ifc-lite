/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { crc32, deflateRawSync } from 'node:zlib';
import { createCrsEngine } from '@ifc-lite/geo';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as context from '../src/index.js';
import { parseContextCatalog } from '../src/catalog/validate.js';
import { BERLIN_DGM1_DATASET, BERLIN_LOD2_DATASET, berlinSource } from '../src/providers/berlin/catalog.js';
import type { CityModelData } from '../src/city-model.js';

const { berlinLod2Snapshot, fetchBerlinDgm1, fetchBerlinLod2 } = context;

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
  afterEach(() => vi.restoreAllMocks());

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

  it('drops terrain curves and keeps the other buildings when one tile is refused', async () => {
    const curve = (end: string) => `<bldg:lod2TerrainIntersection><gml:MultiCurve/>${end}`;
    const closed = curve('</bldg:lod2TerrainIntersection>');
    const fetch: typeof globalThis.fetch = async input => {
      const path = String(input);
      if (path.endsWith('0.atom')) return feed('a_lod2', ['LoD2_391_5819', 'LoD2_392_5819']);
      if (path.endsWith('391_5819.zip')) return new Response(zip('LoD2_33_391_5819_1_BE.xml', city(member('west', 391995, closed + closed))));
      return new Response(zip('LoD2_33_392_5819_1_BE.xml', city(member('east', 392005, curve('')))));
    };
    const result = await fetchBerlinLod2({ bounds: [391990, 5819710, 392015, 5819730], fetch });
    expect(result.usage).toMatchObject({ tiles: 1, buildings: 1 });
    const xml = new TextDecoder().decode(result.pages[0]);
    expect(xml).toContain('gml:id="west"');
    expect(xml).not.toContain('lod2TerrainIntersection');
    expect(result.coverage).toMatchObject({ status: 'partial', reasons: [expect.stringContaining('tile 392_5819 omitted')] });
  });

  it('names every tile that supplied buildings, also one that no longer fitted whole', async () => {
    const tile = (prefix: string, x: number, count: number) =>
      city(Array.from({ length: count }, (_, i) => member(`${prefix}${i}`, x)).join(''));
    const fetch: typeof globalThis.fetch = async input => {
      const path = String(input);
      if (path.endsWith('0.atom')) return feed('a_lod2', ['LoD2_391_5819', 'LoD2_392_5819', 'LoD2_393_5819']);
      if (path.endsWith('391_5819.zip')) return new Response(zip('LoD2_33_391_5819_1_BE.xml', tile('a', 391995, 1800)));
      if (path.endsWith('392_5819.zip')) return new Response(zip('LoD2_33_392_5819_1_BE.xml', tile('b', 392005, 1800)));
      return new Response(zip('LoD2_33_393_5819_1_BE.xml', tile('c', 392850, 1)));
    };
    const result = await fetchBerlinLod2({ bounds: [391990, 5819710, 392900, 5819730], fetch });
    expect(result.usage).toMatchObject({ tiles: 2, buildings: 3000 });
    expect(result.source.provenance).toMatchObject({ tiles: ['391_5819', '392_5819'] });
    expect(result.coverage.reasons).toEqual([
      expect.stringContaining('tile 392_5819 partly loaded'), expect.stringContaining('tile 393_5819 omitted'),
    ]);
  });

  it('bounds the work on the buildings of a tile by the time of the whole request', async () => {
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const request = fetchBerlinLod2({ bounds, fetch: async input => {
      if (String(input).endsWith('0.atom')) return feed('a_lod2', ['LoD2_391_5819']);
      now = 31_000;
      return new Response(zip('LoD2_33_391_5819_1_BE.xml', city(member('late', 391844))));
    } });
    await expect(request).rejects.toMatchObject({ name: 'TimeoutError' });
  });

  it('keeps successful tiles while reporting a changed frame or uncovered core area', async () => {
    const result = await fetchBerlinLod2({ bounds: [391990, 5819710, 392015, 5819730], fetch: async input => String(input).endsWith('0.atom')
      ? feed('a_lod2', ['LoD2_391_5819'])
      : new Response(zip('LoD2_33_391_5819_1_BE.xml', city(member('x', 391995), 'EPSG:5556'))) });
    expect(result.coverage.status).toBe('partial');
    expect(result.coverage.reasons.join(' ')).toMatch(/no tile 392_5819.*frame/);
    expect(result.pages).toHaveLength(0);
    const empty: CityModelData = { version: '1.0', metadata: { referenceSystem: compound }, complete: true, diagnostics: [], features: [] };
    const [layer] = (await berlinLod2Snapshot(result, () => empty)).layers;
    expect(layer.issues.map(issue => issue.message)).toEqual(result.coverage.reasons);
  });

  it('counts routine decoder notes over all pages and keeps every remark on a single building', async () => {
    const at = berlinSource(BERLIN_LOD2_DATASET, 'CityGML', {});
    const page = new Uint8Array();
    const result = { pages: [page, page], source: at, coverage: { status: 'complete' as const, requestedExtent: bounds, receivedExtent: bounds, reasons: [] },
      usage: { requests: 0, bytes: 0, tiles: 1, buildings: 2 } };
    const note = { code: 'surface_quantization_accepted', object_id: 'a', message: 'bent' };
    let read = 0;
    const [layer] = (await berlinLod2Snapshot(result, () => ({
      version: '1.0', metadata: { referenceSystem: compound }, complete: true, features: [],
      diagnostics: [...Array.from({ length: 700 }, () => note), { code: 'surface_refused', object_id: `building-${++read}`, message: 'open' }],
    }))).layers;
    expect(layer.issues.map(({ code, count }) => [code, count])).toEqual([
      ['surface_refused', undefined], ['surface_refused', undefined], ['surface_quantization_accepted', 1400],
    ]);
  });

  it('counts the remarks it leaves out together with those the decoder left out, and takes none from a refused page', async () => {
    const result = { pages: [1, 2, 3].map(page => Uint8Array.of(page)), source: berlinSource(BERLIN_LOD2_DATASET, 'CityGML', {}),
      coverage: { status: 'complete' as const, requestedExtent: bounds, receivedExtent: bounds, reasons: [] },
      usage: { requests: 0, bytes: 0, tiles: 1, buildings: 2 } };
    const entry = (code: string, object_id: string | null) => ({ code, object_id, message: 'open' });
    const [layer] = (await berlinLod2Snapshot(result, ([page]) => ({
      version: '1.0', metadata: { referenceSystem: page === 3 ? 'EPSG:4326' : compound }, complete: true, features: [],
      diagnostics: [
        ...Array.from({ length: 300 }, () => entry('surface_quantization_accepted', 'a')),
        ...Array.from({ length: 700 }, (_, i) => entry('surface_refused', `page-${page}-${i}`)),
        { ...entry('diagnostics_not_listed', null), count: 5 },
      ],
    }))).layers;
    expect(layer.issues.filter(issue => issue.code === 'surface_refused')).toHaveLength(1000);
    expect(layer.issues.slice(1000).map(({ code, count }) => [code, count])).toEqual([
      ['surface_quantization_accepted', 600], ['diagnostics_not_listed', 410], ['berlin-lod2-gap', undefined],
    ]);
    expect(JSON.stringify(layer.issues)).not.toContain('page-3-');
  });

  it('is incomplete when the decoder read no building in an incomplete page (#14048)', async () => {
    const result = { pages: [1, 2, 3].map(page => Uint8Array.of(page)), source: berlinSource(BERLIN_LOD2_DATASET, 'CityGML', {}),
      coverage: { status: 'complete' as const, requestedExtent: bounds, receivedExtent: bounds, reasons: [] },
      usage: { requests: 0, bytes: 0, tiles: 1, buildings: 1 } };
    const building = { id: 'kept', object_type: 'Building', parents: [], children: [], origin: [391844, 5819714, 36] as [number, number, number],
      attributes: {}, mesh: { positions: [], normals: [], indices: [], parts: [] } };
    const [layer] = (await berlinLod2Snapshot(result, ([page]) => ({
      // Page 3 has no buildings either, but nothing is missing there.
      version: '1.0', metadata: { referenceSystem: compound }, complete: page !== 2, features: page === 1 ? [building] : [],
      diagnostics: page === 2 ? [{ code: 'unsupported_city_object', object_id: 'lost', message: 'open' }] : [],
    }))).layers;
    expect(layer.features.map(feature => feature.id)).toEqual(['kept']);
    expect(layer.complete).toBe(false);
    expect(layer.coverage).toMatchObject({ status: 'partial', reasons: ['Berlin LoD2 decoder read no building in page 2.'] });
    expect(layer.issues.map(issue => issue.code)).toEqual(['unsupported_city_object', 'berlin-lod2-gap']);
  });

  describe('metadata budget (#14048)', () => {
    /** Each page has `count` buildings, each with a description of the page's length. */
    const load = (count: number, lengths: number[]) => berlinLod2Snapshot({
      pages: lengths.map((_, page) => Uint8Array.of(page)), source: berlinSource(BERLIN_LOD2_DATASET, 'CityGML', {}),
      coverage: { status: 'complete', requestedExtent: bounds, receivedExtent: bounds, reasons: [] },
      usage: { requests: 0, bytes: 0, tiles: 1, buildings: count * lengths.length },
    }, ([page]) => ({
      version: '1.0', metadata: { referenceSystem: compound }, complete: true, diagnostics: [],
      features: Array.from({ length: count }, (_, i) => ({
        id: `page-${page}-${i}`, object_type: 'Building', parents: [], children: [], origin: [391844, 5819714, 36] as [number, number, number],
        attributes: { description: 'x'.repeat(lengths[page]) }, mesh: { positions: [], normals: [], indices: [], parts: [] },
      })),
    }));

    it('grows with the buildings, so all pages load', async () => {
      const [layer] = (await load(300, [3500, 3500])).layers;
      expect(layer.features).toHaveLength(600);
      expect(layer.complete).toBe(true);
    });

    it('does not grow for a page that is refused', async () => {
      const [layer] = (await load(100, [22_500, 22_500, 21_000])).layers;
      expect(layer.features.map(feature => feature.id)).toEqual(Array.from({ length: 100 }, (_, i) => `page-2-${i}`));
      expect(layer.coverage.reasons).toEqual([1, 2].map(page => expect.stringContaining(`page ${page} omitted: Berlin building metadata`)));
    });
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

  it('keeps the layers that arrived when another one hangs until the time is up', async () => {
    const deadline = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
    const { features, coverage } = await context.readBerlinStreetscape({
      bounds: [13.4036, 52.5142, 13.4093, 52.5183], layers: ['tree', 'bridge'],
      fetch: async (input, init) => {
        if (String(input).includes('/baumbestand')) {
          setTimeout(() => deadline.abort(new DOMException('Time is up', 'TimeoutError')), 20);
          return new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('stopped'))));
        }
        return Response.json({ type: 'FeatureCollection', crs: { properties: { name: 'urn:ogc:def:crs:CRS::84' } }, numberReturned: 1, numberMatched: 1,
          features: [{ id: 'b_bauwerke.1', type: 'Feature', properties: { bauwerksart: 'BR' }, geometry: { type: 'LineString', coordinates: [[13.404, 52.517], [13.405, 52.518]] } }] });
      },
    });
    expect(features.map(feature => feature.kind)).toEqual(['bridge']);
    expect(coverage).toMatchObject({ bridge: { status: 'complete' }, tree: { status: 'partial', reasons: [expect.stringContaining('unavailable')] } });
  });

  it('keeps the trees when the roads alone exceed the point budget', async () => {
    const reply = (features: unknown[]) => Response.json({ type: 'FeatureCollection', crs: { properties: { name: 'urn:ogc:def:crs:CRS::84' } },
      numberReturned: features.length, numberMatched: features.length, features });
    const road = (id: number, points: number) => ({ id: `road.${id}`, type: 'Feature', properties: {},
      geometry: { type: 'LineString', coordinates: Array.from({ length: points }, () => [13.404, 52.517]) } });
    const { features, coverage, usage } = await context.readBerlinStreetscape({
      bounds: [13.4036, 52.5142, 13.4093, 52.5183], layers: ['road', 'tree'],
      fetch: async input => String(input).includes('/baumbestand')
        ? reply([{ id: 'tree.1', type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [13.404, 52.517] } }])
        : reply([road(1, 40_000), road(2, 40_001)]),
    });
    expect(features.map(feature => feature.kind)).toEqual(['tree']);
    expect(coverage).toMatchObject({ road: { status: 'partial' }, tree: { status: 'complete' } });
    expect(usage.points).toBe(1);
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
    expect(requests, 'the four layers are asked side by side').toBe(4);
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

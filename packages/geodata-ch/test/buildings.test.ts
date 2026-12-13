/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';

import { DATASETS } from '../src/attribution.js';
import { buildingTiles } from '../src/buildings.js';
import { MAP_LAYERS } from '../src/layers.js';
import { createSwissGeodata } from '../src/provider.js';
import { fixture, json, mockFetch, testClient } from './helpers/mock-fetch.js';

const BOX = { minX: 2_600_300, minY: 1_199_400, maxX: 2_600_600, maxY: 1_199_700 };

function server() {
  return mockFetch(
    (url) =>
      url.pathname.endsWith('/collections/ch.swisstopo.swissbuildings3d_3_0/items')
        ? json(fixture('stac-swissbuildings3d-items-bern.json'))
        : undefined,
    (url) =>
      url.host === 'data.geo.admin.ch' && url.pathname.endsWith('.zip')
        ? new Response(new Uint8Array(1), { status: 206, headers: { 'content-range': 'bytes 0-0/14523412' } })
        : undefined,
  );
}

describe('buildingTiles (recorded STAC response over Bern)', () => {
  it('returns the newest tiled CityGML asset per sheet, never the nationwide file', async () => {
    const m = server();
    const res = await buildingTiles(testClient(m.fetch), BOX);
    expect(res.assets).toHaveLength(1);
    const a = res.assets[0];
    expect(a).toMatchObject({
      tileId: '1166-42',
      format: 'citygml',
      size: 14_523_412,
      extentApproximate: true,
      crs: 'EPSG:2056',
      verticalCrs: 'EPSG:5728',
      acquired: '2021-01-01T00:00:00Z',
    });
    expect(a.url).toMatch(/swissbuildings3d_3_0_2021_1166-42_2056_5728\.citygml\.zip$/);
    expect(a.extent.minX).toBeLessThan(BOX.minX);
    expect(a.extent.maxY).toBeGreaterThan(BOX.maxY);
    expect(res.attribution[0].datasetId).toBe('swissbuildings3d');
    // STAC bbox is WGS84 degrees, padded around the LV95 box.
    const bbox = m.calls[0].searchParams.get('bbox')?.split(',').map(Number) ?? [];
    expect(bbox[0]).toBeGreaterThan(7.4);
    expect(bbox[0]).toBeLessThan(7.5);
  });

  it('picks the newest year that has the format (dwg: 2021 over 2018), and skips sizing on request', async () => {
    const m = server();
    const res = await buildingTiles(testClient(m.fetch), BOX, { formats: ['dwg'], resolveSize: false });
    expect(res.assets.map((a) => a.url)).toEqual([
      'https://data.geo.admin.ch/ch.swisstopo.swissbuildings3d_3_0/swissbuildings3d_3_0_2021_1166-42/swissbuildings3d_3_0_2021_1166-42_2056_5728.dwg.zip',
    ]);
    expect(res.assets[0].size).toBeNull();
    expect(m.calls).toHaveLength(1);
  });
});

describe('attribution and layer descriptors', () => {
  it('gives every dataset display text, terms URL and a dated (or explicitly unread) check', () => {
    for (const d of Object.values(DATASETS)) {
      expect(d.text.length).toBeGreaterThan(0);
      expect(d.termsUrl).toMatch(/^https?:\/\//);
      if (d.termsVerifiedOn === null) expect(d.restrictions.join(' ')).toMatch(/could not|404|not checked/i);
      else expect(d.termsVerifiedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it('describes tile services with placeholders and attribution, without fetching', () => {
    for (const l of MAP_LAYERS) {
      expect(l.attribution.text.length).toBeGreaterThan(0);
      for (const s of l.services) {
        if (s.type === 'WMTS') expect(s.urlTemplate).toContain(`/1.0.0/${l.id}/default/current/2056/{TileMatrix}/{TileCol}/{TileRow}`);
        else {
          expect(s.layers).toBe(l.id);
          expect(s.crs).toContain('EPSG:2056');
        }
      }
    }
    expect(MAP_LAYERS.filter((l) => l.kind === 'hazard').map((l) => l.id)).toEqual([
      'ch.bafu.gefaehrdungskarte-oberflaechenabfluss',
      'ch.meteoschweiz.hagelgefaehrdung-korngroesse_10_jahre',
      'ch.meteoschweiz.hagelgefaehrdung-korngroesse_20_jahre',
      'ch.meteoschweiz.hagelgefaehrdung-korngroesse_50_jahre',
      'ch.meteoschweiz.hagelgefaehrdung-korngroesse_100_jahre',
      'ch.bafu.hydrologie-hochwasserstatistik',
    ]);
    expect(new Set(MAP_LAYERS.map((l) => l.id)).size).toBe(MAP_LAYERS.length);
  });

  it('gives each hail and flood-statistics layer a PNG WMTS on 2056_26, a PNG WMS and its own attribution', () => {
    // Through the public client, field by field (Astra review of #13359 at f4987fb164).
    const m = mockFetch();
    const layers = createSwissGeodata({ fetch: m.fetch }).mapLayers();
    expect(m.calls).toHaveLength(0);
    const expected = [
      ...[10, 20, 50, 100].map((y) => [`ch.meteoschweiz.hagelgefaehrdung-korngroesse_${y}_jahre`, `Hail hazard: hailstone size, ${y}-year return period`, 'hailHazard', '© MeteoSwiss']),
      ['ch.bafu.hydrologie-hochwasserstatistik', 'Flood statistics (gauging stations)', 'floodStatistics', '© FOEN'],
    ];
    for (const [id, title, dataset, credit] of expected) {
      const l = layers.find((m) => m.id === id);
      expect(l?.kind).toBe('hazard');
      expect(l?.title).toBe(title);
      expect(l?.attribution.datasetId).toBe(dataset);
      expect(l?.attribution.text).toBe(credit);
      // Both publishers release these under opendata.swiss OPEN, not swisstopo's terms.
      expect(l?.attribution.licence).toBe('Opendata OPEN: open use');
      const [tiles, map] = l?.services ?? [];
      expect(l?.services).toHaveLength(2);
      expect(tiles).toEqual({
        type: 'WMTS',
        urlTemplate: `https://wmts.geo.admin.ch/1.0.0/${id}/default/current/2056/{TileMatrix}/{TileCol}/{TileRow}.png`,
        tileMatrixSet: '2056_26',
        crs: 'EPSG:2056',
        format: 'image/png',
        capabilitiesUrl: 'https://wmts.geo.admin.ch/EPSG/2056/1.0.0/WMTSCapabilities.xml',
      });
      expect(map).toEqual({
        type: 'WMS',
        url: 'https://wms.geo.admin.ch/',
        version: '1.3.0',
        layers: id,
        crs: expect.any(Array),
        format: 'image/png',
        capabilitiesUrl: 'https://wms.geo.admin.ch/?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetCapabilities',
      });
      // The exact set, in any order.
      expect(map?.type === 'WMS' ? [...map.crs].sort() : null).toEqual(['EPSG:2056', 'EPSG:21781', 'EPSG:3857', 'EPSG:4326']);
    }
  });
});

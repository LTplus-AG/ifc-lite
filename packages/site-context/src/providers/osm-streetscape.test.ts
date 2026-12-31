/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import { PbfWriter } from 'pbf';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as siteContext from '../index.js';
import { readOsmStreetscape } from '../index.js';
import type { ContextBounds } from '../catalog/types.js';
import type { StreetscapeKind } from './osm-streetscape.js';
import { clipStreetscapeGeometry } from './osm-streetscape-geometry.js';

const bounds = [0.0005, 0.001, 0.004, 0.004] as const;
const release = '20261214_190122_pt';
const template = `https://tiles.openfreemap.org/planet/${release}/{z}/{x}/{y}.pbf`;
const vectorMime = 'application/x-protobuf';

function zig(value: number): number { return value < 0 ? -2 * value - 1 : 2 * value; }

type Layer = { name: string; cls: string; subclass?: string; brunnel: string; type: number; geometry: number[]; level?: number };

function tileFixture(more: Layer[] = []) {
  const pbf = new PbfWriter();
  const layers: Layer[] = [
    { name: 'transportation', cls: 'minor', brunnel: '', type: 2, geometry: [9, zig(5), zig(3600), 10, zig(1000), 0] },
    { name: 'transportation', cls: 'minor', brunnel: 'bridge', type: 2, geometry: [9, zig(100), zig(3570), 10, zig(550), 0] },
    { name: 'water', cls: 'river', brunnel: '', type: 3, geometry: [9, zig(100), zig(3500), 26, zig(300), 0, 0, zig(200), zig(-300), 0, 15] },
    ...more,
    { name: 'landcover', cls: 'wood', brunnel: '', type: 3, geometry: [9, zig(400), zig(3500), 26, zig(300), 0, 0, zig(200), zig(-300), 0, 15] },
  ];
  for (const name of new Set(layers.map(layer => layer.name))) {
    pbf.writeMessage(3, (_name, layer) => {
      layer.writeStringField(1, name);
      layer.writeStringField(3, 'class');
      layer.writeStringField(3, 'brunnel');
      layer.writeStringField(3, 'layer');
      layer.writeStringField(3, 'subclass');
      const items = layers.filter(item => item.name === name);
      for (const [i, item] of items.entries()) {
        layer.writeMessage(2, (_item, feature) => {
          feature.writeVarintField(1, i + 1);
          feature.writePackedVarint(2, [0, i * 4, 1, i * 4 + 1, 2, i * 4 + 2, 3, i * 4 + 3]);
          feature.writeVarintField(3, item.type);
          feature.writePackedVarint(4, item.geometry);
        }, item);
      }
      for (const item of items) {
        for (const value of [item.cls, item.brunnel]) layer.writeMessage(4, (str, message) => message.writeStringField(1, str), value);
        layer.writeMessage(4, (level, message) => message.writeSVarintField(6, level), item.level ?? 0);
        layer.writeMessage(4, (str, message) => message.writeStringField(1, str), item.subclass ?? '');
      }
      layer.writeVarintField(5, 4096);
      layer.writeVarintField(15, 2);
    }, name);
  }
  return Uint8Array.from(pbf.finish());
}

function mockSource(bytes: BodyInit = tileFixture()) {
  return vi.fn(async (url: string) => url.endsWith('/planet')
    ? Response.json({ tiles: [template], maxzoom: 14 })
    : new Response(bytes instanceof Uint8Array ? bytes.slice() : bytes, { headers: { 'content-type': vectorMime } }));
}

describe('OpenFreeMap streetscape', () => {
  beforeEach(() => expect(typeof readOsmStreetscape).toBe('function'));
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('tells roads above and below others by their level where no bridge or tunnel is tagged', async () => {
    const road = (row: number, brunnel: string, level: number): Layer =>
      ({ name: 'transportation', cls: 'primary', brunnel, level, type: 2, geometry: [9, zig(5), zig(row), 10, zig(1000), 0] });
    const fetch = mockSource(tileFixture([road(3590, '', 1), road(3580, '', -1), road(3570, 'tunnel', 1), road(3560, 'ford', 0)]));
    const { features } = await readOsmStreetscape({ bounds: [...bounds], layers: ['road'], fetch });
    expect(features.filter(feature => feature.kind === 'road').map(feature => feature.grade))
      .toEqual(['unknown', 'elevated', 'subsurface', 'subsurface', 'unknown']);
  });

  it('clips railway and urban rail lines independently of roads and keeps their grade without assigning a ground mesh', async () => {
    const line = (cls: string, subclass: string, brunnel: string): Layer =>
      ({ name: 'transportation', cls, subclass, brunnel, type: 2, geometry: [9, zig(5), zig(3600), 10, zig(1000), 0] });
    const fetch = mockSource(tileFixture([
      line('rail', 'rail', 'bridge'), line('transit', 'tram', ''), line('transit', 'subway', 'tunnel'),
      line('transit', 'platform', ''), line('transit', 'bus', ''), { ...line('rail', 'rail', ''), type: 1, geometry: [9, zig(400), zig(3600)] },
    ]));
    const { features, coverage } = await readOsmStreetscape({ bounds: [...bounds], layers: ['rail'], fetch });
    expect(coverage).toEqual([{ kind: 'rail', status: 'received', featureCount: 3 }]);
    expect(features.map(f => f.grade)).toEqual(['elevated', 'unknown', 'subsurface']);
    for (const feature of features) {
      expect(feature).toMatchObject({ kind: 'rail', meshRole: null, elevation: null, castsShadow: false });
      if (feature.geometry.type !== 'LineString') throw new Error('Expected a rail line');
      expect(feature.geometry.coordinates.map(([x]) => x)).toEqual([bounds[0], bounds[2]]);
    }
  });

  it('gives a whole tile as shapes to draw, from the current release', async () => {
    expect(siteContext.readStreetMapTile, 'no reader for one street map tile').toBeTypeOf('function');
    const fetch = mockSource(tileFixture([{ name: 'transportation', cls: 'rail', brunnel: 'tunnel', type: 2, geometry: [9, 0, 0, 10, zig(4096), zig(2048)] }]));
    const shapes = await siteContext.readStreetMapTile(8192, 8191, { fetch });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['https://tiles.openfreemap.org/planet', template.replace('{z}/{x}/{y}', '14/8192/8191')]);
    expect(shapes.map(shape => [shape.layer, shape.class, shape.area, shape.tunnel])).toEqual([
      ['transportation', 'minor', false, false], ['transportation', 'minor', false, false], ['transportation', 'rail', false, true],
      ['water', 'river', true, false], ['landcover', 'wood', true, false],
    ]);
    // Fractions of the tile, so that the host needs no knowledge of its extent.
    expect(shapes[2].parts).toEqual([[[0, 0], [1, 0.5]]]);
    await expect(siteContext.readStreetMapTile(16384, 0, { fetch })).rejects.toThrow('No such street map tile');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('skips a malformed street map feature missing geometry while keeping valid shapes', async () => {
    const pbf = new PbfWriter();
    pbf.writeMessage(3, (_n, layer) => {
      layer.writeStringField(1, 'transportation');
      layer.writeStringField(3, 'class');
      // Feature 0: type 2 (LineString) missing field 4 (geometry) -> loadGeometry() throws.
      layer.writeMessage(2, (_f, feature) => {
        feature.writeVarintField(1, 1);
        feature.writePackedVarint(2, [0, 0]);
        feature.writeVarintField(3, 2);
      }, null);
      // Feature 1: valid LineString.
      layer.writeMessage(2, (_f, feature) => {
        feature.writeVarintField(1, 2);
        feature.writePackedVarint(2, [0, 0]);
        feature.writeVarintField(3, 2);
        feature.writePackedVarint(4, [9, 0, 0, 10, zig(2048), 0]);
      }, null);
      layer.writeMessage(4, (_v, value) => value.writeStringField(1, 'primary'), null);
      layer.writeVarintField(5, 4096);
      layer.writeVarintField(15, 2);
    }, null);
    const shapes = await siteContext.readStreetMapTile(8192, 8191, { fetch: mockSource(Uint8Array.from(pbf.finish())) });
    expect(shapes).toEqual([{ layer: 'transportation', class: 'primary', area: false, tunnel: false, parts: [[[0, 0], [0.5, 0]]] }]);
  });

  it('decodes line and polygon classes with explicit unknown heights and grade', async () => {
    const fetch = mockSource();
    const { crs, verticalCrs, source, features, coverage } = await readOsmStreetscape({ bounds: [...bounds], fetch });
    expect([crs, verticalCrs, source.release, source.licence]).toEqual(['EPSG:4326', null, release, 'ODbL-1.0']);
    expect(source.tiles).toEqual([template.replace('{z}/{x}/{y}', '14/8192/8191')]);
    expect(features).toHaveLength(4);
    expect(features.every(f => f.elevation === null && !f.castsShadow)).toBe(true);
    const role = (kind: StreetscapeKind) => features.find(feature => feature.kind === kind);
    expect(role('bridge')).toMatchObject({ grade: 'elevated', meshRole: 'bridge', geometry: { type: 'LineString' } });
    expect(role('water')).toMatchObject({ grade: 'unknown', meshRole: 'water', geometry: { type: 'Polygon' } });
    expect(role('vegetation')).toMatchObject({ meshRole: 'canopy', geometry: { type: 'Polygon' } });
    const road = role('road');
    expect(road).toMatchObject({ grade: 'unknown', meshRole: 'road', geometry: { type: 'LineString' } });
    if (road?.geometry.type !== 'LineString') throw new Error('Expected clipped road line');
    expect(road.geometry.coordinates.map(position => position[0])).toEqual([bounds[0], bounds[2]]);
    expect(coverage).toContainEqual({ kind: 'tree', status: 'unknown', featureCount: 0 });
  });

  it('reuses pinned raw tiles while clipping independently by AOI and requested municipal gaps', async () => {
    const fetch = mockSource();
    vi.stubGlobal('fetch', fetch);
    const cold = await readOsmStreetscape({ bounds: [...bounds], layers: ['road'] });
    const warm = await readOsmStreetscape({ bounds: [0.0006, 0.001, 0.0035, 0.004], layers: ['bridge'] });
    expect(cold.features.map(f => f.kind)).toEqual(['road']);
    expect(warm.features.map(f => f.kind)).toEqual(['bridge']);
    expect(warm.transport).toEqual({ requests: 0, decodedBytes: 0, cacheHits: 1 });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('admits only the fixed provider and rejects malformed tile envelopes and oversized responses', async () => {
    const hostile = vi.fn(async () => Response.json({
      tiles: ['https://example.com/planet/20261214_190122_pt/{z}/{x}/{y}.pbf'], maxzoom: 14,
    }));
    expect((await readOsmStreetscape({ bounds: [...bounds], fetch: hostile })).gaps[0].code).toBe('source-unavailable');
    expect(hostile).toHaveBeenCalledTimes(1);
    for (const bytes of [Uint8Array.of(26, 255, 255, 255, 255, 7), new Uint8Array(2 * 1024 * 1024 + 1)]) {
      const result = await readOsmStreetscape({ bounds: [...bounds], fetch: mockSource(bytes) });
      expect(result.features).toEqual([]);
      expect(result.gaps[0]).toMatchObject({ code: 'source-unavailable', tile: expect.stringContaining('tiles.openfreemap.org') });
    }
  });

  /** A line that crosses the area once and then goes to and fro near the tile's corner. */
  const zigzag = (points: number) => [9, zig(5), zig(3500), points << 3 | 2, zig(1000), 0,
    ...Array.from({ length: points - 1 }, (_, i) => [i % 2 ? zig(-1) : zig(1), 0]).flat()];

  it('ignores the size of features in layers it does not read, and leaves out only an oversized one of its own', async () => {
    const building = { name: 'building', cls: '', brunnel: '', type: 2, geometry: zigzag(60_000) };
    const plain = await readOsmStreetscape({ bounds: [...bounds], fetch: mockSource(tileFixture([building])) });
    expect(plain.features).toHaveLength(4);
    expect(plain.gaps.map(gap => gap.code)).toEqual(['no-samples']);

    const water = { ...building, name: 'water', cls: 'river' };
    const cut = await readOsmStreetscape({ bounds: [...bounds], fetch: mockSource(tileFixture([water])) });
    expect(cut.features).toHaveLength(4);
    expect(cut.gaps[0]).toMatchObject({ code: 'partial-source', message: expect.stringContaining('limits') });
  });

  it('leaves out a feature whose ring is closed more than once, and keeps the others', async () => {
    const pond = { name: 'water', cls: 'river', brunnel: '', type: 3, geometry: [9, zig(100), zig(3500), 26, zig(300), 0, 0, zig(200), zig(-300), 0, 60_000_000 * 8 + 7] };
    const { features, gaps } = await readOsmStreetscape({ bounds: [...bounds], fetch: mockSource(tileFixture([pond])) });
    expect(features).toHaveLength(4);
    expect(gaps[0]).toMatchObject({ code: 'partial-source', message: expect.stringContaining('limits') });
  });

  it('cuts an area and its holes at the edge of the box, and drops one that surrounds it', async () => {
    /** Squares in tile units: the outline, then its holes. The box reaches from 93 to 746 and from 3350 to 3910. */
    const squares = (...rings: [x: number, y: number, size: number][]) => {
      let cursor = [0, 0];
      return rings.flatMap(([x, y, size], i) => {
        const start = [9, zig(x - cursor[0]), zig(y - cursor[1]), 26];
        cursor = i ? [x + size, y] : [x, y + size];
        return [...start, ...(i ? [0, zig(size), zig(size), 0, 0, zig(-size)] : [zig(size), 0, 0, zig(size), zig(-size), 0]), 15];
      });
    };
    const area = (cls: string, geometry: number[]) => ({ name: 'landcover', cls, brunnel: '', type: 3, geometry });
    const { features } = await readOsmStreetscape({ bounds: [...bounds], layers: ['vegetation'], fetch: mockSource(tileFixture([
      area('grass', squares([0, 2900, 1100], [300, 3400, 100], [50, 3600, 100])),
      area('scrub', squares([0, 2900, 1100], [50, 3300, 700])),
    ])) });
    expect(features.map(feature => feature.classification)).toEqual(['grass', 'wood']);
    const { geometry, outline } = features[0];
    if (geometry.type !== 'Polygon') throw new Error('Expected one area');
    const extents = geometry.coordinates.map(ring => [0, 1].flatMap(axis => [Math.min(...ring.map(point => point[axis])), Math.max(...ring.map(point => point[axis]))]));
    expect(extents[0]).toEqual([bounds[0], bounds[2], bounds[1], bounds[3]]);
    expect(extents).toHaveLength(3);
    expect(extents[1][0]).toBeCloseTo(300 / 4096 * 360 / 2 ** 14, 8);
    expect(extents[2][0]).toBe(bounds[0]);
    expect(extents[2][1]).toBeCloseTo(150 / 4096 * 360 / 2 ** 14, 8);
    // The border of the area lies outside, and the hole on the edge is open where the box cuts it.
    expect(outline?.map(line => line.length)).toEqual([5, 4]);
    expect([outline?.[1][0][0], outline?.[1].at(-1)?.[0]]).toEqual([bounds[0], bounds[0]]);
  });

  it('keeps a border that lies on the edge of the tile when the area is cut elsewhere', () => {
    const tile: ContextBounds = [0, 0, 4, 4];
    const east = [[4, 1], [4, 3], [-1, 3], [-1, 1], [4, 1]];
    const south = east.map(([x, y]) => [y, 4 - x]);
    const outlines = [east, south].map(ring => clipStreetscapeGeometry({ type: 'Polygon', coordinates: [ring] }, tile, tile)?.outline);
    expect(outlines[0]).toEqual([[[4, 1], [4, 3], [0, 3]], [[0, 1], [4, 1]]]);
    expect(outlines[1]).toEqual([[[1, 0], [3, 0], [3, 4]], [[1, 4], [1, 0]]]);
  });

  it('stops decoding when its time is up and keeps what it has', async () => {
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now += 6_000);
    const result = await readOsmStreetscape({ bounds: [...bounds], fetch: mockSource() });
    expect(result.features.length).toBeGreaterThan(0);
    expect(result.features.length).toBeLessThan(4);
    expect(result.gaps[0]).toMatchObject({ code: 'partial-source', message: expect.stringContaining('time') });
  });

  it('rejects large AOIs before network and honours cancellation during the tile read', async () => {
    const fetch = mockSource();
    expect((await readOsmStreetscape({ bounds: [0, 0, 1, 1], fetch })).gaps[0].code).toBe('invalid-request');
    expect(fetch).not.toHaveBeenCalled();
    const controller = new AbortController();
    const pending = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/planet')) return fetch(url);
      controller.abort();
      init?.signal?.throwIfAborted();
      throw new Error('Expected the request to have been cancelled');
    });
    const result = await readOsmStreetscape({ bounds: [...bounds], fetch: pending, signal: controller.signal });
    expect(result.features).toEqual([]);
    expect(result.gaps[0].code).toBe('cancelled');
    expect(pending).toHaveBeenCalledTimes(2);
  });
});

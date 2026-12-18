/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import { PbfWriter } from 'pbf';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readOsmStreetscape, type StreetscapeFeature } from '../index.js';

const bounds = [0.0005, 0.001, 0.004, 0.004] as const;
const release = '20261214_190122_pt';
const template = `https://tiles.openfreemap.org/planet/${release}/{z}/{x}/{y}.pbf`;
const vectorMime = 'application/x-protobuf';

function zig(value: number): number { return value < 0 ? -2 * value - 1 : 2 * value; }

function tileFixture() {
  const pbf = new PbfWriter();
  const layers = [
    { name: 'transportation', cls: 'minor', brunnel: '', type: 2, geometry: [9, zig(5), zig(3600), 10, zig(1000), 0] },
    { name: 'transportation', cls: 'minor', brunnel: 'bridge', type: 2, geometry: [9, zig(100), zig(3570), 10, zig(550), 0] },
    { name: 'water', cls: 'river', brunnel: '', type: 3, geometry: [9, zig(100), zig(3500), 26, zig(300), 0, 0, zig(200), zig(-300), 0, 15] },
    { name: 'landcover', cls: 'wood', brunnel: '', type: 3, geometry: [9, zig(400), zig(3500), 26, zig(300), 0, 0, zig(200), zig(-300), 0, 15] },
  ];
  for (const name of new Set(layers.map(layer => layer.name))) {
    pbf.writeMessage(3, (_name, layer) => {
      layer.writeStringField(1, name);
      layer.writeStringField(3, 'class');
      layer.writeStringField(3, 'brunnel');
      const items = layers.filter(item => item.name === name);
      for (const [i, item] of items.entries()) {
        layer.writeMessage(2, (_item, feature) => {
          feature.writeVarintField(1, i + 1);
          feature.writePackedVarint(2, [0, i * 2, 1, i * 2 + 1]);
          feature.writeVarintField(3, item.type);
          feature.writePackedVarint(4, item.geometry);
        }, item);
      }
      for (const item of items) for (const value of [item.cls, item.brunnel]) {
        layer.writeMessage(4, (str, message) => message.writeStringField(1, str), value);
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
  afterEach(() => vi.unstubAllGlobals());

  it('decodes line and polygon classes with explicit unknown heights and grade', async () => {
    const fetch = mockSource();
    const { crs, verticalCrs, source, features, coverage } = await readOsmStreetscape({ bounds: [...bounds], fetch });
    expect([crs, verticalCrs, source.release, source.licence]).toEqual(['EPSG:4326', null, release, 'ODbL-1.0']);
    expect(source.tiles).toEqual([template.replace('{z}/{x}/{y}', '14/8192/8191')]);
    expect(features).toHaveLength(4);
    expect(features.every(f => f.elevation === null && !f.castsShadow)).toBe(true);
    const role = (kind: StreetscapeFeature['kind']) => features.find(feature => feature.kind === kind);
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

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { ContextBounds } from '../src/catalog/types.js';
import { fetchFranceStreetscape } from '../src/providers/france-streetscape.js';
import { streetscapeCredits } from '../src/providers/streetscape-credits.js';

const bounds: ContextBounds = [652380, 6861450, 652890, 6861930];
const fixture = new URL('./fixtures/france-paris-streets/', import.meta.url);
const roads = readFileSync(new URL('roads.json', fixture), 'utf8');
const water = readFileSync(new URL('water.json', fixture), 'utf8');
const tree = { idbase: 25, geo_point_2d: { lon: 2.355, lat: 48.854 }, hauteurenm: 11,
  circonferenceencm: 75, libellefrancais: 'Tilleul', domanialite: 'Alignement' };
function json(body: string | Record<string, unknown>) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
}
const replay: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  expect(init?.credentials).toBe('omit');
  expect(init?.redirect).toBe('error');
  if (url.hostname === 'opendata.paris.fr') {
    expect(url.searchParams.get('where')).toContain('typeemplacement = "Arbre" and in_bbox');
    return json({ total_count: 3, results: [tree, { ...tree, idbase: 26, hauteurenm: 0 },
      { ...tree, idbase: 27, geo_point_2d: { lon: 1, lat: 48 } }] });
  }
  expect(url.hostname).toBe('data.geopf.fr');
  expect(url.searchParams.get('BBOX')).toBe(`${bounds.join(',')},EPSG:2154`);
  return json(url.searchParams.get('TYPENAMES')?.endsWith(':troncon_de_route') ? roads : water);
};

describe('France authoritative streetscape', () => {
  it('retains IGN roads, Seine islands, municipal tree locations and display-only semantics', async () => {
    const { frame, layers: [roadLayer, waterLayer, treeLayer] } = await fetchFranceStreetscape({ bounds, fetch: replay });
    expect(frame).toEqual({ crs: 'EPSG:2154', verticalCrs: 'EPSG:5720' });
    expect(roadLayer.received).toBe(126);
    expect(roadLayer.coverage.status).toBe('complete');
    const road = roadLayer.features.find(item => item.sourceObjectId === 'TRONROUT0000000000193619');
    expect(road).toMatchObject({ kind: 'road', meshRole: 'road', castsShadow: false,
      geometry: { type: 'MultiLineString' }, locationMethod: 'source-projected', verticalCrs: 'EPSG:5720' });
    expect(waterLayer.coverage.status).toBe('complete');
    expect(waterLayer.features).toHaveLength(1);
    const shape = waterLayer.features[0].geometry;
    expect(shape.type).toBe('MultiPolygon');
    if (shape.type !== 'MultiPolygon') throw new Error('Expected IGN Seine polygon');
    expect(shape.coordinates[0]).toHaveLength(3);
    for (const ring of shape.coordinates[0]) expect(ring[0].slice(0, 2)).toEqual(ring.at(-1)?.slice(0, 2));
    expect(treeLayer.coverage.status).toBe('partial');
    expect(treeLayer.fallback).toBe('retain-primary');
    expect(treeLayer.features).toHaveLength(2);
    expect(treeLayer.features[0]).toMatchObject({ sourceObjectId: '25', heightMetres: 11, heightMethod: 'inventory-mensuration',
      geometry: { type: 'Point', coordinates: [expect.closeTo(652672.1, 1), expect.closeTo(6861744.48, 1)] },
      castsShadow: false, verticalCrs: null, baseElevationMetres: null });
    expect(treeLayer.features[1]).toMatchObject({ sourceObjectId: '26', heightMetres: null, heightMethod: null });
    expect(treeLayer.source.rights.export).toBe('unknown');
    // The licence asks IGN data to be credited with its last update; the city's trees carry no date.
    expect([roadLayer, waterLayer, treeLayer].map(layer => layer.source.attribution.map(credit => credit.text))).toEqual([
      ['IGN – BD TOPO® – Tronçon de route (updated 2026-09-15)'],
      ['IGN – BD TOPO® – Surface hydrographique (updated 2022-04-20)'],
      [expect.not.stringContaining('updated')],
    ]);
    expect(streetscapeCredits('france', bounds)[0].text).toBe('IGN – BD TOPO® – Tronçon de route');
  });

  it('asks the Paris tree service for sites in Paris alone', async () => {
    const lyon: ContextBounds = [842800, 6518700, 843200, 6519100];
    const hosts = new Set<string>();
    const transport: typeof fetch = async input => {
      hosts.add(new URL(String(input)).hostname);
      return json(water);
    };
    const { layers } = await fetchFranceStreetscape({ bounds: lyon, fetch: transport });
    expect(layers.map(layer => layer.kind)).toEqual(['road', 'water']);
    expect((await fetchFranceStreetscape({ bounds: lyon, layers: ['tree'], fetch: transport })).layers).toEqual([]);
    expect([...hosts]).toEqual(['data.geopf.fr']);
    expect(streetscapeCredits('france', lyon).map(credit => credit.datasetId)).toEqual(['bd-topo-road', 'bd-topo-water']);
    expect(streetscapeCredits('france', bounds).map(credit => credit.datasetId)).toEqual(['bd-topo-road', 'bd-topo-water', 'les-arbres']);
  });

  it('keeps the successful source when a missing inventory and invalid road payload need fallback', async () => {
    const { layers } = await fetchFranceStreetscape({ bounds, fetch: async input => {
      const url = new URL(String(input));
      if (url.hostname === 'opendata.paris.fr') return new Response(null, { status: 503 });
      if (url.searchParams.get('TYPENAMES')?.endsWith(':troncon_de_route')) return new Response('<html>Upstream error</html>');
      return json(water);
    } });
    expect(layers.map(layer => [layer.kind, layer.fallback])).toEqual([['road', 'missing-layer'], ['water', 'retain-primary'], ['tree', 'missing-layer']]);
    expect(layers[0].coverage.reasons[0]).toContain('response type');
    expect(layers[2].coverage.reasons[0]).toContain('503');
  });

  it('reuses verified source groups while retrying a separate transient source failure', async () => {
    const transport = vi.fn<typeof fetch>().mockImplementationOnce(async () => new Response(null, { status: 503 }))
      .mockImplementation(async input => String(input).includes('surface_hydrographique')
        ? json(water) : json({ total_count: 1, results: [tree] }));
    vi.stubGlobal('fetch', transport);
    try {
      const initial = await fetchFranceStreetscape({ bounds, layers: ['tree', 'water'] });
      expect(initial.layers.map(layer => layer.fallback)).toEqual(['missing-layer', 'retain-primary']);
      const recovered = await fetchFranceStreetscape({ bounds, layers: ['tree', 'water'] });
      expect(recovered.layers.map(layer => layer.cacheHit)).toEqual([false, true]);
      expect(recovered.layers[0].features.map(feature => feature.sourceObjectId)).toEqual(['25']);
      const warm = await fetchFranceStreetscape({ bounds, layers: ['tree', 'water'] });
      expect(warm.layers.map(layer => layer.transport.requests)).toEqual([0, 0]);
      expect(transport).toHaveBeenCalledTimes(3);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('rejects a cancelled or unsupported extent before any further source work', async () => {
    const controller = new AbortController();
    const transport = vi.fn<typeof fetch>(async (_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      controller.abort(new Error('worker closed'));
    }));
    await expect(fetchFranceStreetscape({ bounds: [0, 0, 20, 20], fetch: transport })).rejects.toThrow('IGN69');
    expect(transport).not.toHaveBeenCalled();
    await expect(fetchFranceStreetscape({ bounds, layers: ['tree'], signal: controller.signal, fetch: transport })).rejects.toThrow('worker closed');
    expect(transport).toHaveBeenCalledTimes(1);
  });
});

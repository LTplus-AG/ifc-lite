/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { planContext } from '../planning/plan.js';
import { decodeContextSnapshotGlb, encodeContextSnapshotGlb } from '../snapshot-glb.js';
import { englandBuildingsDataset, loadEnglandBuildings } from './england-buildings.js';
import { englandCogTerrainDataset, loadEnglandCogTerrain } from './england-cog.js';
import { loadEnglandContext } from './england-context.js';

const bounds = [531260, 180050, 531490, 180140] as const;
const raw: unknown = JSON.parse(readFileSync(new URL('./__fixtures__/england/os-roupell.geojson', import.meta.url), 'utf-8'));
const data = raw as { type: string; crs: object; features: Array<{ properties: { ID: string; OBJECTID: number } }> };

describe('England public context data', () => {
  const tile = { source: 'os-openmap-local', crs: 'EPSG:27700', release: '2026-10', x: 531000, y: 180000, features: data.features };

  it('preserves whole OS IDs and the observed courtyard', async () => {
    const result = await loadEnglandBuildings({ bounds, fetch: async (request, init) => {
      expect(init).toMatchObject({ redirect: 'error', credentials: 'omit' });
      expect(String(request)).toBe('/context/os-openmap-local/531000-180000.json');
      return Response.json(tile);
    } });
    expect(result.features.map(f => f.id)).toEqual(data.features.map(row => row.properties.ID));
    expect(result.features.some(f => f.polygons.some(p => p.length === 2))).toBe(true);
    expect(result).toMatchObject({ complete: true, release: '2026-10' });
  });

  it('retains a partial area across missing static tiles and refuses mismatched coordinates', async () => {
    const wider = [530990, 180050, 531490, 180140] as const;
    const result = await loadEnglandBuildings({ bounds: wider, fetch: async url =>
      String(url).includes('530000-') ? new Response(null, { status: 404 }) : Response.json(tile) });
    expect(result.features.length).toBeGreaterThan(0);
    expect(result).toMatchObject({ complete: false, release: '2026-10' });
    const wrong = await loadEnglandBuildings({ bounds, fetch: async () => Response.json({ ...tile, crs: 'EPSG:4326' }) });
    expect(wrong.features).toEqual([]);
    expect(wrong.complete).toBe(false);
  });

  it('does not read or return buildings after cancellation', async () => {
    const controller = new AbortController();
    const result = await loadEnglandBuildings({ bounds, signal: controller.signal, fetch: async () => {
      controller.abort();
      return Response.json(data);
    } });
    expect(result.features).toEqual([]);
    expect(result).toMatchObject({ complete: false, reasons: ['Building request cancelled'] });
  });

  it('selects the four OS grid cells at a native tile corner without enumerating the national catalogue', async () => {
    const tiles: string[] = [];
    const result = await loadEnglandCogTerrain({ bounds: [529999.5, 179999.5, 530000.5, 180000.5], fetch: async (url, init) => {
      expect(init).toMatchObject({ method: 'HEAD', redirect: 'error', credentials: 'omit' });
      tiles.push(new URL(String(url)).pathname.split('/').at(-1) ?? '');
      return new Response(null, { status: 404 });
    } });
    expect(tiles).toEqual(['TQ27ne_DTM_1m.tif', 'TQ37nw_DTM_1m.tif', 'TQ28se_DTM_1m.tif', 'TQ38sw_DTM_1m.tif']);
    expect(result).toMatchObject({ kind: 'gap', code: 'unavailable', transport: { requests: 4, bytes: 0 } });
  });

  it('pins byte ranges and refuses a full-file reply instead of downloading it', async () => {
    let bareReaderCancelled = false;
    const result = await loadEnglandCogTerrain({ bounds, fetch: async (_url, init) => {
      if (init?.method === 'HEAD') return new Response(null, { headers: { 'content-length': '70000000', etag: '"source-1"' } });
      const headers = new Headers(init?.headers);
      expect(headers.get('if-match')).toBe('"source-1"');
      expect(headers.get('range')).toMatch(/^bytes=\d+-\d+$/);
      const body = new ReadableStream({ cancel() { bareReaderCancelled = true; } });
      return new Response(body, { status: 200, headers: { etag: '"source-1"' } });
    } });
    expect(result).toMatchObject({ kind: 'gap', code: 'unavailable', transport: { bytes: 0 } });
    expect(bareReaderCancelled).toBe(true);
  });

  it('plans both native sources without coupling footprint licence to ground height', () => {
    const datasets = [englandCogTerrainDataset, englandBuildingsDataset];
    const adapters = datasets.map(d => d.adapterId);
    const plan = planContext({ bounds: [-0.11, 51.5, -0.10, 51.51], layers: ['terrain', 'buildings'],
      availableAdapters: adapters, availableCapabilities: adapters }, { schemaVersion: 1, revision: 'England open data', datasets });
    expect(plan.layers.map(layer => layer.patches[0].choices[0].frame.verticalCrs)).toEqual(['EPSG:5701', null]);
  });

  it.skipIf(process.env.IFC_LITE_LIVE_ENGLAND !== '1')('round-trips real London COG terrain and OS footprints through canonical v2 GLB', async () => {
    const url = process.env.IFC_LITE_LIVE_ENGLAND_URL;
    if (!url) throw new Error('Set IFC_LITE_LIVE_ENGLAND_URL to the local prepared static host');
    const result = await loadEnglandContext({ bounds, fetch: (input, init) =>
      fetch(new URL(String(input), url), init) });
    const snapshot = await decodeContextSnapshotGlb(await encodeContextSnapshotGlb(result));
    expect(snapshot.frame).toMatchObject({ crs: 'EPSG:27700', verticalCrs: 'EPSG:5701' });
    expect(snapshot.layers.every(layer => layer.features.length > 0)).toBe(true);
    const buildings = snapshot.layers.find(l => l.kind === 'buildings');
    expect(buildings?.features.every(f => !f.attributes.estimated_height)).toBe(true);
    for (const feature of buildings?.features ?? []) {
      expect(feature.attributes.height_provenance).toBe('unknown');
      const positions = feature.mesh?.positions ?? [];
      for (let index = 0; index < positions.length; index += 3) {
        const east = feature.origin[0] + positions[index];
        const north = feature.origin[1] + positions[index + 1];
        expect(east).toBeGreaterThanOrEqual(bounds[0] - 1e-4);
        expect(east).toBeLessThanOrEqual(bounds[2] + 1e-4);
        expect(north).toBeGreaterThanOrEqual(bounds[1] - 1e-4);
        expect(north).toBeLessThanOrEqual(bounds[3] + 1e-4);
      }
    }
  }, 25000);
});

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { resolveCrs, resolveTransformOperation } from '@ifc-lite/geo';
import { parseContextCatalog } from '../src/catalog/validate.js';
import type { ContextBounds } from '../src/catalog/types.js';
import { fetchFranceContext } from '../src/providers/france.js';
import { FRANCE_CONTEXT_DATASETS } from '../src/providers/france-catalog.js';
import { FOOTPRINT_PREVIEW_ADAPTER_ID, GLOBAL_ELEVATION_ADAPTER_ID, planContext, WORLDWIDE_CONTEXT_CATALOG } from '../src/index.js';
import { decodeContextSnapshotGlb, encodeContextSnapshotGlb } from '../src/snapshot-glb.js';
import { validateContextSnapshot } from '../src/snapshot-validate.js';

const bounds: ContextBounds = [653080, 6861880, 653340, 6862140];
const fixtures = new URL('./fixtures/france-paris/', import.meta.url);
const buildings = readFileSync(new URL('buildings.json', fixtures));
const terrain = readFileSync(new URL('terrain.bil', fixtures));
const controls = JSON.parse(readFileSync(new URL('altimetry-control.json', fixtures), 'utf8')).elevations as
  { lon: number; lat: number; z: number }[];

function wfs(data: Uint8Array<ArrayBuffer> | string = new Uint8Array(buildings)) {
  return new Response(data, { headers: { 'Content-Type': 'application/json' } });
}
function wms(data = new Uint8Array(terrain)) {
  return new Response(data, { headers: { 'Content-Type': 'image/x-bil;bits=32' } });
}
const replay: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  expect(url.origin).toBe('https://data.geopf.fr');
  expect(init?.redirect).toBe('error');
  expect(init?.credentials).toBe('omit');
  if (url.pathname === '/wfs/ows') {
    expect(url.searchParams.get('BBOX')).toBe(`${bounds.join(',')},EPSG:2154`);
    expect(url.searchParams.get('STARTINDEX')).toBeNull();
    return wfs();
  }
  expect(url.searchParams.get('BBOX')).toBe('653079,6861879,653341,6862141');
  expect(url.searchParams.get('WIDTH')).toBe('131');
  expect(url.searchParams.get('HEIGHT')).toBe('131');
  return wms();
};

describe('mainland IGN context', () => {
  it('replays actual Paris terrain and courtyard volumes into a valid v2 GLB', async () => {
    parseContextCatalog({ schemaVersion: 1, revision: 'test', datasets: FRANCE_CONTEXT_DATASETS });
    const doc = await fetchFranceContext({ bounds, fetch: replay });
    validateContextSnapshot(doc);
    expect(doc.frame).toMatchObject({ crs: 'EPSG:2154', verticalCrs: 'EPSG:5720', origin: [653210, 6862010, expect.any(Number)] });
    const [ground, stock] = doc.layers;
    expect(ground.coverage.status).toBe('complete');
    expect(stock.coverage.status).toBe('partial');
    expect(stock.features).toHaveLength(200);
    expect(stock.features.filter(f => !f.mesh)).toHaveLength(4);
    expect(new Set(stock.features.map(f => f.sourceObjectId)).size).toBe(200);
    const withCourt = stock.features.filter(f => Number(f.provenance.courtyardRings) > 0 && f.mesh);
    expect(withCourt.length).toBeGreaterThan(10);
    const encoded = await encodeContextSnapshotGlb(doc);
    const restored = await decodeContextSnapshotGlb(encoded);
    expect(restored.frame).toEqual(doc.frame);
    expect(restored.layers[1].features.map(f => f.sourceObjectId)).toEqual(stock.features.map(f => f.sourceObjectId));

    // First real courtyard: independent shoelace area of the original rings equals the flat cap area.
    const raw = JSON.parse(buildings.toString());
    const knownId = 'batiment.28924953';
    const source = raw.features.find((f: { id: string }) => f.id === knownId);
    const f = stock.features.find(f => f.sourceObjectId === source.properties.cleabs)!;
    expect(f.provenance.courtyardRings).toBe(1);
    const mesh = f.mesh!;
    const ringArea = (ring: number[][]) => Math.abs(ring.slice(1).reduce((area, [x, y], i) =>
      area + (ring[i][0] - ring[0][0]) * (y - ring[0][1]) - (x - ring[0][0]) * (ring[i][1] - ring[0][1]), 0)) / 2;
    const expected = (source.geometry.coordinates as number[][][][]).reduce((sum, polygon) =>
      sum + ringArea(polygon[0]) - polygon.slice(1).reduce((holes, ring) => holes + ringArea(ring), 0), 0);
    let area = 0;
    for (let i = 0; i < mesh.parts![0].indexCount; i += 3) {
      const a = mesh.indices[i] * 3, b = mesh.indices[i + 1] * 3, c = mesh.indices[i + 2] * 3;
      const p = mesh.positions;
      const triArea = ((p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[c] - p[a]) * (p[b + 1] - p[a + 1])) / 2;
      expect(triArea).toBeGreaterThan(0);
      expect(p[a + 2]).toBeCloseTo(source.properties.hauteur, 4);
      area += triArea;
    }
    expect(area).toBeCloseTo(expected, 3);
  });

  it('meshes the raster with its first row in the north and its first column in the west', async () => {
    const doc = await fetchFranceContext({ bounds, layers: ['terrain'], fetch: replay });
    const heights = new Map<string, number>();
    for (const { origin, mesh } of doc.layers[0].features) {
      const p = mesh?.positions ?? [];
      for (let i = 0; i < p.length; i += 3) heights.set(`${origin[0] + p[i]},${origin[1] + p[i + 1]}`, origin[2] + p[i + 2]);
    }
    expect(heights.size).toBe(131 * 131);
    // The four corners differ by more than 0.2 m, so a flip or a transpose moves at least one of them.
    expect(heights.get('653080,6862140')).toBeCloseTo(36.075, 2); // north-west, first value in the file
    expect(heights.get('653340,6862140')).toBeCloseTo(34.281, 2); // north-east
    expect(heights.get('653080,6861880')).toBeCloseTo(34.698, 2); // south-west
    expect(heights.get('653340,6861880')).toBeCloseTo(34.494, 2); // south-east
  });

  it('credits the newest building update without changing the catalogue', async () => {
    const catalogue = structuredClone(FRANCE_CONTEXT_DATASETS);
    const raw = JSON.parse(buildings.toString());
    const days = (raw.features as { properties: { date_modification: string | null } }[])
      .flatMap(f => f.properties.date_modification?.slice(0, 10) ?? []).sort();
    const newest = days[days.length - 1];
    expect(newest).toBe('2024-05-29');

    const doc = await fetchFranceContext({ bounds, fetch: replay });
    validateContextSnapshot(doc);
    const [ground, stock] = doc.layers;
    expect(stock.attribution).toEqual([{ ...catalogue[0].attribution[0], text: `IGN – BD TOPO® – Bâtiment (updated ${newest})` }]);
    expect(ground.attribution).toEqual(catalogue[1].attribution);
    expect(ground.attribution[0].text).toBe('IGN – RGE ALTI® (updated 2024-11-26)');
    expect(FRANCE_CONTEXT_DATASETS).toEqual(catalogue);

    const dates = [null, 'unknown', '2024-99-99'];
    const undated = { ...raw, numberMatched: 3, numberReturned: 3, features: raw.features.slice(0, 3)
      .map((f: { properties: object }, i: number) => ({ ...f, properties: { ...f.properties, date_modification: dates[i] } })) };
    const plain = await fetchFranceContext({ bounds, layers: ['buildings'], fetch: async () => wfs(JSON.stringify(undated)) });
    expect(plain.layers[0].features).toHaveLength(3);
    expect(plain.layers[0].attribution).toEqual(catalogue[0].attribution);
  });

  it('is only a hint in Luxembourg, where the worldwide sources stay available', () => {
    // The mainland France box also holds Luxembourg city.
    const plan = planContext({
      bounds: [6.12, 49.60, 6.14, 49.62], layers: ['terrain', 'buildings'],
      availableAdapters: ['ign-france-v1', GLOBAL_ELEVATION_ADAPTER_ID, FOOTPRINT_PREVIEW_ADAPTER_ID],
      availableCapabilities: ['elevation-relay', 'footprint-service'],
    }, WORLDWIDE_CONTEXT_CATALOG);
    for (const [kind, ign, worldwide] of [
      ['terrain', 'rge-alti', 'copernicus-dsm-30m'],
      ['buildings', 'bd-topo-buildings', 'overture-footprints-preview'],
    ]) {
      const layer = plan.layers.find(l => l.kind === kind);
      expect(layer?.status).toBe('partial');
      expect(layer?.patches.map(patch => patch.choices.map(choice => choice.datasetId))).toEqual([[ign, worldwide]]);
      expect(layer?.gaps).toContainEqual({ bounds: [6.12, 49.60, 6.14, 49.62], datasetId: ign, reason: 'coverage-hint' });
    }
  });

  it('matches external PROJ and IGN alticodage controls and refuses an unsupported vertical bridge', async () => {
    const doc = await fetchFranceContext({ bounds, layers: ['terrain'], fetch: replay });
    const crs = (await resolveCrs({ epsg: 2154 }))!;
    const points = [[653210, 6862010], [653080, 6862140], [653340, 6861880]] as const;
    const grid = new DataView(terrain.buffer, terrain.byteOffset, terrain.byteLength);
    for (const [index, p] of points.entries()) {
      const expected = controls[index];
      const [lon, lat] = crs.toWgs84(p)!;
      expect(lon).toBeCloseTo(expected.lon, 7);
      expect(lat).toBeCloseTo(expected.lat, 7);
      const x = (p[0] - bounds[0]) / 2;
      const y = (bounds[3] - p[1]) / 2;
      expect(Math.abs(grid.getFloat32((y * 131 + x) * 4, true) - expected.z)).toBeLessThan(0.02);
    }
    expect(doc.frame.origin[2]).toBeCloseTo(controls[0].z, 2);
    const frame = { crs: { epsg: 2154 }, vertical: { datum: 'EPSG:5720', unitToMetres: 1 } } as const;
    const operation = await resolveTransformOperation({ source: frame, target: frame, requestedToleranceMetres: 0 });
    expect(operation.kind).not.toBe('refused');
    if (operation.kind !== 'refused') expect(operation.transform(doc.frame.origin)).toEqual(doc.frame.origin);
    const bridge = await resolveTransformOperation({ source: frame,
      target: { ...frame, vertical: { datum: 'ellipsoidal', unitToMetres: 1 } }, requestedToleranceMetres: 0 });
    expect(bridge.kind).toBe('refused');
  });

  it('keeps a partial ground mesh with nodata and reports transport loss independently', async () => {
    const data = new Uint8Array(terrain);
    new DataView(data.buffer).setFloat32(0, -99999, true);
    const doc = await fetchFranceContext({ bounds, fetch: async input => String(input).includes('/wms-r/')
      ? wms(data) : new Response(null, { status: 503 }) });
    validateContextSnapshot(doc);
    expect(doc.layers[0].features.some(f => f.mesh)).toBe(true);
    expect(doc.layers[0].issues[0]).toMatchObject({ code: 'ign-terrain-nodata', count: 1 });
    expect(doc.layers[1].features).toHaveLength(0);
    expect(doc.layers[1].coverage.status).toBe('partial');
  });

  it('paginates a fixed extent and keeps stable identities when a duplicate and a failed page occur', async () => {
    const raw = JSON.parse(buildings.toString());
    raw.numberMatched = 350;
    const starts: string[] = [];
    const doc = await fetchFranceContext({ bounds, layers: ['buildings'], fetch: async input => {
      const params = new URL(String(input)).searchParams;
      starts.push(params.get('STARTINDEX') ?? '0');
      expect(params.get('SORTBY')).toBe('cleabs');
      if (starts.length === 1) return wfs(JSON.stringify(raw));
      if (starts.length === 2) return wfs(JSON.stringify({ ...raw, numberReturned: 1, features: raw.features.slice(0, 1) }));
      return new Response(null, { status: 429 });
    } });
    expect(starts).toEqual(['0', '200', '201']);
    expect(doc.layers[0].features).toHaveLength(200);
    expect(doc.layers[0].issues.map(i => i.code)).toContain('ign-buildings-duplicate');
    expect(doc.layers[0].coverage.status).toBe('partial');
  });

  it('reuses a complete live response group and bypasses the session cache on request', async () => {
    const transport = vi.fn(replay);
    vi.stubGlobal('fetch', transport);
    try {
      const first = await fetchFranceContext({ bounds });
      const second = await fetchFranceContext({ bounds });
      expect(transport).toHaveBeenCalledTimes(2);
      expect(second.layers.every(layer => layer.provenance?.cacheHit === true)).toBe(true);
      expect(second.layers[1].features.map(f => f.id)).toEqual(first.layers[1].features.map(f => f.id));
      await fetchFranceContext({ bounds, cache: 'bypass' });
      expect(transport).toHaveBeenCalledTimes(4);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('prioritizes the project, reuses spatial windows after a pan, and preserves a normal page cap', async () => {
    const dense: ContextBounds = [652210, 6861010, 654210, 6863010];
    const shifted: ContextBounds = [652215, 6861015, 654215, 6863015];
    const raw = JSON.parse(buildings.toString());
    const requested: URLSearchParams[] = [];
    const tileCounts = new Map<string, number>();
    const transport = vi.fn<typeof fetch>(async input => {
      const params = new URL(String(input)).searchParams;
      requested.push(params);
      const tile = params.get('BBOX')!;
      if (!tileCounts.has(tile)) tileCounts.set(tile, tileCounts.size + 1);
      const tileIndex = tileCounts.get(tile)!;
      const start = Number(params.get('STARTINDEX'));
      const id = start === 0 ? 'BATIMENTTESTSHARED' : `BATIMENTTEST${tileIndex}ROW${start}`;
      const feature = { ...raw.features[0], properties: { ...raw.features[0].properties, cleabs: id } };
      return wfs(JSON.stringify({ ...raw, numberMatched: tileIndex === 1 ? 50 : 1, numberReturned: 1, features: [feature] }));
    });
    vi.stubGlobal('fetch', transport);
    try {
      const first = (await fetchFranceContext({ bounds: dense, layers: ['buildings'] })).layers[0];
      const [west, south, east, north] = requested[0].get('BBOX')!.split(',').slice(0, 4).map(Number);
      expect(west <= 653210 && east > 653210 && south <= 6862010 && north > 6862010).toBe(true);
      expect(requested[0].get('COUNT')).toBe('1500');
      expect(requested[0].get('PROPERTYNAME')).toContain('geometrie');
      expect(first.provenance?.overlapRows).toBeGreaterThan(0);
      expect(first.features).toHaveLength(4);
      expect(first.issues.map(issue => issue.code)).toEqual(['ign-buildings-budget']);
      const cold = transport.mock.calls.length;
      const second = (await fetchFranceContext({ bounds: dense, layers: ['buildings'] })).layers[0];
      expect(transport).toHaveBeenCalledTimes(cold);
      expect(second.provenance?.cacheHit).toBe(true);
      expect(second.coverage).toEqual(first.coverage);
      expect(second.features.map(f => f.id)).toEqual(first.features.map(f => f.id));
      const moved = (await fetchFranceContext({ bounds: shifted, layers: ['buildings'] })).layers[0];
      expect(moved.provenance?.cachedWindows).toBeGreaterThan(0);
      expect(transport.mock.calls.length - cold).toBeLessThan(cold);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('fetches again after a transient failure, then caches the recovered query', async () => {
    const other: ContextBounds = [653081, 6861881, 653341, 6862141];
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(wfs());
    vi.stubGlobal('fetch', transport);
    try {
      const first = (await fetchFranceContext({ bounds: other, layers: ['buildings'] })).layers[0];
      expect(first.issues[0].code).toBe('ign-buildings-incomplete');
      expect(first.features).toHaveLength(0);
      const second = (await fetchFranceContext({ bounds: other, layers: ['buildings'] })).layers[0];
      expect(second.features).toHaveLength(200);
      const third = (await fetchFranceContext({ bounds: other, layers: ['buildings'] })).layers[0];
      expect(third.provenance?.cacheHit).toBe(true);
      expect(transport).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('reads the buildings of every window while the terrain request hangs', async () => {
    const deadline = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let done = false;
      const run = fetchFranceContext({ bounds: [652210, 6861010, 654210, 6863010], fetch: async (input, init) => {
        if (new URL(String(input)).pathname === '/wfs/ows') {
          return wfs(JSON.stringify({ ...JSON.parse(buildings.toString()), numberMatched: 0, numberReturned: 0, features: [] }));
        }
        return new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('stopped'))));
      } }).finally(() => { done = true; });
      for (let i = 0; i < 100; i++) {
        vi.advanceTimersByTime(100);
        await new Promise(resolve => setImmediate(resolve));
      }
      expect(done, 'the terrain still hangs').toBe(false);
      deadline.abort(new DOMException('Time is up', 'TimeoutError'));
      while (!done) {
        vi.advanceTimersByTime(100);
        await new Promise(resolve => setImmediate(resolve));
      }
      const layer = (await run).layers.find(entry => entry.kind === 'buildings');
      expect(layer?.provenance?.requestedWindows).toBeGreaterThan(4);
      expect(layer?.provenance?.windows).toHaveLength(Number(layer?.provenance?.requestedWindows));
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it('waits longer than seven seconds for the only building request', async () => {
    vi.useFakeTimers();
    try {
      const { layers: [layer] } = await fetchFranceContext({ bounds, layers: ['buildings'], fetch: async (_url, init) => {
        vi.advanceTimersByTime(10_000);
        vi.useRealTimers();
        init?.signal?.throwIfAborted();
        return wfs();
      } });
      expect(layer.features).toHaveLength(200);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses invalid bounds before transport and propagates an in-flight abort', async () => {
    const transport = vi.fn(replay);
    await expect(fetchFranceContext({ bounds: [0, 0, 50, 50], fetch: transport })).rejects.toThrow('IGN69');
    await expect(fetchFranceContext({ bounds: [1, 1, 2002, 20], fetch: transport })).rejects.toThrow('extent');
    expect(transport).not.toHaveBeenCalled();
    const controller = new AbortController();
    const pending = fetchFranceContext({ bounds, signal: controller.signal, fetch: async (_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
        controller.abort(new Error('viewer cancelled'));
      });
    } });
    await expect(pending).rejects.toThrow('viewer cancelled');
  });
});

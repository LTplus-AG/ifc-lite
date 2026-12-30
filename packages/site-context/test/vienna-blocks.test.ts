/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import { fetchViennaBlocks } from '../src/index.js';

const BOUNDS: [number, number, number, number] = [2300, 340900, 2500, 341100];
type Props = Record<string, unknown>;

const square = (x: number, y: number, side = 10) => [[x, y], [x + side, y], [x + side, y + side], [x, y + side], [x, y]];
let next = 1;
const part = (props: Props = {}, geometry: unknown = { type: 'Polygon', coordinates: [square(2400, 341000)] }) => ({
  type: 'Feature', geometry,
  properties: { FMZK_ID: next++, BW_GEB_ID: 5478196, O_KOTE: 45.1, U_KOTE: null, HOEHE_DGM: 19.5, T_KOTE: 19.4, ...props },
});
const answer = (features: unknown[], more: Props = {}) => ({
  type: 'FeatureCollection', features, numberMatched: features.length,
  crs: features.length ? { type: 'name', properties: { name: 'urn:ogc:def:crs:EPSG::31256' } } : null, ...more,
});
const serve = (body: unknown, status = 200) => vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));
const load = (fetch: ReturnType<typeof serve>, bounds = BOUNDS, signal?: AbortSignal) =>
  fetchViennaBlocks({ bounds, signal, fetch: fetch as typeof globalThis.fetch });
const heights = (positions: Float32Array) => [...new Set(positions.filter((_, i) => i % 3 === 2))].map(value => Number(value.toFixed(2))).sort((a, b) => a - b);

describe('Vienna block model', () => {
  it('joins the parts of a building, each from its own underside to its eaves', async () => {
    const bridge = { type: 'MultiPolygon', coordinates: [[square(2410, 341000)]] };
    const snapshot = await load(serve(answer([part(), part({ O_KOTE: 45.5, U_KOTE: 24.4, T_KOTE: 19.1 }, bridge), part({ BW_GEB_ID: null }), part({ BW_GEB_ID: 7, T_KOTE: null })])));
    expect(snapshot.frame).toMatchObject({ crs: 'EPSG:31256', verticalCrs: 'EPSG:8881' });
    const [layer] = snapshot.layers;
    expect(layer.features).toHaveLength(3);
    const [joined, , onTerrain] = layer.features;
    expect(joined).toMatchObject({ sourceObjectId: 'building-5478196', origin: [2400, 341000, 19.4], provenance: { parts: 2 } });
    // 24.4 to 45.5 for the bridge; heights in the mesh count from the lowest underside.
    expect(heights(joined.mesh!.positions)).toEqual([0, 5, 25.7, 26.1]);
    expect(joined.mesh!.parts?.map(entry => entry.name)).toEqual(['roof', 'wall']);
    expect(onTerrain.origin[2]).toBe(19.5);
    expect(joined.attributes).toEqual({ IfcLite_SiteContextBuilding: { HighestEaves: 45.5, TerrainPoint: 19.5 } });
  });

  it('never passes blocks off as roofs, and credits the city', async () => {
    const [layer] = (await load(serve(answer([part()])))).layers;
    expect(layer).toMatchObject({ complete: true, coverage: { status: 'complete' } });
    expect(layer.issues).toEqual([{ code: 'vienna-blocks', severity: 'info', message: expect.stringContaining('Real roof shapes are not shown') }]);
    expect(layer.attribution).toEqual([expect.objectContaining({ datasetId: 'wien-baukoerpermodell', text: 'Datenquelle: Stadt Wien – data.wien.gv.at', licence: 'CC BY 4.0' })]);
  });

  it('raises everything by the defined 156.68 m for a project in Trieste heights, and says so', async () => {
    const body = () => serve(answer([part(), part({ BW_GEB_ID: 7, HOEHE_DGM: null })]));
    const [native, trieste] = await Promise.all(([undefined, 'EPSG:5778'] as const).map(heights =>
      fetchViennaBlocks({ bounds: BOUNDS, heights, fetch: body() as typeof globalThis.fetch })));
    expect(trieste.frame).toMatchObject({ crs: 'EPSG:31256', verticalCrs: 'EPSG:5778', origin: [2400, 341000, 156.68] });
    const [layer] = trieste.layers;
    expect(layer.features.map(feature => feature.origin[2])).toEqual([expect.closeTo(176.08, 6), expect.closeTo(176.08, 6)]);
    expect(layer.features.map(feature => feature.mesh)).toEqual(native.layers[0].features.map(feature => feature.mesh));
    expect(layer.features.map(feature => feature.attributes.IfcLite_SiteContextBuilding)).toEqual([
      { HighestEaves: expect.closeTo(201.78, 6), TerrainPoint: expect.closeTo(176.18, 6) }, { HighestEaves: expect.closeTo(201.78, 6) },
    ]);
    expect(layer.issues.map(issue => [issue.code, issue.severity])).toEqual([['vienna-blocks', 'info'], ['vienna-heights-converted', 'info']]);
    expect(layer.issues[1].message).toContain('156.68 m');
    // The credit is that of the city's product; what it published stays on record.
    expect(layer.attribution).toEqual(native.layers[0].attribution);
    expect(trieste.sources[0]).toMatchObject({ datasetId: 'wien-baukoerpermodell-trieste', frame: { verticalCrs: 'EPSG:8881' }, operation: { kind: 'converted' } });
    expect(native.layers[0].issues.some(issue => issue.code === 'vienna-heights-converted')).toBe(false);
  });

  it('refuses heights that would need the grid of the BEV before anything is asked', async () => {
    const fetch = serve(answer([part()]));
    // @ts-expect-error not a height system of this source
    await expect(fetchViennaBlocks({ bounds: BOUNDS, heights: 'EPSG:9274', fetch: fetch as typeof globalThis.fetch })).rejects.toThrow('EPSG:8881 or EPSG:5778');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('asks once for the box in the city\'s own system', async () => {
    const fetch = serve(answer([part()]));
    await load(fetch);
    expect(fetch).toHaveBeenCalledOnce();
    const url = new URL(String(fetch.mock.calls[0][0]));
    expect(url.origin + url.pathname).toBe('https://data.wien.gv.at/daten/geo');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ typeName: 'ogdwien:FMZKBKMOGD', srsName: 'EPSG:31256', bbox: '2300,340900,2500,341100,EPSG:31256' });
    expect(fetch.mock.calls[0][1]).toMatchObject({ credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
    await expect(load(fetch, [0, 340000, 1501, 340100])).rejects.toThrow('up to 1.5 km');
  });

  it('leaves gateways out, and counts what cannot be drawn without losing the rest of the building', async () => {
    const repeated = part();
    const [layer] = (await load(serve(answer([
      part(), repeated, repeated, part({ O_KOTE: null, T_KOTE: null }), part({ O_KOTE: 19 }), part({ FMZK_ID: 'x' }),
      part({}, { type: 'Polygon', coordinates: [[[0, 0], [1, 1]]] }), part({}, { type: 'Point', coordinates: [2400, 341000] }), null,
    ])))).layers;
    expect(layer.features).toEqual([expect.objectContaining({ provenance: { parts: 2 } })]);
    expect(layer).toMatchObject({ complete: false, coverage: { status: 'partial', receivedExtent: null, reasons: ['6 building parts could not be drawn and were left out.'] } });
  });

  // #15932: an invalid eave is not a gateway, and an invalid underside must not fill a passage.
  it.each(['O_KOTE', 'U_KOTE'])('reports a malformed %s as a gap and keeps the valid building', async field => {
    const [layer] = (await load(serve(answer([part(), part({ BW_GEB_ID: 7, [field]: 'bad' })])))).layers;
    expect(layer.features.map(feature => feature.sourceObjectId)).toEqual(['building-5478196']);
    const message = '1 building part could not be drawn and was left out.';
    expect(layer).toMatchObject({ complete: false, coverage: { status: 'partial', receivedExtent: null, reasons: [message] } });
    expect(layer.issues).toContainEqual({ code: 'vienna-blocks-gap', severity: 'warning', message });
  });

  it('omits gateways without eaves and uses ground only when the underside is missing', async () => {
    const [layer] = (await load(serve(answer([
      part({ O_KOTE: null }), part({ O_KOTE: undefined }), part({ U_KOTE: undefined }),
    ])))).layers;
    expect(layer.features).toMatchObject([{ origin: [2400, 341000, 19.4], provenance: { parts: 1 } }]);
    expect(layer).toMatchObject({ complete: true, coverage: { status: 'complete', reasons: [] } });
  });

  it('says so when the city held parts back', async () => {
    const [layer] = (await load(serve(answer([part()], { numberMatched: 20_000 })))).layers;
    expect(layer.coverage).toMatchObject({ status: 'partial', reasons: [expect.stringContaining('did not return every building part')] });
  });

  it('fails without buildings, so that the next source is asked', async () => {
    await expect(load(serve({}, 503))).rejects.toThrow("Vienna's block model is not available.");
    await expect(load(serve(answer([])))).rejects.toThrow('has no buildings in this area');
    await expect(load(serve(answer([part({ O_KOTE: null })])))).rejects.toThrow('has no buildings in this area');
    await expect(load(serve(answer([part()], { crs: { properties: { name: 'urn:ogc:def:crs:EPSG::4326' } } })))).rejects.toThrow('CRS');
    await expect(load(serve({ type: 'ExceptionReport' }))).rejects.toThrow('Unexpected Vienna block model response');
    await expect(load(serve(answer([part()])), BOUNDS, AbortSignal.abort(new Error('closed')))).rejects.toThrow('closed');
  });

  it('retries up to three times on HTTP 5xx, and does not retry 4xx or network errors', async () => {
    const statuses = [500, 502, 503, 200];
    const flaky = vi.fn(async () => {
      const status = statuses.shift() ?? 200;
      return new Response(JSON.stringify(status === 200 ? answer([part()]) : {}), { status });
    });
    const snapshot = await load(flaky);
    expect(flaky).toHaveBeenCalledTimes(4);
    expect(snapshot.layers[0].features).toHaveLength(1);

    const down = serve({}, 503);
    await expect(load(down)).rejects.toThrow("Vienna's block model is not available.");
    expect(down).toHaveBeenCalledTimes(4);

    const notFound = serve({}, 404);
    await expect(load(notFound)).rejects.toThrow("Vienna's block model is not available.");
    expect(notFound).toHaveBeenCalledTimes(1);

    const offline = vi.fn(async () => { throw new TypeError('network down'); });
    await expect(fetchViennaBlocks({ bounds: BOUNDS, fetch: offline as typeof globalThis.fetch })).rejects.toThrow("Vienna's block model is not available.");
    expect(offline).toHaveBeenCalledTimes(1);
  });
});

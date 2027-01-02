/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What one provider can learn from every request it gets for a site: all radii, all layers and the
 * site plan together. Two boxes on different grids would narrow the site to the overlap of two cells,
 * so all boxes for one host have to depend on one and the same 100 m cell.
 */

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { configureCrsLoaders } from '@ifc-lite/geo';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import proj4 from 'proj4';
import { spatialReferenceFromIfc } from '@/lib/geo/ifc-spatial-reference';
import { resolveProjectionId } from '@/lib/geo/reproject';
import { SITE_CONTEXT_RADII } from '@/store/slices/siteContextSlice';
import { useViewerStore } from '@/store';
import { zeroShiftGrid } from '@/test/datum-grid';
import { fixtureModel } from '@/test/store-fixture';
import { requestCell } from './request-boxes';
import { clearWorldwideContextPlanCache, resolveWorldwideContextPlan, type WorldwideLayer } from './worldwide-context-plan';

const { models } = useViewerStore.getState();
afterEach(() => {
  useViewerStore.setState({ models });
  clearWorldwideContextPlanCache();
});

const PLAN_HOSTS = {
  bag: 'api.pdok.nl', bgt: 'api.pdok.nl', helsinki: 'kartta.hel.fi', france: 'data.geopf.fr', berlin: 'gdi.berlin.de', vienna: 'data.wien.gv.at',
} as const;

function placeSite(crs: string, verticalDatum: string | undefined, eastings: number, northings: number): void {
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } };
  const coordinateInfo: CoordinateInfo = {
    shiftedBounds: bounds, originalBounds: bounds, originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false,
  };
  useViewerStore.setState({ models: new Map([['site', {
    ...fixtureModel('site'), geometryResult: { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo },
    spatialReference: spatialReferenceFromIfc({
      coordinateInfo, lengthUnitScale: 1, projectedCRS: { id: 3, name: crs, mapUnitScale: 1, ...(verticalDatum ? { verticalDatum } : {}) },
      mapConversion: { id: 1, sourceCRS: 2, targetCRS: 3, eastings, northings, orthogonalHeight: 1, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 },
    }),
  }]]) });
}

/** Every box each host is sent for the placed site, over all radii. */
async function requestsByHost(): Promise<Map<string, Set<string>>> {
  const requests = new Map<string, Set<string>>();
  const add = (host: string, box: readonly number[]) => requests.set(host, (requests.get(host) ?? new Set()).add(box.join()));
  const addLayer = ({ dataset, bounds, fallback }: WorldwideLayer) => {
    for (const host of dataset.endpoint.hosts) add(host, bounds);
    if (fallback) addLayer(fallback);
  };
  for (const radius of SITE_CONTEXT_RADII) {
    const plan = await resolveWorldwideContextPlan('site', radius);
    assert.ok(plan);
    assert.deepEqual([plan.unavailable, plan.streetscape.unplaced], [[], []]);
    plan.layers.forEach(addLayer);
    for (const { provider, bounds } of plan.streetscape.queries) add(PLAN_HOSTS[provider], bounds);
    add('tiles.openfreemap.org', plan.streetscapeFallback.bounds);
  }
  return requests;
}

const CORNERS = [[0.5, 0.5], [0.02, 0.02], [0.98, 0.02], [0.02, 0.98], [0.98, 0.98]] as const;

/** The hosts whose requests are the same wherever in the cell the site lies. */
async function unchangedHosts(crs: string, verticalDatum: string | undefined, sites: ReadonlyArray<readonly [number, number]>): Promise<string[]> {
  const seen: Array<Map<string, Set<string>>> = [];
  for (const [east, north] of sites) {
    placeSite(crs, verticalDatum, east, north);
    seen.push(await requestsByHost());
  }
  const all = (host: string) => new Set(seen.map(requests => [...requests.get(host) ?? []].sort().join(' | ')));
  return [...seen[0].keys()].filter(host => all(host).size === 1);
}

for (const { city, crs, verticalDatum, cell: [east, north], hosts } of [
  { city: 'Berlin', crs: 'EPSG:25833', verticalDatum: 'DHHN2016', cell: [391_800, 5_819_700], hosts: ['gdi.berlin.de'] },
  // Montréal portal URLs stay degraded until a same-origin transport exists; worldwide requests still stay cell-quantized.
  { city: 'Montréal', crs: 'EPSG:2950', verticalDatum: 'CGVD28', cell: [295_600, 5_041_600], hosts: [] },
  { city: 'Amsterdam', crs: 'EPSG:28992', verticalDatum: 'NAP', cell: [120_600, 487_100], hosts: ['archive.3dbag.nl', 'api.pdok.nl', 'service.pdok.nl'] },
  { city: 'Paris', crs: 'EPSG:2154', verticalDatum: 'IGN69', cell: [652_600, 6_861_700], hosts: ['data.geopf.fr'] },
  { city: 'Helsinki', crs: 'EPSG:3879', verticalDatum: 'N2000', cell: [25_497_000, 6_672_800], hosts: ['kartta.hel.fi'] },
  { city: 'New York City', crs: 'EPSG:32618', verticalDatum: 'NAVD88', cell: [585_600, 4_511_300], hosts: ['elevation.nationalmap.gov'] },
  { city: 'London', crs: 'EPSG:27700', verticalDatum: 'ODN', cell: [531_200, 180_700], hosts: ['data.source.coop'] },
  { city: 'Vienna with EVRF2000 heights', crs: 'EPSG:32633', verticalDatum: 'EVRF2000 Austria', cell: [601_700, 5_340_200], hosts: ['data.bev.gv.at', 'data.wien.gv.at'] },
  { city: 'Vienna with Trieste heights', crs: 'EPSG:32633', verticalDatum: 'EPSG:5778', cell: [601_700, 5_340_200], hosts: ['data.bev.gv.at', 'data.wien.gv.at'] },
  { city: 'Vienna', crs: 'EPSG:32633', verticalDatum: undefined, cell: [601_700, 5_340_200], hosts: ['data.wien.gv.at'] },
] as const) {
  test(`no provider can place a site in ${city} more closely than a 100 m cell, whatever is loaded`, async t => {
    // The Node runner disables datum grids; a zero-shift grid admits the Dutch, British and Austrian systems.
    const loaders = configureCrsLoaders({ gridFile: async () => zeroShiftGrid() });
    t.after(() => { configureCrsLoaders(loaders); });
    const projection = await resolveProjectionId(crs);
    assert.ok(projection);
    const [lon, lat] = proj4(projection, 'EPSG:4326', [east + 50, north + 50]);
    const [west, south, right, top] = requestCell(lon, lat);
    const unchanged = await unchangedHosts(crs, verticalDatum, CORNERS.map(([x, y]) => {
      const [e, n] = proj4('EPSG:4326', projection, [west + x * (right - west), south + y * (top - south)]);
      return [e, n] as const;
    }));
    placeSite(crs, verticalDatum, east + 50, north + 50);
    const asked = [...(await requestsByHost()).keys()];
    for (const host of [...hosts, 'tiles.openfreemap.org']) assert.ok(asked.includes(host), `${host} is asked`);
    assert.deepEqual(asked.filter(host => !unchanged.includes(host)), []);
  });
}

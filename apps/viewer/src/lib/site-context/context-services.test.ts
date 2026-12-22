/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import proj4 from 'proj4';
import { useViewerStore } from '@/store';
import { fixtureModel } from '@/test/store-fixture';
import {
  configuredContextServices,
  contextServiceCapabilities,
  elevationServiceMode,
  footprintGroundPolicy,
  footprintServiceMode,
  worldwideContextServices,
  worldwideImageryAllowed,
} from './context-services';
import { siteContextSpatialReference } from './site-context-model';
import { clearWorldwideContextPlanCache, resolveWorldwideContextPlan } from './worldwide-context-plan';

proj4.defs('EPSG:2154', '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m');

async function plannedDatasets(origin: [number, number, number], crs: string, verticalCrs: string, env: Partial<ImportMetaEnv> = {}) {
  Object.assign(import.meta.env, { VITE_ELEVATION_SERVICE_URL: undefined, VITE_FOOTPRINT_SERVICE_URL: undefined }, env);
  const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } };
  useViewerStore.setState({
    models: new Map([['site', {
      ...fixtureModel('site'),
      spatialReference: siteContextSpatialReference({ origin, crs, verticalCrs }, 'terrain', false),
      geometryResult: {
        meshes: [], totalTriangles: 0, totalVertices: 0,
        coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: box, shiftedBounds: box, hasLargeCoordinates: false },
      },
    }]]),
  });
  const plan = await resolveWorldwideContextPlan('site', 100);
  assert.ok(plan, 'the fixture must resolve a plan');
  return plan.layers.map(layer => `${layer.kind}:${layer.dataset.adapterId}`);
}
const tokyo = (env?: Partial<ImportMetaEnv>) => plannedDatasets([388_000, 3_950_000, 0], 'EPSG:32654', 'EPSG:3855', env);

afterEach(() => {
  Object.assign(import.meta.env, { VITE_ELEVATION_SERVICE_URL: undefined, VITE_FOOTPRINT_SERVICE_URL: undefined });
  clearWorldwideContextPlanCache();
  useViewerStore.setState({ models: new Map() });
});

test('worldwide loaders are always offered in static builds without operator service URLs', () => {
  assert.deepEqual(worldwideContextServices(), { elevation: true, footprints: true });
  assert.deepEqual(contextServiceCapabilities(), ['elevation-relay', 'footprint-service']);
  assert.deepEqual(configuredContextServices({}), { elevation: false, footprints: false });
  assert.deepEqual(configuredContextServices({ VITE_ELEVATION_SERVICE_URL: ' ', VITE_FOOTPRINT_SERVICE_URL: '' }), { elevation: false, footprints: false });
});

test('configuredContextServices distinguishes optional operator relays from browser-direct and planetary-computer', () => {
  assert.deepEqual(
    configuredContextServices({ VITE_ELEVATION_SERVICE_URL: 'planetary-computer' }),
    { elevation: false, footprints: false },
  );
  assert.deepEqual(
    configuredContextServices({ VITE_ELEVATION_SERVICE_URL: '/api/context/elevation' }),
    { elevation: true, footprints: false },
  );
  assert.deepEqual(
    configuredContextServices({ VITE_FOOTPRINT_SERVICE_URL: '/api/context/footprints' }),
    { elevation: false, footprints: true },
  );
  assert.equal(elevationServiceMode({}), 'browser-direct');
  assert.equal(elevationServiceMode({ VITE_ELEVATION_SERVICE_URL: 'planetary-computer' }), 'planetary-computer');
  assert.equal(elevationServiceMode({ VITE_ELEVATION_SERVICE_URL: '/api/context/elevation' }), 'service');
  assert.equal(footprintServiceMode({}), 'browser-direct');
  assert.equal(footprintServiceMode({ VITE_FOOTPRINT_SERVICE_URL: '/api/context/footprints' }), 'service');
  assert.deepEqual(footprintGroundPolicy('estimated', {}), {
    mode: 'estimated',
    serviceMode: 'browser-direct',
    requiresLoadedGroundGrid: false,
    resolvesGroundDirectly: true,
    approximatePreview: true,
    suppresses3dWithoutGround: true,
  });
  assert.deepEqual(footprintGroundPolicy('planar', {}), {
    mode: 'planar',
    serviceMode: 'browser-direct',
    requiresLoadedGroundGrid: false,
    resolvesGroundDirectly: false,
    approximatePreview: true,
    suppresses3dWithoutGround: false,
  });
  assert.deepEqual(footprintGroundPolicy('source-heights', { VITE_FOOTPRINT_SERVICE_URL: '/api/context/footprints' }), {
    mode: 'source-heights',
    serviceMode: 'service',
    requiresLoadedGroundGrid: true,
    resolvesGroundDirectly: false,
    approximatePreview: true,
    suppresses3dWithoutGround: true,
  });
});

test('Esri World Imagery outside Switzerland stays off unless explicitly confirmed', () => {
  assert.equal(worldwideImageryAllowed(undefined), false);
  assert.equal(worldwideImageryAllowed(''), false);
  assert.equal(worldwideImageryAllowed('true'), false);
  assert.equal(worldwideImageryAllowed('1'), false);
  assert.equal(worldwideImageryAllowed('confirmed'), true);
  assert.equal(worldwideImageryAllowed(' confirmed '), true);
});

test('a static deployment plans direct city sources and browser-direct global fallback', async () => {
  assert.deepEqual(await plannedDatasets([653_210, 6_862_010, 35], 'EPSG:2154', 'EPSG:5720'),
    ['terrain:ign-france-v1', 'buildings:ign-france-v1']);
  const global = await tokyo();
  assert.equal(global.length, 2);
  assert.match(global[0], /^terrain:/);
  assert.match(global[1], /^buildings:/);
});

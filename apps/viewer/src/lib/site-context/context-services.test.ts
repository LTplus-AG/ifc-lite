/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  configuredContextServices,
  elevationServiceMode,
  footprintGroundPolicy,
  footprintServiceMode,
  footprintsNeedGroundGrid,
  worldwideContextServices,
  worldwideImageryAllowed,
} from './context-services';

test('worldwide loaders are always offered in static builds without operator service URLs', () => {
  assert.deepEqual(worldwideContextServices(), { elevation: true, footprints: true });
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
  assert.equal(footprintsNeedGroundGrid({}), false);
  assert.equal(footprintsNeedGroundGrid({ VITE_FOOTPRINT_SERVICE_URL: '/api/context/footprints' }), true);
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

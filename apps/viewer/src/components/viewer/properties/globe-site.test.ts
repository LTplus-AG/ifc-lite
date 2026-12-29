/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { reprojectToLatLon } from '@/lib/geo/reproject';
import { stubTerrainTiles } from '@/test/terrain-tiles';
import { projectSite, insideArea, type GlobeProject } from './globe-site';

let restoreTiles = () => {};
afterEach(() => restoreTiles());

it('#14151 projects the picked footprint centre, including shifted millimetre geometry, back to the pin', async () => {
  const project: GlobeProject = {
    modelId: 'tower', crs: { id: 2, name: 'EPSG:2154', mapUnitScale: 1 }, lengthUnitScale: 0.001,
    conversion: { id: 3, sourceCRS: 1, targetCRS: 2, eastings: 0, northings: 0, orthogonalHeight: 0,
      scale: 0.001, xAxisAbscissa: 1, xAxisOrdinate: 0 },
    coordinateInfo: {
      hasLargeCoordinates: true, lengthUnitScale: 0.001,
      originShift: { x: 700, y: 0, z: -450 }, wasmRtcOffset: { x: -200, y: 150, z: 0 },
      shiftedBounds: { min: { x: -10, y: -3, z: -10 }, max: { x: 10, y: 300, z: 10 } },
      originalBounds: { min: { x: 690, y: -3, z: -460 }, max: { x: 710, y: 300, z: -440 } },
    },
  };
  const target = { lat: 48.8584, lon: 2.2945 };
  restoreTiles = stubTerrainTiles(36).restore;
  const withoutLevels = await projectSite(target, project);
  assert.equal(withoutLevels?.draft.orthogonalHeight, 39, 'without levels the lowest geometry is anchored');
  const site = await projectSite(target, { ...project, storeyElevations: new Map([[1, -3], [2, 0]]) });
  assert.ok(site);
  assert.equal(site.draft.orthogonalHeight, 36);
  const centre = await reprojectToLatLon(site.draft, project.crs, project.coordinateInfo, project.lengthUnitScale);
  assert.ok(centre);
  assert.ok(Math.abs(centre.lat - target.lat) < 1e-7);
  assert.ok(Math.abs(centre.lon - target.lon) < 1e-7);
});

it('#14151 permits both sides of a date-line CRS without placing outside it', () => {
  const area = { west: 176, east: -178, north: -12, south: -20, crossesAntimeridian: true };
  assert.ok(insideArea({ lat: -16, lon: 179 }, area));
  assert.ok(insideArea({ lat: -16, lon: -179 }, area));
  assert.ok(!insideArea({ lat: -16, lon: 0 }, area));
});

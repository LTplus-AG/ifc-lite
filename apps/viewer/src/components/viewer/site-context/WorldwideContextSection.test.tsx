/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { WorldwideContextServices } from '@/lib/site-context/context-services';
import { siteContextSpatialReference } from '@/lib/site-context/site-context-model';
import {
  clearWorldwideContextPlanCache,
  getWorldwideContextPlanSnapshot,
  subscribeWorldwideContextPlan,
} from '@/lib/site-context/worldwide-context-plan';
import { useViewerStore } from '@/store';
import { fixtureModel } from '@/test/store-fixture';
import { WorldwideContextSection } from './WorldwideContextSection';

const MODEL = 'tokyo';
const TERRAIN = 'Load global terrain';
const FOOTPRINTS = 'Load building footprints';

const render = (services?: WorldwideContextServices) => renderToStaticMarkup(
  createElement(WorldwideContextSection, { modelId: MODEL, addModel: async () => {}, ...(services ? { services } : {}) }),
);

before(async () => {
  const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } };
  useViewerStore.setState({
    models: new Map([[MODEL, {
      ...fixtureModel(MODEL),
      spatialReference: siteContextSpatialReference(
        { origin: [388_000, 3_950_000, 0], crs: 'EPSG:32654', verticalCrs: 'EPSG:3855' }, 'terrain', false),
      geometryResult: {
        meshes: [], totalTriangles: 0, totalVertices: 0,
        coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: box, shiftedBounds: box, hasLargeCoordinates: false },
      },
    }]]),
  });
  await new Promise<void>((resolve) => { subscribeWorldwideContextPlan(MODEL, 500, resolve); });
  assert.ok(getWorldwideContextPlanSnapshot(MODEL, 500), 'the fixture must resolve a worldwide plan');
});

after(() => {
  clearWorldwideContextPlanCache();
  useViewerStore.setState({ models: new Map() });
});

test('the public site offers both loaders without any operator context service', () => {
  const html = render();
  assert.match(html, /worldwide-context-section/);
  assert.match(html, /EPSG:32654/);
  assert.match(html, new RegExp(TERRAIN));
  assert.match(html, new RegExp(FOOTPRINTS));
  assert.match(html, /Planned sources/);
  assert.doesNotMatch(html, /Requires configured context services/);
});

test('a host can offer one loader without the other', () => {
  const terrain = render({ elevation: true, footprints: false });
  assert.match(terrain, new RegExp(TERRAIN));
  assert.doesNotMatch(terrain, new RegExp(FOOTPRINTS));
  const footprints = render({ elevation: false, footprints: true });
  assert.match(footprints, new RegExp(FOOTPRINTS));
  assert.doesNotMatch(footprints, new RegExp(TERRAIN));
});

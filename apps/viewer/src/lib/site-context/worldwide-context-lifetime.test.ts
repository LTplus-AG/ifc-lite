/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Worldwide surroundings leave the scene when the project's georeference changes. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { spatialReferenceFromIfc } from '@/lib/geo/ifc-spatial-reference';
import { useViewerStore } from '@/store';
import type { GeorefMutationData } from '@/store/slices/mutationSlice.types';
import { fixtureModel } from '@/test/store-fixture';
import { arriveInScene } from '@/test/site-context-scene';
import { watchWorldwideContextPlacement, worldwideAnchorDeclaration } from './worldwide-context-lifetime';

const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } };
const coordinateInfo: CoordinateInfo = { shiftedBounds: bounds, originalBounds: bounds, originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false };

const edit = async (modelId: string, georeference: GeorefMutationData) => {
  const { georefMutations } = useViewerStore.getState();
  useViewerStore.setState({ georefMutations: new Map(georefMutations).set(modelId, georeference) });
  await new Promise(resolve => setImmediate(resolve));
};

test('an edit of only the georeference removes the surroundings of a model with its own reference (#14487)', async t => {
  t.after(() => useViewerStore.setState(useViewerStore.getInitialState(), true));
  const project = {
    ...fixtureModel('project'),
    geometryResult: { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo },
    spatialReference: spatialReferenceFromIfc({
      coordinateInfo, lengthUnitScale: 1, projectedCRS: { id: 3, name: 'EPSG:25833', mapUnitScale: 1, verticalDatum: 'DHHN2016' },
      mapConversion: { id: 1, sourceCRS: 2, targetCRS: 3, eastings: 391730, northings: 5819960, orthogonalHeight: 35 },
    }),
  };
  useViewerStore.setState({ models: new Map([['project', project]]) });
  const declaration = worldwideAnchorDeclaration('project');
  assert.ok(declaration);
  const run = new AbortController();
  arriveInScene('surroundings', 'buildings', {
    run, anchorModelId: 'project', isCurrent: () => true, wholeCategory: true,
    worldwideAnchor: { modelId: 'project', declaration, radius: 100, bounds: [2.36, 48.85, 2.37, 48.86], approximate: false },
  });
  watchWorldwideContextPlacement();

  await edit('neighbour', { mapConversion: { eastings: 1 } });
  assert.ok(useViewerStore.getState().models.has('surroundings'), 'another model’s georeference does not matter');

  await edit('project', { mapConversion: { eastings: 392730 } });
  assert.equal(useViewerStore.getState().models.has('surroundings'), false);
  assert.ok(useViewerStore.getState().models.has('project'));
});

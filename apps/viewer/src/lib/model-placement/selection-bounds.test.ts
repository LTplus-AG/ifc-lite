/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { useViewerStore } from '@/store';
import { setOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import { hiddenModelIds } from '@/lib/visibility/visible-bounds';
import { emptyPlacementState, importPlacements } from './state';
import { createPlacedEntityBoundsLookup, placedBoundsExcludingTypes } from './selection-bounds';

it('frames a flat element beyond the source-coordinate corruption threshold (#4226)', () => {
  useViewerStore.setState({ ...fixtureModels(fixtureModel('m', { entities: [{ expressId: 1, type: 'IfcWall' }] })),
    modelPlacement: importPlacements(emptyPlacementState(), new Map([['m', { translation: [10_000_000, 20, 30], locked: false }]])) });
  const bounds = createPlacedEntityBoundsLookup([{ expressId: 1, origin: [1, 2, 3],
    positions: new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0]), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1] }])(1);
  assert.ok(bounds);
  assert.deepEqual(bounds, { min: { x: 10_000_001, y: 32, z: -17 }, max: { x: 10_000_003, y: 34, z: -17 } });
});

it('frames the placed building shell while excluding the site extent (#4226)', () => {
  useViewerStore.setState({ ...fixtureModels(fixtureModel('m', { entities: [{ expressId: 1, type: 'IfcWall' }, { expressId: 2, type: 'IfcSite' }] })),
    modelPlacement: importPlacements(emptyPlacementState(), new Map([['m', { translation: [100_000, 0, 100], locked: false }]])) });
  const wall = { expressId: 1, ifcType: 'IfcWall', positions: new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0]),
    normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1] as [number, number, number, number] };
  const site = { ...wall, expressId: 2, ifcType: 'IfcSite', origin: [500, 0, 0] as [number, number, number] };
  assert.deepEqual(placedBoundsExcludingTypes([wall, site], new Set(['IfcSite'])),
    { min: { x: 100_000, y: 100, z: 0 }, max: { x: 100_002, y: 102, z: 0 } });
});

it('#12980 frames cached elements and excludes the site, spaces, and hidden IDs without reading triangles', t => {
  const before = useViewerStore.getState();
  t.after(() => useViewerStore.setState(before, true));
  const model = fixtureModel('m', { idOffset: 1_000_000, entities: [
    { expressId: 1, type: 'IfcWall' }, { expressId: 2, type: 'IfcSite' },
    { expressId: 3, type: 'IfcSpace' }, { expressId: 4, type: 'IfcDoor' },
  ] });
  const store = model.ifcDataStore!;
  const shiftedBounds = { min: { x: 1, y: 2, z: 3 }, max: { x: 3, y: 4, z: 3 } };
  const coordinateInfo = {
    shiftedBounds, originalBounds: shiftedBounds, hasLargeCoordinates: true,
    originShift: { x: 100, y: 0, z: 200 }, wasmRtcOffset: { x: 900, y: 1700, z: 3000 },
  };
  setOpfsAnalysisBacking(store, {
    flatEvidence: [
      { expressId: 1, geometryAabb: { min: [1001, 3002, -1497], max: [1003, 3004, -1497] } },
      { expressId: 2, geometryAabb: { min: [500, 2700, -1600], max: [1500, 3010, -1400] } },
      { expressId: 3, geometryAabb: { min: [998, 3000, -1499], max: [1008, 3008, -1492] } },
      { expressId: 4, geometryAabb: { min: [1010, 3002, -1497], max: [1012, 3004, -1497] } },
    ],
    readMeshes: async () => assert.fail('framing does not read triangles'),
  });
  useViewerStore.setState({
    ...fixtureModels({ ...model, geometryResult: { meshes: [], coordinateInfo, totalVertices: 3, totalTriangles: 1 } }),
    modelPlacement: importPlacements(emptyPlacementState(), new Map([['m', { translation: [10, 20, 30], locked: false }]])),
  });
  const wall = { min: { x: 11, y: 32, z: -17 }, max: { x: 13, y: 34, z: -17 } };
  const lookup = createPlacedEntityBoundsLookup([]);
  assert.deepEqual(lookup(1_000_001), wall);
  assert.equal(lookup(1_000_005), null);
  assert.deepEqual(placedBoundsExcludingTypes(null, new Set(['IfcSite', 'IfcSpace']), new Set([1_000_004])), wall);
});

it('excludes distant resident and cached walls in a hidden model from building extent (#13182, #12980)', t => {
  const before = useViewerStore.getState();
  t.after(() => useViewerStore.setState(before, true));
  const hiddenModel = {
    ...fixtureModel('hidden-flat', { idOffset: 0, entities: [{ expressId: 1, type: 'IfcWall' }] }),
    visible: false,
    maxExpressId: 10,
  };
  const shownGpuModel = {
    ...fixtureModel('shown-gpu', { idOffset: 100, entities: [{ expressId: 1, type: 'IfcWall' }] }),
    visible: true,
    maxExpressId: 10,
  };
  useViewerStore.setState({
    ...fixtureModels(hiddenModel, shownGpuModel),
    modelPlacement: emptyPlacementState(),
  });
  const distantHiddenWall = {
    expressId: 1, ifcType: 'IfcWall', origin: [5000, 0, 0] as [number, number, number],
    positions: new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0]),
    normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1] as [number, number, number, number],
  };
  const inHidden = hiddenModelIds(useViewerStore.getState().models.values());
  assert.ok(inHidden);
  setOpfsAnalysisBacking(hiddenModel.ifcDataStore!, {
    flatEvidence: [{ expressId: 1, geometryAabb: { min: [5000, 0, 0], max: [5002, 2, 0] } }],
    readMeshes: async () => assert.fail('framing does not read triangles'),
  });
  // Hidden flat bounds must contribute nothing, including when only their cache evidence remains.
  assert.equal(placedBoundsExcludingTypes([distantHiddenWall], new Set(['IfcSite', 'IfcSpace']), undefined, inHidden), null);
  assert.equal(placedBoundsExcludingTypes(null, new Set(['IfcSite', 'IfcSpace']), undefined, inHidden), null);
  // Shown flat walls still contribute their bounds alongside the same filter.
  const shownWall = { ...distantHiddenWall, expressId: 101, origin: [0, 0, 0] as [number, number, number] };
  assert.deepEqual(
    placedBoundsExcludingTypes([distantHiddenWall, shownWall], new Set(['IfcSite', 'IfcSpace']), undefined, inHidden),
    { min: { x: 0, y: 0, z: 0 }, max: { x: 2, y: 2, z: 0 } },
  );
});

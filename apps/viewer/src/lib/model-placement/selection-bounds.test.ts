/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { IfcParser } from '@ifc-lite/parser';
import { decodeOpfsMeta, encodeOpfsMeta } from '@/services/opfs-cache/opfs-meta-codec';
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

it('#12980 frames a GPU-only reopen without precomputed wall bounds or triangle reads', async t => {
  const before = useViewerStore.getState();
  t.after(() => useViewerStore.setState(before, true));
  const source = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('0aaaaaaaaaaaaaaaaaaaaa',$,'Wall',$,$,$,$,$,.STANDARD.);
#2=IFCSITE('0bbbbbbbbbbbbbbbbbbbbb',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#3=IFCSPACE('0ccccccccccccccccccccc',$,'Space',$,$,$,$,$,.ELEMENT.,.INTERNAL.,$);
#4=IFCDOOR('0ddddddddddddddddddddd',$,'Door',$,$,$,$,$,2.,1.,.DOOR.,.SINGLE_SWING_LEFT.,$);
ENDSEC;
END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer, { disableWorkerScan: true });
  const model = { ...fixtureModel('m', { idOffset: 1_000_000 }), ifcDataStore: store, maxExpressId: 4 };
  const shiftedBounds = { min: { x: 1, y: 2, z: 3 }, max: { x: 3, y: 4, z: 3 } };
  const coordinateInfo = {
    shiftedBounds, originalBounds: shiftedBounds, hasLargeCoordinates: true,
    originShift: { x: 100, y: 0, z: 200 }, wasmRtcOffset: { x: 900, y: 1700, z: 3000 },
  };
  const piece: MeshData = {
    expressId: 1, ifcType: 'IfcWall', origin: [1, 2, 3], positions: Float32Array.of(0, 0, 0, 2, 0, 0, 0, 2, 0),
    normals: new Float32Array(9), indices: Uint32Array.of(0, 1, 2), color: [1, 1, 1, 1],
  };
  const meshes: MeshData[] = [
    piece,
    { ...piece, expressId: 2, ifcType: 'IfcSite', origin: [800, 0, 0] },
    { ...piece, expressId: 3, ifcType: 'IfcSpace', origin: [50, 0, 0] },
    { ...piece, expressId: 4, ifcType: 'IfcDoor', origin: [10, 0, 0] },
  ];
  const summary = { coordinateInfo, meshCount: meshes.length, totalVertices: 12, totalTriangles: 4, maxExpressId: 4 };
  const original = { ...model, geometryResult: { ...summary, meshes } };
  useViewerStore.setState({
    ...fixtureModels(original),
    modelPlacement: importPlacements(emptyPlacementState(), new Map([['m', { translation: [10, 20, 30], locked: false }]])),
  });
  const excluded = new Set(['IfcSite', 'IfcSpace']);
  const hidden = new Set([1_000_004]);
  const coldBounds = placedBoundsExcludingTypes(meshes.map((mesh, i) => ({ ...mesh, expressId: 1_000_001 + i })), excluded, hidden);
  const meta = encodeOpfsMeta(store, summary, { analysis: { meshes, instanced: {} } });
  const decoded = decodeOpfsMeta(meta, store.source, () => undefined, true);
  assert.ok(decoded?.analysis);
  const reopened = { ...original, ifcDataStore: decoded.dataStore, geometryResult: { ...summary, meshes: [] } };
  setOpfsAnalysisBacking(decoded.dataStore, {
    flatEvidence: decoded.analysis.flat,
    readMeshes: async () => assert.fail('framing does not read triangles'),
  });
  useViewerStore.setState(fixtureModels(reopened));
  const wall = { min: { x: 11, y: 32, z: -17 }, max: { x: 13, y: 34, z: -17 } };
  const lookup = createPlacedEntityBoundsLookup([]);
  assert.deepEqual(lookup(1_000_001), wall);
  assert.equal(lookup(1_000_005), null);
  assert.deepEqual(coldBounds, wall);
  assert.deepEqual(placedBoundsExcludingTypes(null, excluded, hidden), coldBounds);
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

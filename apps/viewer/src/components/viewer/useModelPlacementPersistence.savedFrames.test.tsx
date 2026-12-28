/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14889: places that were saved before pivots were converted between frames are read exactly as they are, when their
 * model stands in the frame they were saved for. The records are written out here as the released viewers wrote them, and
 * as they are written now, with the offset of that frame. A released viewer reads both the same way: this file passes there.
 */

import '@/test/setup-dom.js';
import '@/test/placement-locks.js';
import assert from 'node:assert/strict';
import { after, afterEach, before, it } from 'node:test';
import { act } from 'react';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import { IfcParser } from '@ifc-lite/parser';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake';
import { parsePlacementManifest } from '@/lib/model-placement/manifest';
import { placementFrameKey } from '@/lib/model-placement/persistence';
import { emptyPlacementState } from '@/lib/model-placement/state';
import { useViewerStore, type FederatedModel } from '@/store';
import { getToasts } from '@/components/ui/toast-store';
import { cleanup, render } from '@/test/render';
import { fixtureModel } from '@/test/store-fixture';
import { useModelPlacementPersistence } from './useModelPlacementPersistence';
import { subscribeModelRotationSync } from './useModelRotationSync';

const PREFIX = 'ifc-lite:placements:v1:';
const RTC = { x: 2_600_000.123, y: 1_200_000.456, z: 431.7 }, ZERO = { x: 0, y: 0, z: 0 };
const BOX = { min: ZERO, max: { x: 1, y: 1, z: 1 } };
const PLACE = { translation: [0.1, -7.3, 0.7], rotation: { angle: 0.4, pivot: [4.1, 0.3, 0.2] }, locked: true };

const state = () => useViewerStore.getState();
const entry = (id: string, place: object = { translation: [0, 0, 0], locked: false }) => ({ instanceId: `earlier-${id}`, sourceContentHash: id, ...place });
const record = (frameKey: string, ...models: object[]) => JSON.stringify({ version: 1, units: 'm', axes: 'engineering-z-up', frameKey, models });

async function model(id: string, loadedAt: number, frame: Partial<CoordinateInfo>, georeferenced = false): Promise<FederatedModel> {
  const text = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#10),#20);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,$,$);
#20=IFCUNITASSIGNMENT((#21));
#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#30=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#21);
#31=IFCMAPCONVERSION(#10,#30,2600000.,1200000.,400.,1.,0.);
ENDSEC;
END-ISO-10303-21;
`;
  const base = fixtureModel(id);
  return { ...base, loadedAt, loadState: 'complete', sourceContentHash: id, idOffset: loadedAt * 100, maxExpressId: 9,
    ifcDataStore: georeferenced ? await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true }) : base.ifcDataStore,
    geometryResult: { totalTriangles: 1, totalVertices: 3,
      meshes: [{ expressId: loadedAt * 100 + 1, positions: new Float32Array([0, 0, 0, 3, 0, 0, 3, 2, -1]), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1], origin: [4, 1, -2] } as MeshData],
      coordinateInfo: { originShift: ZERO, originalBounds: BOX, shiftedBounds: BOX, hasLargeCoordinates: true, ...frame } as CoordinateInfo } };
}
function Harness() { useModelPlacementPersistence(); return null; }
let unsubscribe = () => {};
before(() => { unsubscribe = subscribeModelRotationSync(); });
after(() => { unsubscribe(); });
afterEach(() => { cleanup(); localStorage.clear(); });

function open(models: FederatedModel[]) {
  cleanup();
  state().clearAllModels();
  modelRotationBaker.clear();
  useViewerStore.setState({ modelPlacement: emptyPlacementState() });
  render(<Harness />);
  for (const one of models) act(() => state().addModel(one));
}
const drawn = (id: string) => { const [mesh] = state().models.get(id)?.geometryResult?.meshes ?? []; return [[...mesh.positions], mesh.origin]; };

const RTC_TEXT = '"rtc":{"x":2600000.123,"y":1200000.456,"z":431.7}';
const FRAMES: Array<[name: string, key: string, written: string, georeferenced: boolean, frame: Partial<CoordinateInfo>]> = [];
const LOCAL = 'local-engineering:m:z-up', LOCAL_RTC = `{"base":"local-engineering:m:z-up",${RTC_TEXT}}`;
FRAMES.push(['near the origin', LOCAL, LOCAL, false, {}], ['far from the origin', LOCAL_RTC, LOCAL_RTC, false, { wasmRtcOffset: RTC }]);
const MAPPED = `{"spatialReference":{"source":{"axes":["east","up","south"],"horizontalUnitToMetres":1,"verticalUnitToMetres":1},"horizontal":"EPSG:2056","localToProjected":{"kind":"local-projected-affine","eastings":0,"northings":0,"orthogonalHeight":400,"xAxisAbscissa":1,"xAxisOrdinate":0,"scaleX":1,"scaleY":1,"scaleZ":1}},"originShift":{"x":0,"y":0,"z":0},"rotation":0.5,${RTC_TEXT}}`;
const MAPPED_1_47 = `{"crs":{"name":"EPSG:2056","mapUnitScale":1},"conversion":{"eastings":2600000,"northings":1200000,"orthogonalHeight":400,"xAxisAbscissa":1,"xAxisOrdinate":0},"lengthUnitScale":1,"originShift":{"x":0,"y":0,"z":0},${RTC_TEXT},"rotation":0.5}`;
const ROTATED = { wasmRtcOffset: RTC, buildingRotation: 0.5 };
FRAMES.push(['with a map reference', MAPPED, MAPPED, true, ROTATED], ['with a map reference, saved by viewer 1.47', MAPPED, MAPPED_1_47, true, ROTATED]);

for (const [name, key, written, georeferenced, frame] of FRAMES) for (const beside of [false, true]) for (const offset of [false, true]) {
  it(`#14889 a place saved for the frame its model stands in is read as it is: ${name}${beside ? ', beside another model' : ''}${offset ? ', saved with its offset' : ''}`, async () => {
    // The first one gives the workspace its frame; the turned one stands in the same frame.
    const models = async () => beside ? [await model('other', 1, frame, georeferenced), await model('house', 2, frame)] : [await model('house', 1, frame, georeferenced)];
    const text = record(written, ...(beside ? [entry('other')] : []), entry('house', offset ? { ...PLACE, pivotOffset: frame.wasmRtcOffset ? [RTC.x, RTC.y, RTC.z] : [0, 0, 0] } : PLACE));
    open(await models());
    assert.equal(placementFrameKey(state()), key);
    const plain = drawn('house');
    await act(async () => { await state().importModelPlacements({ ...parsePlacementManifest(text), frameKey: key }); });
    const expected = drawn('house');
    assert.notDeepEqual(expected, plain);

    localStorage.clear();
    localStorage.setItem(PREFIX + written, text);
    open(await models());
    assert.deepEqual(state().modelPlacement.placements.get('house'), PLACE);
    assert.deepEqual(drawn('house'), expected);
    assert.equal(localStorage.getItem(PREFIX + written), text, 'reading it changes nothing');

    act(() => { state().setModelPositionLocked('house', false); }); // saves the workspace
    const saved = parsePlacementManifest(localStorage.getItem(PREFIX + key) ?? '').models.find((one) => one.sourceContentHash === 'house');
    assert.deepEqual([saved?.translation, saved?.rotation, saved?.locked], [PLACE.translation, PLACE.rotation, false]);
  });
}

function discardSavedPositions() {
  const action = getToasts().find(item => item.key === 'placement-recovery')?.action;
  assert.ok(action && !Array.isArray(action));
  act(() => action.onClick());
}

it('#15032 discarding a current record cannot resurrect its 1.47 predecessor', async () => {
  const legacy = record(MAPPED_1_47, entry('house', PLACE));
  localStorage.setItem(PREFIX + MAPPED_1_47, legacy);
  localStorage.setItem(PREFIX + MAPPED, '{broken');
  open([await model('house', 1, ROTATED, true)]);
  discardSavedPositions();
  assert.equal(localStorage.getItem(PREFIX + MAPPED_1_47), legacy);
  open([await model('house', 1, ROTATED, true)]);
  assert.equal(state().modelPlacement.placements.has('house'), false);
});

it('#15032 discarding a broken 1.47 record removes that key', async () => {
  localStorage.setItem(PREFIX + MAPPED_1_47, '{broken');
  open([await model('house', 1, ROTATED, true)]);
  discardSavedPositions();
  assert.equal(localStorage.getItem(PREFIX + MAPPED_1_47), null);
  assert.equal(localStorage.getItem(PREFIX + MAPPED), null);
});

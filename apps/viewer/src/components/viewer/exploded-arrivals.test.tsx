/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act, useMemo, useRef, useState } from 'react';
import type { CoordinateInfo, MeshData, PointCloudAsset } from '@ifc-lite/geometry';
import type { ProjectedCRS } from '@ifc-lite/parser';
import type { Renderer } from '@ifc-lite/renderer';
import { Camera } from '../../../../../packages/renderer/src/camera.js';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene.js';
import { cleanup, render, settle } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { FIXTURE_WALL_B, parseFixtureModel } from '@/components/viewer/anonymized-export/anonymized-export-fixture.test-support';
import { useIfcFederation } from '@/hooks/useIfcFederation';
import { configureCrsLoaders } from '@ifc-lite/geo';
import { restartCrsNetwork } from '@/lib/geo/crs-network';
import { deferred } from '@/test/race.js';
import { spatialReferenceFromIfc } from '@/lib/geo/ifc-spatial-reference';
import { useSceneLevelY } from '@/hooks/useSceneLevelY';
import { useLevelDisplayEffect } from '@/hooks/useLevelDisplayEffect';
import { gatherClashElements } from '@/lib/clash/gather-elements';
import { geometryWithAppearance } from '@/lib/appearance/command-geometry';
import { buildShardBytes } from '@/test/instanced-shard-fixture';
import { enqueueInstancedShards, instancedShardGeneration } from '@/store/instancedShardQueue';
import { exportGlbFromGeometry, type GlbProcessor } from '@/lib/export/glb';
import { captureRotationBaseline } from '@/lib/model-placement/rotation-baseline';
import { applyModelRotation } from '@/lib/model-placement/rotation-geometry';
import { capturePreAlignment, restorePreAlignment } from '@/hooks/ingest/federationPreAlignment';
import { restoreStashedEntityMesh, stashAndPruneEntityMesh } from '@/store/slices/mutation-mesh-stash';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { useViewerStore } from '@/store';
import { useFederatedGeometry } from './useFederatedGeometry.js';
import { useFilteredGeometry } from './useFilteredGeometry.js';
import { DEFAULT_STREAMING_BOUNDS } from './sceneSnapshotOwnership.js';
import { subscribeModelRotationSync } from './useModelRotationSync.js';
import { useGeometryStreaming } from './useGeometryStreaming.js';

const zero = { x: 0, y: 0, z: 0 }, one = { x: 1, y: 1, z: 1 };
const coordinateInfo: CoordinateInfo = { originShift: zero, originalBounds: { min: zero, max: one }, shiftedBounds: { min: zero, max: one }, hasLargeCoordinates: false };
const triangle = (expressId: number): MeshData => ({ expressId, ifcType: 'IfcWall', positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1] });
const height = (mesh: MeshData) => mesh.positions[1] + (mesh.origin?.[1] ?? 0);

afterEach(() => { cleanup(); useViewerStore.getState().clearAllModels(); });

async function mount(wall = triangle(FIXTURE_WALL_B)) {
  const native = appearanceInstanceScene([]), camera = new Camera();
  let device: typeof native.device | null = native.device;
  const renderer = { getScene: () => native.scene, getGPUDevice: () => device, getPipeline: () => native.pipeline, getCamera: () => camera,
    getCanvas: () => ({ clientWidth: 800, clientHeight: 600 }), clearCaches() {}, requestRender() {} } as unknown as Renderer;
  const store = await parseFixtureModel();
  const meshes = [wall];
  const model = { ...fixtureModel('m', { idOffset: 0 }), ifcDataStore: store, maxExpressId: 88,
    geometryResult: { meshes, totalTriangles: 1, totalVertices: 3, coordinateInfo } };
  const other = { ...model, id: 'other', idOffset: 1000, ifcDataStore: await parseFixtureModel(), geometryResult: { ...model.geometryResult, meshes: [triangle(1000 + FIXTURE_WALL_B)] } };
  useViewerStore.setState({ ...fixtureModels(other, model), geometryResult: null, mutationViews: new Map(), mutationVersion: 0, levelDisplayMode: 'stacked', explodedGap: 5,
    appliedStoreyOffsets: new Map(), appliedEntityLevelOffsets: new Map(), pendingMeshTranslations: null, pendingMeshRotations: null, pendingMeshEdits: null, pendingMeshRemovals: null });
  await settle();
  let recover: (next: (n: number) => number) => void = () => {};
  function Viewport() {
    const [gpuRecoveryEpoch, setEpoch] = useState(0);
    recover = setEpoch;
    const s = useViewerStore();
    const indices = useMemo(() => new Map(modelIndices(s.models)), [s.models]);
    // The two hooks between the store and the upload, as in ViewportContainer.
    const merged = useFederatedGeometry(s.models, s.geometryResult, indices, s.geometryContentVersion);
    const { sceneGeometry: geometry, geometryVersion, geometryReplacementVersion } = useFilteredGeometry(merged, s.geometryContentVersion, s.typeVisibility, 'model');
    const currentLevelY = useSceneLevelY();
    useGeometryStreaming({
      rendererRef: useRef<Renderer | null>(renderer), geometryKernel: 'exact', geometry, geometryVersion, geometryReplacementVersion, modelIdToIndex: indices, geometryContentVersion: s.geometryContentVersion,
      appearanceSourceGeometry: geometry ?? [], coordinateInfo, isInitialized: true, gpuRecoveryEpoch, isStreaming: false,
      geometryBoundsRef: useRef({ ...DEFAULT_STREAMING_BOUNDS }), clearColorRef: useRef<[number, number, number, number]>([0, 0, 0, 1]), currentLevelY,
      pendingMeshColorUpdates: null, pendingColorUpdates: null, pendingMeshRemovals: s.pendingMeshRemovals,
      pendingMeshTranslations: s.pendingMeshTranslations, pendingMeshRotations: s.pendingMeshRotations,
      clearPendingMeshColorUpdates() {}, clearPendingColorUpdates() {}, clearPendingMeshRemovals: s.clearPendingMeshRemovals, pruneGeometryMeshes: s.pruneGeometryMeshes,
      clearPendingMeshTranslations: s.clearPendingMeshTranslations, clearPendingMeshRotations: s.clearPendingMeshRotations,
    });
    return null;
  }
  // As in the app: the container queues the lifts, the viewport inside it drains them.
  function Container() { useLevelDisplayEffect(); return <Viewport />; }
  render(<Container />);
  await settle();
  const show = async (mode: 'stacked' | 'exploded') => { act(() => useViewerStore.setState({ levelDisplayMode: mode })); await settle(); };
  const connect = async (on: boolean) => { device = on ? native.device : null; act(() => recover((n) => n + 1)); await settle(); };
  /** Heights of an element: on screen, in the store's list, and as clash detection and the glTF export get them. */
  const at = async (id = FIXTURE_WALL_B, model = 'm') => {
    const { geometryResult } = useViewerStore.getState().models.get(model)!;
    const only = (meshes: readonly MeshData[]) => meshes.filter((m) => m.expressId === id).map(height);
    let exported: number[] = [];
    await exportGlbFromGeometry(geometryResult!, {}, () => ({ init: async () => {}, dispose() {},
      exportGlbFromMeshes: (meshes: MeshData[]) => { exported = only(meshes); return new Uint8Array(1); } }) as unknown as GlbProcessor);
    const { elements } = await gatherClashElements(new Set([model]));
    return { drawn: only(native.scene.getMeshDataPieces(id) ?? []), read: only(geometryResult!.meshes), exported,
      clash: elements.filter((e) => e.ref === state().toGlobalId(model, id % 1000)).map((e) => e.bounds.min[1]) };
  };
  const instanceAt = () => native.scene.getInstancedEntityBounds(FIXTURE_WALL_B)?.min.y;
  return { show, at, connect, instanceAt, renderer };
}

const LIFT = 2, WALL = FIXTURE_WALL_B, OTHER = 1000 + FIXTURE_WALL_B;
const state = () => useViewerStore.getState();
const H = (y: number, n = 1) => { const all: number[] = Array(n).fill(y); return { drawn: all, read: all, exported: all, clash: [y] }; }; // clash detection takes the parts as one element
const uploadAgain = () => useViewerStore.setState((s) => ({ geometryContentVersion: s.geometryContentVersion + 1 }));
const replace = () => state().replaceEntityMeshes('m', new Map([[WALL, [triangle(WALL)]]]));
const laterPart = () => state().appendGeometryBatch('m', [triangle(WALL)]);
const change = async (what: () => void) => { act(what); await settle(); };

/** What happens in Exploded, and how many meshes the wall has then. */
const CASES: Record<string, { what: () => void; parts?: number }> = {
  'nothing else happens': { what: () => {} },
  'an edit replaces the shape': { what: replace },
  'a later part of the element arrives': { what: laterPart, parts: 2 },
  'another model is hidden': { what: () => state().setModelVisibility('other', false) },
  'another model is closed': { what: () => state().removeModel('other') },
  'the geometry is uploaded again': { what: uploadAgain },
};
for (const [title, { what, parts = 1 }] of Object.entries(CASES)) {
  it(`${title} in Exploded: one height, on screen and read, also after switching twice more`, async () => {
    const h = await mount();
    assert.deepEqual(await h.at(), H(0), 'setup: Stacked');
    await h.show('exploded');
    assert.deepEqual(await h.at(), H(LIFT), 'setup: Exploded');
    await change(what);
    const seen = [await h.at()];
    for (const mode of ['stacked', 'exploded', 'stacked'] as const) { await h.show(mode); seen.push(await h.at()); }
    assert.deepEqual(seen, [H(LIFT, parts), H(0, parts), H(LIFT, parts), H(0, parts)]);
  });

  it(`${title} in the same step as the switch: the waiting move counts once`, async () => {
    const h = await mount(), seen = [];
    await change(() => { useViewerStore.setState({ levelDisplayMode: 'exploded' }); what(); });
    seen.push(await h.at());
    await change(() => { useViewerStore.setState({ levelDisplayMode: 'stacked' }); uploadAgain(); });
    seen.push(await h.at());
    assert.deepEqual(seen, [H(LIFT, parts), H(0, parts)]);
  });
}

it('a storey switch while there is no graphics device: lifted once when it is back', async () => {
  const h = await mount();
  await h.connect(false);
  await h.show('exploded');
  assert.deepEqual((await h.at()).read, [0], 'setup: the move waits');
  await change(uploadAgain);
  await h.connect(true);
  await change(uploadAgain);
  const exploded = await h.at();
  await h.show('stacked');
  assert.deepEqual([exploded, await h.at()], [H(LIFT), H(0)]);
});

it('a move by hand that cancels a waiting lift stays when the storeys go back', async () => {
  const h = await mount();
  await h.connect(false);
  await h.show('exploded');
  await change(() => state().setPendingMeshTranslations(new Map([[WALL, [0, -LIFT, 0]]])));
  await h.connect(true);
  const exploded = await h.at();
  await h.show('stacked');
  assert.deepEqual([exploded, await h.at()], [H(0), H(-LIFT)]);
});

it('a repeated shape that arrives while the storey move still waits is lifted once', async () => {
  const h = await mount();
  await h.connect(false);
  await h.show('exploded');
  enqueueInstancedShards('m', [buildShardBytes(WALL)], instancedShardGeneration());
  await h.connect(true);
  const exploded = h.instanceAt();
  await h.show('stacked');
  assert.deepEqual([exploded, h.instanceAt()], [LIFT, 0]);
});

it('a model that is hidden while the storeys move is read at the height it is shown at later', async () => {
  const h = await mount(), hide = (visible: boolean) => change(() => state().setModelVisibility('other', visible));
  await hide(false);
  await h.show('exploded');
  const hidden = await h.at(OTHER, 'other');
  await hide(true);
  const shown = await h.at(OTHER, 'other');
  await hide(false);
  await h.show('stacked');
  await hide(true);
  const back = await h.at(OTHER, 'other');
  assert.deepEqual([{ ...hidden, drawn: [] }, shown, back], [{ ...H(LIFT), drawn: [] }, H(LIFT), H(0)]);
});

const showOther = (visible: boolean) => change(() => state().setModelVisibility('other', visible));

it('#14952 a move and a turn that arrive while the model is hidden are read and shown', async () => {
  const h = await mount(), at = () => h.at(OTHER, 'other');
  const turn = { angle: Math.PI / 2, pivot: [3, 0, 1] as [number, number, number] };
  const vertices = (model: string) => Array.from(state().models.get(model)!.geometryResult!.meshes[0].positions, (v) => Math.round(v * 1000) / 1000 + 0);
  const edit = (ids: number[]) => change(() => {
    state().setPendingMeshTranslations(new Map(ids.map((id) => [id, [1, 0.5, 2]])));
    state().setPendingMeshRotations(new Map(ids.map((id) => [id, turn])));
  });
  await showOther(false);
  await edit([WALL, OTHER]); // `m` is drawn: the same edit must give the same place, once
  const hidden = await at();
  await showOther(true);
  assert.deepEqual([hidden, await at(), await h.at()], [{ ...H(0.5), drawn: [] }, H(0.5), H(0.5)]);
  assert.deepEqual(vertices('other'), vertices('m'));
});

it('#14952 a move by hand that cancels a waiting lift reaches a hidden model apart from the lift', async () => {
  const h = await mount(), at = () => h.at(OTHER, 'other');
  await showOther(false);
  await h.connect(false);
  await h.show('exploded');
  await change(() => state().setPendingMeshTranslations(new Map([[OTHER, [0, -LIFT, 0]]])));
  await h.connect(true);
  const hidden = await at();
  await showOther(true);
  const shown = await at();
  await h.show('stacked');
  assert.deepEqual([hidden, shown, await at()], [{ ...H(0), drawn: [] }, H(0), H(-LIFT)]);
});

it('#14952 a turn that is undone while the model is hidden leaves it at the height of its storey', async () => {
  const h = await mount(), unsubscribe = subscribeModelRotationSync();
  try {
    const turn = (angle: number) => change(() => state().setModelRotation(['other'], { angle, pivot: [0, 0, 0] }));
    await turn(Math.PI / 2);
    await showOther(false);
    await h.show('exploded');
    await turn(0);
    const hidden = await h.at(OTHER, 'other');
    await showOther(true);
    assert.deepEqual([hidden, await h.at(OTHER, 'other')], [{ ...H(LIFT), drawn: [] }, H(LIFT)]);
  } finally { unsubscribe(); }
});

it('an element of a hidden model that is meshed again is read at the height of the others', async () => {
  const h = await mount();
  await h.show('exploded');
  await change(() => state().setModelVisibility('other', false));
  await change(() => state().replaceEntityMeshes('other', new Map([[OTHER, [triangle(OTHER)]]])));
  const hidden = await h.at(OTHER, 'other');
  await change(() => state().setModelVisibility('other', true));
  assert.deepEqual([hidden, await h.at(OTHER, 'other')], [{ ...H(LIFT), drawn: [] }, H(LIFT)]);
});

for (const [from, to] of [['exploded', 'stacked'], ['stacked', 'exploded'], ['exploded', 'exploded']] as const) {
  it(`deleted in ${from}, brought back by undo in ${to}: at the height of ${to}`, async () => {
    const h = await mount(), { getState: get, setState: set } = useViewerStore;
    await h.show(from);
    await change(() => { assert.ok(stashAndPruneEntityMesh(get, set, 'm', WALL)); });
    await h.show(to);
    await change(() => restoreStashedEntityMesh(get, set, 'm', WALL));
    const there = await h.at();
    await h.show('stacked');
    assert.deepEqual([there, await h.at()], [H(to === 'exploded' ? LIFT : 0), H(0)]);
  });
}

for (const repeated of [false, true]) it(`a new appearance given in Exploded keeps ${repeated ? 'a repeated shape' : 'the element'} at its height`, async () => {
  const h = await mount();
  await h.show('exploded');
  await change(() => {
    // The preview draws private copies of the live shape.
    const parts = geometry().meshes.map((mesh) => ({ ...mesh, positions: mesh.positions.slice(), color: [1, 0, 0, 1] as MeshData['color'] }));
    // A repeated shape is not in the model's list until its appearance changes.
    if (repeated) useViewerStore.setState((s) => ({ models: new Map(s.models).set('m', { ...s.models.get('m')!, geometryResult: { ...geometry(), meshes: [] } }) }));
    const geometryResult = geometryWithAppearance('m', [{ globalId: WALL, modelIndex: 0, parts, materializedOriginals: repeated ? parts : undefined }], h.renderer);
    useViewerStore.setState((s) => ({ models: new Map(s.models).set('m', { ...s.models.get('m')!, geometryResult }) }));
    uploadAgain();
  });
  const exploded = await h.at();
  await h.show('stacked');
  assert.deepEqual([exploded, await h.at()], [H(LIFT), H(0)]);
});

it('a move by hand stays apart from the lift', async () => {
  const h = await mount(), byHand = (y: number) => change(() => state().setPendingMeshTranslations(new Map([[WALL, [0, y, 0]]])));
  await h.show('exploded');
  await byHand(0.5);
  await change(uploadAgain);
  const exploded = await h.at();
  await change(() => { useViewerStore.setState({ levelDisplayMode: 'stacked' }); state().setPendingMeshTranslations(new Map([[WALL, [0, 0.25, 0]]])); });
  const stacked = await h.at();
  await change(uploadAgain);
  assert.deepEqual([exploded, stacked, await h.at()], [H(LIFT + 0.5), H(0.75), H(0.75)]);
});

it('a move by hand goes neither through the meshes of the models nor through their lifts', async () => {
  const h = await mount(), { meshes } = state().models.get('other')!.geometryResult!;
  await h.show('exploded');
  let walks = 0;
  const count = (list: object, values: () => IterableIterator<unknown>) => Object.defineProperty(list, Symbol.iterator, { value: () => { walks++; return values(); } });
  const { offsets } = state().appliedEntityLevelOffsets.get('other')!;
  count(meshes, () => Array.prototype.values.call(meshes));
  count(offsets, () => offsets.entries());
  await change(() => state().setPendingMeshTranslations(new Map([[WALL, [0, 0.5, 0]]])));
  const byHand = walks;
  await h.show('stacked');
  assert.deepEqual([byHand, walks > 0], [0, true], 'the unrelated model is only walked for the level change (#14992)');
  assert.deepEqual(await h.at(), H(0.5), 'the owning model still received the manual translation');
});

const geometry = () => state().models.get('m')!.geometryResult!;
/** Arrays taken in one mode and put back in the other, as an alignment and a turn of the whole model do. */
const PUT_BACK: Record<string, () => () => void> = {
  'the pre-alignment copy': () => { const saved = capturePreAlignment(geometry()); return () => restorePreAlignment(geometry(), saved); },
  'the baseline of a turned model': () => {
    const saved = captureRotationBaseline(geometry());
    return () => applyModelRotation(geometry(), saved, { angle: Math.PI, pivot: [0, 0, 0] });
  },
};
for (const [what, take] of Object.entries(PUT_BACK)) for (const from of ['stacked', 'exploded'] as const) {
  it(`${what}, taken in ${from} and put back in the other mode, ends at the current height`, async () => {
    const h = await mount(), to = from === 'stacked' ? 'exploded' : 'stacked';
    await h.show(from);
    const putBack = take();
    await h.show(to);
    await change(() => { putBack(); uploadAgain(); });
    const there = await h.at();
    await h.show(from);
    const y = (mode: string) => H(mode === 'exploded' ? LIFT : 0);
    assert.deepEqual([there, await h.at()], [y(to), y(from)]);
  });
}

/** `EPSG:32633`, and one whose definition is downloaded first: aligning one to the other waits for it. */
const utm = (zone: 32 | 33) => spatialReferenceFromIfc({ lengthUnitScale: 1,
  mapConversion: { id: 1, sourceCRS: 2, targetCRS: 3, eastings: zone === 32 ? 500_000 : 300_000, northings: 5_000_000, orthogonalHeight: 0, scale: 1 },
  projectedCRS: { id: 4, name: zone === 32 ? 'EPSG:987654' : 'EPSG:32633', verticalDatum: 'EPSG:5729', mapUnitScale: 1 } as ProjectedCRS });
for (const cancelled of [false, true]) {
  it(`an alignment that fails${cancelled ? ', after the storeys moved during a first one that was cancelled' : ''} leaves the model at its height`, async (t) => {
    const h = await mount(), download = deferred();
    let asked = 0;
    restartCrsNetwork();
    const loaders = configureCrsLoaders({ gridFile: null, epsgDefinition: async () => {
      asked += 1; await download.promise;
      return '+proj=utm +zone=32 +datum=WGS84 +units=m +no_defs';
    } });
    t.after(() => configureCrsLoaders(loaders));
    let realign: () => Promise<unknown> = async () => {};
    function Realign() { realign = useIfcFederation(async () => {}).realignFederation; return null; }
    render(<Realign />);
    // A point far outside the zone cannot be reprojected.
    const pointClouds: PointCloudAsset[] = [{ expressId: 90, chunk: { pointCount: 1, positions: new Float32Array([3e8, 0, 0]), bbox: { min: [3e8, 0, 0], max: [3e8, 0, 0] } } }];
    await change(() => useViewerStore.setState((s) => ({ anchorModelIdOverride: 'other', models: new Map([...s.models].map(([id, model]) => [id, { ...model,
      spatialReference: utm(id === 'm' ? 32 : 33), geometryResult: { ...model.geometryResult!, ...(id === 'm' ? { pointClouds } : {}) } }])) })));
    if (!cancelled) await h.show('exploded');
    const first = realign();
    if (cancelled) {
      // The first one has copied the models and is preparing the projection when the storeys move.
      for (let i = 0; i < 50 && asked === 0; i++) await settle();
      assert.equal(asked, 1);
      assert.equal(state().models.get('m')!.federationAlignmentStatus, undefined, 'setup: still waiting');
      act(() => useViewerStore.setState({ levelDisplayMode: 'exploded' }));
    }
    download.resolve();
    await act(async () => { await Promise.all([first, ...(cancelled ? [realign()] : [])]); });
    await settle();
    assert.equal(state().models.get('m')!.federationAlignmentStatus, 'failed', 'setup');
    const exploded = await h.at();
    await h.show('stacked');
    assert.deepEqual([exploded, await h.at()], [H(LIFT), H(0)]);
  });
}

it('a mesh that carries two elements is never lifted, and nothing is taken off it later', async () => {
  const h = await mount({ ...triangle(WALL), entityIds: new Uint32Array([WALL, WALL, FIXTURE_WALL_B + 1]) }), seen = [];
  for (const mode of ['exploded', 'stacked'] as const) {
    await h.show(mode);
    await change(uploadAgain);
    seen.push((await h.at()).read);
  }
  assert.deepEqual(seen, [[0], [0]]);
});

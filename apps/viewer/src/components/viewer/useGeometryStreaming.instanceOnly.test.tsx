/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import { afterEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act, useRef, useState } from 'react';
import { decodeInstancedShard, type MeshData, type CoordinateInfo } from '@ifc-lite/geometry';
import { clearGlobalRefs, markGlobalRendererConfigured, setGlobalRendererRef } from '@/lib/renderer-ref.js';
import { configureCityBatching, resetCityBatching } from '../../utils/cityBatching.js';
import type { Renderer } from '@ifc-lite/renderer';
import { Camera } from '../../../../../packages/renderer/src/camera.js';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene.js';
import { buildShardBytes } from '@/test/instanced-shard-fixture.js';
import { flushPlacementGeometry } from '@/lib/model-placement/bounds-revision';
import { cleanup, render, advance } from '@/test/render.js';
import { clearDirectSnapshotOwner, lastFinalFitBounds, registerDirectSnapshotOwner } from './sceneSnapshotOwnership.js';
import { useGeometryStreaming } from './useGeometryStreaming.js';
import { enqueueInstancedShards, instancedShardGeneration } from '@/store/instancedShardQueue';

interface Input { coordinates?: CoordinateInfo; geometry: MeshData[] | null; source?: MeshData[]; shard?: ArrayBuffer; streaming: boolean; version?: number; modelCount?: number; present?: ReadonlySet<number> }
let update: (input: Input) => void;
const flat: MeshData = { expressId: 91, positions: Float32Array.of(20,0,0,21,0,0,20,1,0), normals: new Float32Array(9), indices: Uint32Array.of(0,1,2), color: [0.6,0.6,0.6,1] };
const box = { min: { x: 20, y: 0, z: 0 }, max: { x: 21, y: 1, z: 0 } };
const coordinateInfo: CoordinateInfo = { originalBounds: box, shiftedBounds: box, originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false };
function View({ renderer, geometryKernel, geometryBoundsRef }: {
  renderer: Renderer; geometryKernel: 'exact' | 'retained'; geometryBoundsRef: { current: typeof box };
}) {
  const [input, set] = useState<Input>({ geometry: null, streaming: false });
  update = (next) => { set(next); if (next.shard) enqueueInstancedShards('m', [next.shard], instancedShardGeneration()); };
  const rendererRef = useRef<Renderer | null>(renderer);
  const clearColorRef = useRef<[number, number, number, number]>([0,0,0,1]);
  useGeometryStreaming({ rendererRef, geometryKernel, geometry: input.geometry, geometryVersion: input.version, appearanceSourceGeometry: input.source ?? input.geometry ?? [],
    coordinateInfo: input.coordinates ?? coordinateInfo, isInitialized: true, isStreaming: input.streaming, geometryBoundsRef, clearColorRef,
    modelCount: input.modelCount, presentInstancedModelIndices: input.present,
    pendingMeshColorUpdates: null, pendingColorUpdates: null, pendingMeshRemovals: null,
    pendingMeshTranslations: null, pendingMeshRotations: null,
    clearPendingMeshColorUpdates() {}, clearPendingColorUpdates() {}, clearPendingMeshRemovals() {},
    pruneGeometryMeshes() {}, clearPendingMeshTranslations() {}, clearPendingMeshRotations() {} });
  return null;
}
function harness(geometryKernel: 'exact' | 'retained' = 'retained') {
  const native = appearanceInstanceScene([]), camera = new Camera(), calls: string[] = [];
  const renderer = { getScene: () => native.scene, getGPUDevice: () => native.device, getPipeline: () => native.pipeline,
    getCamera: () => camera, getCanvas: () => ({ clientWidth: 800, clientHeight: 600 }), clearCaches() {}, requestRender() {} } as unknown as Renderer;
  const fit = camera.fitBoundsAdaptive.bind(camera), queue = native.scene.queueMeshes.bind(native.scene), add = native.scene.addInstancedShard.bind(native.scene);
  mock.method(camera, 'fitBoundsAdaptive', (...args: Parameters<typeof fit>) => { calls.push('fit');return fit(...args); });
  mock.method(native.scene, 'queueMeshes', (...args: Parameters<typeof queue>) => { calls.push('queue');return queue(...args); });
  mock.method(native.scene, 'addInstancedShard', (...args: Parameters<typeof add>) => { calls.push('shard');return add(...args); });
  const geometryBoundsRef = { current: box };
  render(<View renderer={renderer} geometryKernel={geometryKernel} geometryBoundsRef={geometryBoundsRef} />);
  return { ...native, camera, calls, geometryBoundsRef, renderer };
}
afterEach(() => { cleanup();mock.restoreAll(); });
/** Commit the input, then let the queued shards' drain task run (NEW-1). */
async function step(input: Input) {
  await act(async () => update(input));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}

it('#7955 fits a real decoded instance-only scene and resets ownership for its replacement', async () => {
  const h = harness();
  await step({ geometry: [], shard: buildShardBytes(31), streaming: true });
  assert.deepEqual(h.calls, ['shard','fit']);
  assert.equal(h.scene.getInstancedEntityBounds(31)?.max.x, 1);
  assert.ok(Math.abs(h.camera.getTarget().x - 0.5) < 0.01);
  await step({ geometry: null, streaming: false });
  const next = buildShardBytes(38);
  // Hand-built IFNS v1 instance transform: row-major translation X at byte 116.
  new DataView(next).setFloat32(116, 1000, true);
  await step({ geometry: [], shard: next, streaming: true });
  assert.equal(h.scene.getInstancedEntityBounds(38)?.min.x, 1000, 'fixture translates the rendered occurrence');
  assert.ok(Math.abs(h.camera.getTarget().x - 1000.5) < 0.01);
  assert.equal(h.calls.filter(call => call === 'fit').length, 2);
});

it('#7955 completion keeps the existing user-camera-moved guard', async () => {
  const h = harness();
  await step({ geometry: [], shard: buildShardBytes(31), streaming: true });
  h.camera.setTarget(99, 88, 77);
  const before = { ...h.camera.getTarget() };
  await step({ geometry: [], streaming: false });await advance(30);
  assert.deepEqual({ ...h.camera.getTarget() }, before);
  assert.equal(h.calls.filter(call => call === 'fit').length, 1);
});

it('#7955 a mixed flat/shard batch preserves queue, camera-fit, shard-upload order', async () => {
  const h = harness();
  await step({ geometry: [flat], shard: buildShardBytes(31), streaming: true });
  assert.deepEqual(h.calls, ['queue','fit','shard']);
  assert.ok(Math.abs(h.camera.getTarget().x - 20.5) < 0.01, 'uses the unchanged flat-batch coordinate bounds');
  assert.equal(h.calls.filter(call => call === 'fit').length, 1, 'no additional instance fit on a flat batch');
});

it('#7955 filtering flat geometry to empty does not turn its mixed batch into an instance-only fit', async () => {
  const h = harness();
  await step({ geometry: [], source: [flat], shard: buildShardBytes(31), streaming: true });
  assert.deepEqual(h.calls, ['shard']);
});

for (const [reason, source] of [['filtered', [flat]], ['released', []]] as const) {
it(`#7955 a ${reason} mixed-model snapshot preserves its existing camera-reset ownership on unload`, async () => {
  const h = harness();
  await step({ geometry: [flat], shard: buildShardBytes(31), streaming: true });
  const target = { ...h.camera.getTarget() };
  await step({ geometry: [], source: [...source], streaming: true });
  assert.ok(h.scene.getInstancedEntityBounds(31), 'mixed model still owns its instance after the flat snapshot is emptied');
  await step({ geometry: [], source: [...source], streaming: false });await advance(30);
  assert.deepEqual({ ...h.camera.getTarget() }, target, 'completion must not refit a mixed model around only its surviving instances');
  await step({ geometry: null, streaming: false });
  assert.deepEqual({ ...h.camera.getTarget() }, target, 'empty flat snapshots retain the pre-existing reset behavior');
  assert.deepEqual(h.calls, ['queue','fit','shard'], 'no extra fit or upload on clearing the snapshot/unload');
});
}

it('#7955 exact shard-only then flat arrival preserves main camera sequence', async () => {
  const h = harness('exact');
  await step({ geometry: [], shard: buildShardBytes(31), streaming: true });
  assert.deepEqual(h.calls, ['shard'], 'main uploads the shard without fitting the camera');
  await step({ geometry: [flat], streaming: true });
  assert.deepEqual(h.calls, ['shard', 'queue', 'fit'], 'first camera fit belongs to flat geometry');
  assert.ok(Math.abs(h.camera.getTarget().x - 20.5) < 0.01);
});

// #11390: an exact load under the global instance plan (keyed templates) whose first arrivals are shards only
// framed nothing until its stream ended. It now takes the partial fit while streaming, keeps that camera when
// flat geometry follows, and its completion refit frames both.
function planHarness() {
  const h = harness('exact');
  mock.method(h.scene, 'hasKeyedTemplates', () => true);
  return h;
}

for (const inPlace of [false, true]) it(`#11390 exact plan shard-only arrival fits while streaming; flat ${inPlace ? 'appended in place ' : ''}keeps that camera; completion frames both`, async () => {
  const h = planHarness(), geometry: MeshData[] = [];
  await step({ geometry, shard: buildShardBytes(31), streaming: true });
  assert.deepEqual(h.calls, ['shard', 'fit'], 'partial instance-only fit while streaming');
  if (inPlace) geometry.push(flat); // useFilteredGeometry appends a streaming batch to the same array, bumping its version
  await step({ geometry: inPlace ? geometry : [flat], streaming: true, version: 1 });
  assert.deepEqual(h.calls, ['shard', 'fit', 'queue'], 'the first flat batch neither resets nor refits the camera');
  assert.ok(Math.abs(h.camera.getTarget().x - 0.5) < 0.01);
  assert.equal(h.camera.getSceneBounds()?.max.x, 21, 'clipping and sections already cover the flat geometry');
  flushPlacementGeometry(h.scene, h.device, h.pipeline, false);
  await step({ geometry: [flat], streaming: false });await advance(50);
  assert.equal(h.calls.filter(call => call === 'fit').length, 2, 'completion refits once');
  const x = h.camera.getTarget().x;
  assert.ok(x > 1 && x < 20, `completion frames the instance and the flat mesh together (target x ${x})`);
});

it('#11390 exact plan keeps a user-moved camera through the first flat batch and completion', async () => {
  const h = planHarness();
  await step({ geometry: [], shard: buildShardBytes(31), streaming: true });
  h.camera.setTarget(99, 88, 77);
  const before = { ...h.camera.getTarget() };
  await step({ geometry: [flat], streaming: true });
  assert.deepEqual({ ...h.camera.getTarget() }, before);
  flushPlacementGeometry(h.scene, h.device, h.pipeline, false);
  await step({ geometry: [flat], streaming: false });await advance(50);
  assert.deepEqual({ ...h.camera.getTarget() }, before);
  assert.equal(h.calls.filter(call => call === 'fit').length, 1);
});

it('#11390 exact plan shards that drain after the stream ended take the completion fit', async () => {
  const h = planHarness();
  await step({ geometry: [], shard: buildShardBytes(31), streaming: false });await advance(50);
  assert.deepEqual(h.calls, ['shard', 'fit']);
  assert.ok(Math.abs(h.camera.getTarget().x - 0.5) < 0.01);
});

for (const kernel of ['retained', 'exact'] as const) {
  it(`#7955 ${kernel} completion with near flat walls and far instanced columns`, async () => {
    const h = harness(kernel), shard = buildShardBytes(31);
    new DataView(shard).setFloat32(116, 1000, true);
    const geometry = [flat];
    await step({ geometry, shard, streaming: true });
    // The real scene queue normally drains in the render loop; this fixture
    // drives that same upload before allowing streaming finalization.
    flushPlacementGeometry(h.scene, h.device, h.pipeline, false);
    await step({ geometry, streaming: false });await advance(50);
    assert.equal(h.calls.filter(call => call === 'fit').length, 2);
    const target = h.camera.getTarget();
    assert.ok(Math.abs(target.x - (kernel === 'retained' ? 510.5 : 20.5)) < 0.01,
      'retained final framing covers columns; exact preserves main flat-only framing');
  });
}

it('#12979 widens the snapshot fit for a shard-only model and restores it when that model is removed', async t => {
  const h = harness();
  t.after(() => clearDirectSnapshotOwner({ keepGpu: true }));
  mock.method(h.scene, 'hasDirectSnapshot', () => true);
  registerDirectSnapshotOwner({
    modelId: 'primary', adoption: {}, typeToken: {},
    fit: { fitBounds: box, sceneBounds: box, orbitAnchorBounds: null },
  });
  const geometry: MeshData[] = [];
  h.camera.fitBoundsAdaptive(box);
  await step({ geometry, streaming: false, modelCount: 1 });
  assert.equal(h.calls.filter(call => call === 'fit').length, 1, 'the snapshot keeps its own fit');

  const bytes = buildShardBytes(47);
  new DataView(bytes).setFloat32(116, 1000, true);
  const shard = decodeInstancedShard(new Uint8Array(bytes));
  assert.ok(shard);
  h.scene.addInstancedShard(h.device, shard, 1);
  await step({ geometry, streaming: false, modelCount: 2, present: new Set([0, 1]) });

  assert.equal(h.calls.filter(call => call === 'fit').length, 2);
  const combined = {
    min: { ...box.min, z: -1 }, // IFC Y becomes renderer -Z for the instanced shard
    max: { ...box.max, x: 1001 },
  };
  assert.deepEqual(h.camera.getSceneBounds(), combined);
  assert.deepEqual(h.geometryBoundsRef.current, combined, 'the federation widens the Home box');

  h.camera.setTarget(100, 200, 300);
  const target = { ...h.camera.getTarget() };
  await step({ geometry, streaming: false, modelCount: 1, present: new Set([0]) });
  assert.deepEqual(h.scene.getInstancedModelIndices(), [], 'the removed model no longer has renderer shards');
  assert.deepEqual(h.geometryBoundsRef.current, box, 'Home frames the surviving snapshot');
  assert.deepEqual(lastFinalFitBounds(), box);
  assert.deepEqual(h.camera.getSceneBounds(), box);
  assert.equal(h.camera.getOrbitAnchorBounds(), null);
  assert.deepEqual(h.camera.getTarget(), target, 'removal preserves the current camera pose');
  assert.equal(h.calls.filter(call => call === 'fit').length, 2);
});

it('#12979 fits a direct snapshot and a flat-only federated addition before and after streaming completion', async t => {
  const h = harness('exact');
  t.after(() => clearDirectSnapshotOwner({ keepGpu: true }));
  mock.method(h.scene, 'hasDirectSnapshot', () => true);
  const snapshotFit = { min: { x: 1200, y: 1, z: 1 }, max: { x: 1240, y: 30, z: 10 } };
  const snapshotFull = { ...snapshotFit, max: { ...snapshotFit.max, x: 1500 } };
  const combinedFit = { min: box.min, max: snapshotFit.max };
  const combinedFull = { min: box.min, max: snapshotFull.max };
  registerDirectSnapshotOwner({
    modelId: 'primary', adoption: {}, typeToken: {},
    fit: { fitBounds: snapshotFit, sceneBounds: snapshotFull, orbitAnchorBounds: snapshotFit },
  });
  h.camera.fitBoundsAdaptive(snapshotFit);
  await step({ geometry: [], streaming: false, modelCount: 1 });

  const geometry = [{ ...flat, modelIndex: 1 }];
  const present = new Set([0, 1]);
  await step({ geometry, streaming: true, modelCount: 2, present });
  assert.deepEqual(h.scene.getInstancedModelIndices(), [], 'the added model supplies only flat geometry');
  assert.deepEqual(h.camera.getSceneBounds(), combinedFull, 'the first fit also keeps the cached clipping extent');
  assert.deepEqual(h.camera.getOrbitAnchorBounds(), combinedFit, 'the orbit anchor excludes the cached outlier');

  flushPlacementGeometry(h.scene, h.device, h.pipeline, false);
  await step({ geometry, streaming: false, modelCount: 2, present });await advance(50);
  assert.equal(h.calls.filter(call => call === 'fit').length, 3, 'the flat stream also takes its completion refit');
  assert.deepEqual(h.camera.getSceneBounds(), combinedFull);
  assert.deepEqual(h.camera.getOrbitAnchorBounds(), combinedFit);

  await step({ geometry: [], streaming: false, modelCount: 1, present: new Set([0]) });
  assert.deepEqual(h.geometryBoundsRef.current, snapshotFit, 'Home drops the removed flat model from its fit');
  assert.deepEqual(h.camera.getSceneBounds(), snapshotFull);
  assert.deepEqual(h.camera.getOrbitAnchorBounds(), snapshotFit);
  assert.equal(h.calls.filter(call => call === 'fit').length, 3);
});

it('defers the retained tail of a dense preview to finalize without discarding its queued geometry', async () => {
  const { scene } = harness();
  const geometry = [flat];
  await step({ geometry, streaming: true });
  const limit = mock.method(scene, 'limitStreamingFragments');
  mock.method(scene, 'getBatchedMeshes', () => new Array(8192));
  await act(async () => update({ geometry, streaming: false }));
  assert.equal(scene.hasQueuedMeshes(), true);
  assert.deepEqual(limit.mock.calls.map(call => call.arguments), [[0]]);
});


// #14217 A file can arrive before the viewport mounts or while WebGPU initializes.
for (const timing of ['before mount', 'during init', 'replaced'] as const) {
  it(`Manhattan admission ${timing} respects the active primary when viewport defaults arrive`, () => {
    const { renderer, scene } = harness('exact');
    Object.assign(renderer, { enableQuantizedBatches: async () => false });
    const tile = 'IFCCARTESIANPOINTLIST3D(());IFCTRIANGULATEDFACESET();';
    const head = new TextEncoder().encode('IFCMAPCONVERSION();' + tile.repeat(4)).buffer;
    const mount = () => setGlobalRendererRef({ current: renderer }, { awaitingConfiguration: true });
    try {
      if (timing === 'during init') mount();
      configureCityBatching(timing === 'during init' ? renderer : null, 1024 ** 3, head);
      if (timing === 'replaced') resetCityBatching(null);
      if (timing !== 'during init') mount();
      scene.setSpatialChunking({ cellSize: 32 });
      markGlobalRendererConfigured(renderer);
      assert.deepEqual(scene.getSpatialChunking(), timing === 'replaced' ? { cellSize: 32 } : null);
      resetCityBatching(renderer);
      assert.deepEqual(scene.getSpatialChunking(), { cellSize: 32 });
    } finally {
      resetCityBatching(renderer);
      clearGlobalRefs();
    }
  });
}

it('Manhattan keeps spatial chunking for small models and restores it after a tiled primary', async () => {
  const { scene, renderer } = harness('exact');
  const tile = '#28=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(0.,1000.,0.),(1000.,0.,0.)));#29=IFCTRIANGULATEDFACESET(#28,$,$,((1,2,3)),$);';
  const head = new TextEncoder().encode('#27=IFCMAPCONVERSION(#11,#26,585000.,4515000.,0.,1.,0.,1.);' + tile.repeat(4)).buffer;
  scene.setSpatialChunking({ cellSize: 32 });
  Object.assign(renderer, { enableQuantizedBatches: async () => false });
  configureCityBatching(renderer, 1024 ** 3 - 1, head);
  assert.deepEqual(scene.getSpatialChunking(), { cellSize: 32 });
  configureCityBatching(renderer, 1024 ** 3, new TextEncoder().encode(tile.repeat(4)).buffer);
  assert.deepEqual(scene.getSpatialChunking(), { cellSize: 32 });
  configureCityBatching(renderer, 1024 ** 3, head);
  try {
    await step({ geometry: [flat], streaming: true });
    assert.equal(scene.getSpatialChunking(), null);
    assert.ok(scene.hasQueuedMeshes());
  } finally {
    resetCityBatching(renderer);
  }
  assert.deepEqual(scene.getSpatialChunking(), { cellSize: 32 });
});

// #14217 The first six pieces in the Manhattan V2 prefix are flat water tiles.
it('frames the whole tiled surface from above on the first stream update', async () => {
  const { renderer, camera } = harness('exact');
  const tile = 'IFCCARTESIANPOINTLIST3D(());IFCTRIANGULATEDFACESET();';
  const head = new TextEncoder().encode('IFCMAPCONVERSION();' + tile.repeat(4)).buffer;
  const water = { min: { x: -6000, y: 0, z: -12000 }, max: { x: 6000, y: 0, z: 12000 } };
  Object.assign(renderer, { enableQuantizedBatches: async () => false });
  configureCityBatching(renderer, 1024 ** 3, head);
  try {
    const plane = { ...flat, positions: Float32Array.of(-6000, 0, -12000, 6000, 0, -12000, 6000, 0, 12000) };
    await step({ geometry: [plane], streaming: true, coordinates: { ...coordinateInfo, originalBounds: water, shiftedBounds: water } });
    assert.ok(camera.getPosition().y > 12000, 'a kilometre-scale plane must be seen from above');
    assert.deepEqual(camera.getTarget(), { x: 0, y: 0, z: 0 });
  } finally {
    resetCityBatching(renderer);
  }
});

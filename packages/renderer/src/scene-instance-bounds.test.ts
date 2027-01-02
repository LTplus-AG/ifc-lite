/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { DecodedInstancedShard, MeshData } from '@ifc-lite/geometry';
import { RenderPipeline } from './pipeline.js';
import { replayReleasedGeometry } from './released-geometry-replay-lazy.js';
import { Scene } from './scene.js';

Object.assign(globalThis, { GPUBufferUsage: { COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 } });
const limits: Partial<GPUSupportedLimits> = { maxBufferSize: 1 << 30, maxStorageBufferBindingSize: 1 << 30 };
const queue: Partial<GPUQueue> = {
  label: 'bounds',
  writeBuffer: () => undefined, writeTexture: () => undefined, submit: () => undefined,
  copyExternalImageToTexture: () => undefined, onSubmittedWorkDone: () => Promise.resolve(undefined),
};
const bindGroup: Partial<GPUBindGroup> = { label: 'bounds' };
const bindGroupLayout: Partial<GPUBindGroupLayout> = { label: 'bounds' };
const mockDevice: Partial<GPUDevice> = {
  limits: limits as GPUSupportedLimits,
  createBuffer: ({ size }: GPUBufferDescriptor) => {
    const buffer: Partial<GPUBuffer> = {
      size, getMappedRange: () => new ArrayBuffer(size), unmap() {}, destroy() {},
    };
    return buffer as GPUBuffer;
  },
  createBindGroup: () => bindGroup as GPUBindGroup,
  queue: queue as GPUQueue,
};
const device = mockDevice as GPUDevice;
const pipeline: RenderPipeline = Object.assign(Object.create(RenderPipeline.prototype), {
  getUniformBufferSize: () => 256,
  getBindGroupLayout: () => bindGroupLayout as GPUBindGroupLayout,
});

type RecordInput = DecodedInstancedShard['instances'][number];
function record(entityId: number, angle = 0, tilt = 0, dx = 0): RecordInput {
  const c = Math.cos(angle), s = Math.sin(angle), a = Math.cos(tilt), b = Math.sin(tilt);
  return {
    entityId, templateIndex: 0, color: [1, 1, 1, 1],
    transform: Float32Array.of(c, -s*a, s*b, dx, s, c*a, -c*b, 0, 0, b, a, 0, 0, 0, 0, 1),
  };
}

// Non-rectangular prism with a duplicate and an interior point on a vertical edge.
const prism = Float32Array.of(0,0,0, 2,0,0, 0,1,0, 0,0,.4, 2,0,.4, 0,1,.4, 0,0,.2, 0,0,0);
function upload(scene: Scene, instances: RecordInput[], model = 0, points = prism, keyed = false) {
  scene.addInstancedShard(device, {
    templates: [{ positions: points, normals: new Float32Array(points.length), origin: [0, 0, 0],
      indices: Uint32Array.of(0,2,1, 3,4,5, 0,1,4, 0,4,3, 1,2,5, 1,5,4, 2,0,3, 2,3,5) }],
    instances, carriesItemIds: false, templateKeys: keyed ? ['prism'] : undefined,
  }, model);
}

it('keeps each record’s f64 anchor even beyond f32 high/low precision (#5049, #6393)', () => {
  const scene = new Scene();
  const second: [number, number, number] = [6_378_137.123456789, 1_234_567.987654321, 5_600_000.000000001];
  upload(scene, [{ ...record(9), offset: [5_000_000.125, -2, -10] }, { ...record(4), offset: second }],
    0, Float32Array.from(prism, x => x * .005));
  const first = scene.getEntityBoundingBox(9)!;
  assert.equal(first.min.x, 5_000_000.125);
  assert.equal(first.max.x, 5_000_000.135);
  const box = scene.getEntityBoundingBox(4)!;
  assert.deepEqual([box.min.x, box.min.y, box.max.z], [second[0], second[2], -second[1]]);
  assert.equal(scene.getInstancedTemplates()[0].bounds?.min[0], first.min.x);
});

// Independent oracle: apply the IFC row-major transform and then the Y-up swap.
// Keep large translations in the flat mesh origin, never inside its f32 vertices.
function flatPiece(r: RecordInput) {
  const m = r.transform, positions = new Float32Array(prism.length);
  for (let i = 0; i < prism.length; i += 3) {
    const x = prism[i], y = prism[i + 1], z = prism[i + 2];
    positions[i] = m[0]*x + m[1]*y + m[2]*z;
    positions[i + 1] = m[8]*x + m[9]*y + m[10]*z;
    positions[i + 2] = -(m[4]*x + m[5]*y + m[6]*z);
  }
  const [u, v, w] = r.offset ?? [0, 0, 0];
  const origin: [number, number, number] = [m[3] + u, m[11] + w, -m[7] - v];
  return { expressId: r.entityId, ifcType: 'IfcBeam', positions, origin, color: r.color,
    normals: new Float32Array(positions.length), indices: Uint32Array.of(0, 1, 2) };
}

function checkFaces(scene: Scene, records: RecordInput[]) {
  const flat = new Scene();
  for (const r of records) flat.addMeshData(flatPiece(r));
  for (const id of new Set(records.map(r => r.entityId))) {
    const expected = flat.getEntityBoundingBox(id);
    assert.ok(expected);
    for (const box of [scene.getEntityBoundingBox(id), scene.getInstancedEntityBounds(id)]) {
      assert.ok(box);
      for (const side of ['min', 'max'] as const) for (const axis of ['x', 'y', 'z'] as const) {
        assert.ok(Math.abs(box[side][axis] - expected[side][axis]) <= .001,
          `${id} ${side}.${axis} = ${box[side][axis]}, flat = ${expected[side][axis]}`);
      }
    }
  }
}

it('matches flat vertices within 1 mm for repeated and multi-axis placements, including keyed appends (#16115)', () => {
  const records = [record(1, Math.PI / 4), record(2, .71, -.42, 8), record(2, .71, -.42, 15),
    record(3, Math.PI / 2), record(4), ...Array.from({ length: 15 }, (_, i) => record(10 + i, i * .1, i * .15))];
  for (const keyed of [false, true]) {
    const scene = new Scene();
    upload(scene, records.slice(0, 2), 0, prism, keyed);
    upload(scene, records.slice(2), 0, prism, keyed);
    checkFaces(scene, records);
    assert.ok(Math.abs(scene.getEntityBoundingBox(1)!.min.z + Math.SQRT2) < 1e-6);
    scene.releaseGeometryData();
    checkFaces(scene, records);
  }
});

it('shrinks shared ids to surviving rotated points and reprojects after release (#16115)', () => {
  const scene = new Scene();
  const r: RecordInput = { ...record(5, .43, .8), offset: [5_000_000.125, 0, 0] };
  upload(scene, [r], 1);
  upload(scene, [record(5, -.3, 0, -20)], 2);
  scene.releaseGeometryData();
  assert.equal(scene.getAllInstancedMeshData().length, 0);
  scene.removeInstancedTemplatesForModel(2);
  checkFaces(scene, [r]);
  scene.setModelRotation(1, -.65, [5_000_000.125, 0, 0]);
  checkFaces(scene, [{ ...record(5, -.22, .8), offset: r.offset }]);
});

it('excludes the missing corner from rectangle selection and released picking without a warm-up query (#16115)', () => {
  // Screen (100 + 50*x, 100 - 50*z), depth (y + 1)/2.
  const view = Float32Array.of(.5,0,0,0, 0,0,.5,0, 0,.5,0,0, 0,0,.5,1);
  for (const mode of ['live', 'release']) {
    const scene = new Scene();
    upload(scene, [record(7, Math.PI / 4)]);
    if (mode === 'release') scene.releaseGeometryData();
    const pick = (z: number) => scene.raycast({ x: .7, y: 2, z }, { x: 0, y: -1, z: 0 });
    assert.equal(pick(-1.8), null, mode);
    assert.equal(pick(-.8)?.expressId, 7, mode);
    assert.equal(scene.selectRect(133, 188, 137, 192, 200, 200, view).size, 0, mode);
    assert.deepEqual([...scene.selectRect(133, 138, 137, 142, 200, 200, view)], [7], mode);
    assert.ok(scene.getInstancedTemplates()[0].bounds!.min[2] < -2, 'draw envelope remains conservative');
  }
});

it('projects only surviving model points and a released flat piece for hidden snapshots (#16115)', (t) => {
  const scene = new Scene();
  upload(scene, [record(7, Math.PI / 4)], 1);
  upload(scene, [record(7, 0, -1, -20)], 2);
  scene.addMeshData({ ...flatPiece(record(7, 0, 0, 8)), modelIndex: 3 });
  scene.releaseGeometryData();
  t.mock.method(scene.snapshots, 'directHiddenModelIndices', () => new Set([2]));
  const pick = (x: number, z: number) => scene.raycast({ x, y: 2, z }, { x: 0, y: -1, z: 0 });
  assert.equal(pick(-19, 0), null);
  assert.equal(pick(.7, -1.8), null);
  assert.equal(pick(5, -.2), null);
  assert.equal(pick(.7, -.8)?.expressId, 7);
  assert.equal(pick(9, -.2)?.expressId, 7);
});

// Screen (100 + 5*x, 100 - 5*z), depth (y + 1)/2 on a 200x200 viewport.
const wideView = Float32Array.of(.05,0,0,0, 0,0,.5,0, 0,.05,0,0, 0,0,.5,1);

it('keeps surviving warm flat pieces per-piece for rect-select and raycast even without a hidden instanced occurrence (#16115)', (t) => {
  // Flat-only (no instanced occurrences): visible pieces at dx=2 (model 1) and dx=8 (model 3), hidden at dx=-20 (model 2).
  const flatOnly = new Scene();
  flatOnly.addMeshData({ ...flatPiece(record(7, 0, 0, 2)), modelIndex: 1 });
  flatOnly.addMeshData({ ...flatPiece(record(7, 0, 0, -20)), modelIndex: 2 });
  flatOnly.addMeshData({ ...flatPiece(record(7, 0, 0, 8)), modelIndex: 3 });
  t.mock.method(flatOnly.snapshots, 'directHiddenModelIndices', () => new Set([2]));
  const pickFlat = (x: number, z: number) => flatOnly.raycast({ x, y: 2, z }, { x: 0, y: -1, z: 0 });
  assert.equal(pickFlat(5, -.2), null);
  assert.equal(pickFlat(-19, -.2), null);
  assert.equal(pickFlat(3, -.2)?.expressId, 7);
  assert.equal(pickFlat(9, -.2)?.expressId, 7);
  assert.equal(flatOnly.selectRect(124, 101, 126, 104, 200, 200, wideView).size, 0);
  assert.equal(flatOnly.selectRect(2, 101, 8, 104, 200, 200, wideView).size, 0);
  assert.deepEqual([...flatOnly.selectRect(112, 101, 118, 104, 200, 200, wideView)], [7]);
  assert.deepEqual([...flatOnly.selectRect(142, 101, 148, 104, 200, 200, wideView)], [7]);
  assert.deepEqual([...flatOnly.selectRect(109, 99, 151, 106, 200, 200, wideView)], [7]);

  // Visible instanced occurrence (model 1) + two disjoint warm flat pieces in model 3; no instanced occurrence in hidden model 2.
  const mixed = new Scene();
  upload(mixed, [record(7, Math.PI / 4)], 1);
  mixed.addMeshData({ ...flatPiece(record(7, 0, 0, 2)), modelIndex: 3 });
  mixed.addMeshData({ ...flatPiece(record(7, 0, 0, 8)), modelIndex: 3 });
  t.mock.method(mixed.snapshots, 'directHiddenModelIndices', () => new Set([2]));
  const pickMixed = (x: number, z: number) => mixed.raycast({ x, y: 2, z }, { x: 0, y: -1, z: 0 });
  assert.equal(pickMixed(5, -.2), null);
  assert.equal(pickMixed(3, -.2)?.expressId, 7);
  assert.equal(pickMixed(9, -.2)?.expressId, 7);
  assert.equal(mixed.selectRect(124, 101, 126, 104, 200, 200, wideView).size, 0);
  assert.deepEqual([...mixed.selectRect(112, 101, 118, 104, 200, 200, wideView)], [7]);
  assert.deepEqual([...mixed.selectRect(142, 101, 148, 104, 200, 200, wideView)], [7]);
  assert.deepEqual([...mixed.selectRect(109, 99, 151, 106, 200, 200, wideView)], [7]);
});

it('keeps surviving released flat pieces separate across models and within one model for hidden snapshots (#16115)', (t) => {
  const scene = new Scene();
  upload(scene, [record(7, Math.PI / 4)], 1);
  upload(scene, [record(7, 0, -1, -20)], 2);
  scene.addMeshData({ ...flatPiece(record(7, 0, 0, 8)), modelIndex: 3 });
  scene.addMeshData({ ...flatPiece(record(7, 0, 0, 2)), modelIndex: 4 });
  scene.releaseGeometryData();
  t.mock.method(scene.snapshots, 'directHiddenModelIndices', () => new Set([2]));
  const pick = (x: number, z: number) => scene.raycast({ x, y: 2, z }, { x: 0, y: -1, z: 0 });
  assert.equal(pick(-19, 0), null);
  assert.equal(pick(.7, -1.8), null);
  assert.equal(pick(5, -.2), null);
  assert.equal(pick(.7, -.8)?.expressId, 7);
  assert.equal(pick(3, -.2)?.expressId, 7);
  assert.equal(pick(9, -.2)?.expressId, 7);
  assert.equal(scene.selectRect(124, 101, 126, 104, 200, 200, wideView).size, 0);
  assert.deepEqual([...scene.selectRect(112, 101, 118, 104, 200, 200, wideView)], [7]);
  assert.deepEqual([...scene.selectRect(142, 101, 148, 104, 200, 200, wideView)], [7]);
  assert.deepEqual([...scene.selectRect(109, 99, 151, 106, 200, 200, wideView)], [7]);
  const whole = scene.getBounds()!;
  assert.equal(whole.min.x, -20);
  assert.equal(whole.max.x, 10);

  // Two released flat pieces in the same surviving model (no instanced occurrences) + hidden flat model, including post-release translation.
  const sameModel = new Scene();
  sameModel.addMeshData({ ...flatPiece(record(7, 0, 0, -20)), modelIndex: 2 });
  sameModel.addMeshData({ ...flatPiece(record(7, 0, 0, 2)), modelIndex: 3 });
  sameModel.addMeshData({ ...flatPiece(record(7, 0, 0, 8)), modelIndex: 3 });
  sameModel.releaseGeometryData();
  t.mock.method(sameModel.snapshots, 'directHiddenModelIndices', () => new Set([2]));
  const pickSame = (x: number, z: number) => sameModel.raycast({ x, y: 2, z }, { x: 0, y: -1, z: 0 });
  assert.equal(pickSame(-19, -.2), null);
  assert.equal(pickSame(5, -.2), null);
  assert.equal(pickSame(3, -.2)?.expressId, 7);
  assert.equal(pickSame(9, -.2)?.expressId, 7);
  assert.equal(sameModel.setModelTranslation(3, [10, 0, 0]), true);
  assert.equal(pickSame(15, -.2), null);
  assert.equal(pickSame(13, -.2)?.expressId, 7);
  assert.equal(pickSame(19, -.2)?.expressId, 7);
});

it('keeps unprimed cold flat pieces visible in bounds and separate in picking before and after CPU release (#16115)', async (t) => {
  const scene = new Scene();
  const near = { ...flatPiece(record(7, 0, 0, 2)), modelIndex: 4 };
  const hidden = { ...flatPiece(record(7, 0, 0, -20)), modelIndex: 2, color: [0, 0, 1, 1] as [number, number, number, number] };
  const far = { ...flatPiece(record(7, 0, 0, 8)), modelIndex: 3, color: [0, 1, 0, 1] as [number, number, number, number] };
  scene.appendToBatches([near, hidden, far], device, pipeline);

  scene.setColdGeometryProvider({ loadMeshesInBounds: async () => [near, hidden, far] });
  await scene.drainColdTier();
  scene.setGpuResidencyBudget(1);
  scene.setHostResidencyBudget(1);
  for (let i = 0; i < 1000; i++) scene.beginResidencyFrame();
  for (let i = 0; i < 240; i++) scene.enforceGpuBudget();
  assert.equal(scene.getMeshDataPieces(7), undefined);
  assert.equal(scene.boundingBoxes.has(7), false);
  assert.ok(scene.coldBuckets.size >= 3);

  const preReleaseBounds = scene.getBounds();
  assert.ok(preReleaseBounds);
  assert.equal(preReleaseBounds.min.x, -20);
  assert.equal(preReleaseBounds.max.x, 10);

  const unhiddenBoxes = scene.snapshots.visibleSelectionBoxes(
    scene.boundingBoxes, scene.meshDataMap, scene.instancedEntityMap, scene.instancedTemplates, scene.instancedTemplateCpu,
  );
  assert.equal(unhiddenBoxes.get(7)?.min.x, -20);
  assert.equal(unhiddenBoxes.get(7)?.max.x, 10);

  t.mock.method(scene.snapshots, 'directHiddenModelIndices', () => new Set([2]));
  const hiddenFilteredBoxes = scene.snapshots.visibleSelectionBoxes(
    scene.boundingBoxes, scene.meshDataMap, scene.instancedEntityMap, scene.instancedTemplates, scene.instancedTemplateCpu,
  );
  assert.equal(hiddenFilteredBoxes.get(7)?.min.x, 2);
  assert.equal(hiddenFilteredBoxes.get(7)?.max.x, 10);

  const pick = (x: number, z: number) => scene.raycast({ x, y: 2, z }, { x: 0, y: -1, z: 0 });
  assert.equal(pick(-19, -.2), null);
  assert.equal(pick(5, -.2), null);
  assert.equal(pick(3, -.2)?.expressId, 7);
  assert.equal(pick(9, -.2)?.expressId, 7);
  assert.equal(scene.selectRect(124, 101, 126, 104, 200, 200, wideView).size, 0);
  assert.equal(scene.selectRect(2, 101, 8, 104, 200, 200, wideView).size, 0);
  assert.deepEqual([...scene.selectRect(112, 101, 118, 104, 200, 200, wideView)], [7]);
  assert.deepEqual([...scene.selectRect(142, 101, 148, 104, 200, 200, wideView)], [7]);
  assert.deepEqual([...scene.selectRect(109, 99, 151, 106, 200, 200, wideView)], [7]);

  scene.releaseGeometryData();
  const postReleaseBounds = scene.getBounds();
  assert.ok(postReleaseBounds);
  assert.equal(postReleaseBounds.min.x, -20);
  assert.equal(postReleaseBounds.max.x, 10);
  assert.equal(pick(-19, -.2), null);
  assert.equal(pick(5, -.2), null);
  assert.equal(pick(3, -.2)?.expressId, 7);
  assert.equal(pick(9, -.2)?.expressId, 7);
  assert.equal(scene.selectRect(124, 101, 126, 104, 200, 200, wideView).size, 0);
  assert.equal(scene.selectRect(2, 101, 8, 104, 200, 200, wideView).size, 0);
  assert.deepEqual([...scene.selectRect(112, 101, 118, 104, 200, 200, wideView)], [7]);
  assert.deepEqual([...scene.selectRect(142, 101, 148, 104, 200, 200, wideView)], [7]);
});

it('preserves per-piece flat bounds across replayReleasedGeometry commit and keeps live pieces clean on rollback (#16115)', async () => {
  const scene = new Scene();
  scene.appendToBatches([flatPiece(record(1, 0, 0, 0))], device, pipeline, false);
  scene.releaseGeometryData();
  scene.resetReleasedForRebuild();

  const replayHost = {
    getScene: () => scene,
    getGPUDevice: () => device,
    getPipeline: () => pipeline,
    requestRender: () => undefined,
  };
  async function* sameModelPieces(): AsyncIterable<readonly MeshData[]> {
    yield [{ ...flatPiece(record(7, 0, 0, 2)), modelIndex: 3 }];
    yield [{ ...flatPiece(record(7, 0, 0, 8)), modelIndex: 3 }];
  }
  const completed = await replayReleasedGeometry(replayHost, sameModelPieces());
  assert.deepEqual(completed, { status: 'complete', batches: 2, meshes: 2 });
  assert.equal(scene.isGeometryDataReleased(), true);

  const pick = (x: number, z: number) => scene.raycast({ x, y: 2, z }, { x: 0, y: -1, z: 0 });
  assert.equal(pick(5, -.2), null);
  assert.equal(pick(2, -.2)?.expressId, 7);
  assert.equal(pick(3, -.2)?.expressId, 7);
  assert.equal(pick(8, -.2)?.expressId, 7);
  assert.equal(pick(9, -.2)?.expressId, 7);
  assert.equal(scene.selectRect(124, 101, 126, 104, 200, 200, wideView).size, 0);
  assert.deepEqual([...scene.selectRect(112, 101, 118, 104, 200, 200, wideView)], [7]);
  assert.deepEqual([...scene.selectRect(142, 101, 148, 104, 200, 200, wideView)], [7]);

  // A cancelled follow-up replay must roll back without polluting the committed per-piece bounds.
  const controller = new AbortController();
  async function* abortedGapReplay(): AsyncIterable<readonly MeshData[]> {
    yield [{ ...flatPiece(record(7, 0, 0, 5)), modelIndex: 3 }];
    controller.abort();
    yield [{ ...flatPiece(record(7, 0, 0, 6)), modelIndex: 3 }];
  }
  const cancelled = await replayReleasedGeometry(replayHost, abortedGapReplay(), { signal: controller.signal });
  assert.deepEqual(cancelled, { status: 'cancelled', batches: 1, meshes: 1 });
  assert.equal(pick(5, -.2), null);
  assert.equal(pick(2, -.2)?.expressId, 7);
  assert.equal(pick(8, -.2)?.expressId, 7);

  // Live model translation still shifts both replayed pieces independently.
  assert.equal(scene.setModelTranslation(3, [10, 0, 0]), true);
  assert.equal(pick(15, -.2), null);
  assert.equal(pick(12, -.2)?.expressId, 7);
  assert.equal(pick(18, -.2)?.expressId, 7);
});

it('keeps multi-model and mixed released flat pieces separate when no model is hidden (#16115)', () => {
  // Multi-model released flat pieces (no hidden models, 0 cold buckets): ID 7 at dx=2 (model 4) and dx=8 (model 3).
  const multiModel = new Scene();
  multiModel.addMeshData({ ...flatPiece(record(7, 0, 0, 2)), modelIndex: 4 });
  multiModel.addMeshData({ ...flatPiece(record(7, 0, 0, 8)), modelIndex: 3 });
  multiModel.releaseGeometryData();
  assert.equal(multiModel.coldBuckets.size, 0);
  assert.equal(multiModel.snapshots.directHiddenModelIndices(), null);

  const pickMulti = (x: number, z: number) => multiModel.raycast({ x, y: 2, z }, { x: 0, y: -1, z: 0 });
  assert.equal(pickMulti(5, -.2), null);
  assert.equal(pickMulti(3, -.2)?.expressId, 7);
  assert.equal(pickMulti(9, -.2)?.expressId, 7);
  assert.equal(multiModel.selectRect(124, 101, 126, 104, 200, 200, wideView).size, 0);
  assert.deepEqual([...multiModel.selectRect(112, 101, 118, 104, 200, 200, wideView)], [7]);
  assert.deepEqual([...multiModel.selectRect(142, 101, 148, 104, 200, 200, wideView)], [7]);
  assert.deepEqual([...multiModel.selectRect(109, 99, 151, 106, 200, 200, wideView)], [7]);

  // Post-release model translation keeps each model's piece independent with no gap hit.
  assert.equal(multiModel.setModelTranslation(3, [10, 0, 0]), true);
  assert.equal(pickMulti(11, -.2), null);
  assert.equal(pickMulti(3, -.2)?.expressId, 7);
  assert.equal(pickMulti(19, -.2)?.expressId, 7);
  assert.equal(multiModel.selectRect(154, 101, 156, 104, 200, 200, wideView).size, 0);
  assert.deepEqual([...multiModel.selectRect(192, 101, 198, 104, 200, 200, wideView)], [7]);

  // Mixed entity with a single released flat piece (model 3, dx=8) and an instanced occurrence (model 1, dx=0), all visible.
  const mixed = new Scene();
  upload(mixed, [record(7, Math.PI / 4)], 1);
  mixed.addMeshData({ ...flatPiece(record(7, 0, 0, 8)), modelIndex: 3 });
  mixed.releaseGeometryData();
  assert.equal(mixed.coldBuckets.size, 0);
  assert.equal(mixed.snapshots.directHiddenModelIndices(), null);

  const pickMixed = (x: number, z: number) => mixed.raycast({ x, y: 2, z }, { x: 0, y: -1, z: 0 });
  assert.equal(pickMixed(5, -.2), null);
  assert.equal(pickMixed(.7, -1.8), null);
  assert.equal(pickMixed(.7, -.8)?.expressId, 7);
  assert.equal(pickMixed(9, -.2)?.expressId, 7);
  assert.equal(mixed.selectRect(124, 101, 126, 104, 200, 200, wideView).size, 0);
  assert.deepEqual([...mixed.selectRect(98, 101, 105, 106, 200, 200, wideView)], [7]);
  assert.deepEqual([...mixed.selectRect(142, 101, 148, 104, 200, 200, wideView)], [7]);
  assert.deepEqual([...mixed.selectRect(95, 99, 151, 108, 200, 200, wideView)], [7]);
});

it('resolves a cold released union through scene iteration and extends it on a late append (#16115)', () => {
  const scene = new Scene();
  const a = record(2, Math.PI / 4), b = record(2, .31, -.42, 3), c = record(2, -.67, .39, 9);
  upload(scene, [a], 1, prism, true);
  upload(scene, [b], 1, prism, true);
  const flat = new Scene();
  flat.addMeshData(flatPiece(a));
  flat.addMeshData(flatPiece(b));
  scene.releaseGeometryData();
  const expected = flat.getEntityBoundingBox(2)!;
  const whole = scene.getBounds()!;
  for (const side of ['min', 'max'] as const) for (const axis of ['x', 'y', 'z'] as const) {
    assert.ok(Math.abs(whole[side][axis] - expected[side][axis]) <= .001);
  }
  upload(scene, [c], 2);
  checkFaces(scene, [a, b, c]);
});

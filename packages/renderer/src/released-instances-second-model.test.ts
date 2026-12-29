/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14894: model 0 has only GPU instances and is released, then model 1 joins with ordinary shapes. The scene as a whole
 * is resident again, but model 0 has no triangles in memory.
 */

import assert from 'node:assert/strict';
import { beforeEach, it } from 'node:test';
import type { DecodedInstancedShard } from '@ifc-lite/geometry';
import { Camera } from './camera.js';
import { PickingManager } from './picking-manager.js';
import { RaycastEngine } from './raycast-engine.js';
import { Scene } from './scene.js';
import type { BatchedMesh } from './types.js';

Object.assign(globalThis, { GPUBufferUsage: { COPY_DST: 1, INDEX: 2, VERTEX: 4 } });
const device = {
  limits: { maxBufferSize: 1 << 30, maxStorageBufferBindingSize: 1 << 30 },
  createBuffer: ({ size }: { size: number }) => ({ getMappedRange: () => new ArrayBuffer(size), unmap() {}, destroy() {} }),
  queue: { writeBuffer() {} },
} as unknown as GPUDevice;
const canvas = { width: 100, height: 100, getBoundingClientRect: () => ({ width: 100, height: 100 }) } as unknown as HTMLCanvasElement;

const RELEASED = 1, RESIDENT = 101;
/** A triangle in the viewer's XY plane at z = 0, straight under the camera. */
const shard = {
  templates: [{ positions: new Float32Array([-5, 0, -5, 5, 0, -5, 0, 0, 5]), normals: new Float32Array([0, -1, 0, 0, -1, 0, 0, -1, 0]),
    indices: new Uint32Array([0, 1, 2]), origin: [0, 0, 0] }],
  instances: [{ templateIndex: 0, entityId: RELEASED, color: [1, 1, 1, 1], transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) }],
  carriesItemIds: false,
} as unknown as DecodedInstancedShard;

let scene: Scene, camera: Camera;
beforeEach(() => {
  camera = new Camera();
  camera.setAspect(1);
  camera.setProjectionMode('orthographic');
  camera.setOrthoSize(20);
  camera.setPosition(0, 0, 50);
  camera.setTarget(0, 0, 0);
  camera.setUp(0, 1, 0);
  scene = new Scene();
  scene.addInstancedShard(device, shard, 0);
  scene.releaseGeometryData();
  scene.clearFlatGeometry();
  scene.addMeshData({ expressId: RESIDENT, modelIndex: 1, positions: new Float32Array([-5, -5, -9, 5, -5, -9, 0, 5, -9]),
    normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1] });
  scene.getBatchedMeshes = () => [{ expressIds: [RESIDENT], modelIndices: [1] } as unknown as BatchedMesh];
  assert.equal(scene.isGeometryDataReleased(), false, 'setup: the scene as a whole is resident again');
  assert.deepEqual(scene.getReleasedInstanceModelIndices(), [0], 'setup: model 0 is not');
});

it('a click on the released model finds it: the pick pass draws it from its GPU buffers', async () => {
  const drawn: unknown[] = [];
  const picker = {
    canPickLanes: () => false,
    waitForReady: () => null,
    pick: async (...args: unknown[]) => { drawn.push(...args[8] as unknown[]); return { expressId: RELEASED, worldXYZ: { x: 0, y: 0, z: 0 } }; },
  };
  const hit = await new PickingManager(camera, scene, picker as never, canvas, () => ({ ok: true, value: undefined })).pick(50, 50);
  assert.equal(drawn.length, 1, 'its instances are drawn into the pick pass');
  assert.equal(hit?.expressId, RELEASED);
});

it('a measuring ray needs its shape read back, and hits it then', () => {
  const engine = new RaycastEngine(camera, scene, canvas);
  assert.equal(engine.raycastScene(50, 50)?.intersection.expressId, RESIDENT, 'without readback it passes through model 0');
  engine.setReadbackMeshes([{ expressId: RELEASED, modelIndex: 0, positions: new Float32Array([-5, -5, 0, 5, -5, 0, 0, 5, 0]),
    normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1] }], { x: 50, y: 50 });
  assert.equal(engine.raycastScene(50, 50)?.intersection.expressId, RELEASED);
});

it('asking which models are released looks at no template unless one is', () => {
  let looks = 0;
  const count = (of: Scene) => { const list = of.instancedTemplateCpu; list.forEach = (...args) => { looks++; Array.prototype.forEach.apply(list, args); }; };
  const untouched = new Scene();
  untouched.addInstancedShard(device, shard, 0);
  count(untouched);
  assert.deepEqual(untouched.getReleasedInstanceModelIndices(), []);
  assert.equal(looks, 0, 'nothing was released');

  count(scene);
  assert.deepEqual(scene.getReleasedInstanceModelIndices(), [0]);
  assert.equal(looks, 1);
  scene.removeInstancedTemplatesForModel(0);
  assert.deepEqual(scene.getReleasedInstanceModelIndices(), []);
  looks = 0;
  assert.deepEqual(scene.getReleasedInstanceModelIndices(), []);
  assert.equal(looks, 0, 'the released templates are gone');
  scene.addInstancedShard(device, shard, 0);
  scene.releaseGeometryData();
  assert.deepEqual(scene.getReleasedInstanceModelIndices(), [0], 'a later release counts again');
});

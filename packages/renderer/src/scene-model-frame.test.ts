/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A model's shared batch frame does not depend on which mesh reaches a batch first (#11907). It used to be
 * the box centre of that mesh, and the worker pool's completion order picks it: frame-sensitive views
 * (section cuts through coincident faces) then differed between two loads of one file (Holter 0.41%).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { Scene } from './scene.js';
import { meshesNearFrame, MODEL_FRAME_REACH } from './scene-precision.js';

(globalThis as Record<string, unknown>).GPUBufferUsage = {
  MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512,
};

const device = {
  limits: { maxBufferSize: 1 << 30, maxStorageBufferBindingSize: 1 << 30 },
  createBuffer: (desc: GPUBufferDescriptor) => ({ size: desc.size, destroy() {} }),
  createBindGroup: () => ({}),
  queue: { writeBuffer: () => {} },
} as unknown as GPUDevice;
const pipeline = { getUniformBufferSize: () => 256, getBindGroupLayout: () => ({}) } as unknown as Parameters<Scene['appendToBatches']>[2];

/** A 1 m triangle at `at` (f64 world), its positions relative to `origin`, in the colour `grey`. */
function triangle(expressId: number, at: [number, number, number], origin: [number, number, number] = [0, 0, 0], grey = 0.5): MeshData {
  const p = (dx: number, dy: number) => [at[0] - origin[0] + dx, at[1] - origin[1] + dy, at[2] - origin[2]];
  return {
    expressId, modelIndex: 0, color: [grey, grey, grey, 1], origin,
    positions: new Float32Array([...p(0, 0), ...p(1, 0), ...p(0, 1)]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
  } as MeshData;
}

const origins = (scene: Scene) => scene.getBatchedMeshes().map((batch) => batch.origin);

describe('the model frame', () => {
  it('is the same whichever mesh reaches a batch first', () => {
    const meshes = () => [triangle(1, [12.3, 4.5, -6.7], [10, 0, 0]), triangle(2, [-250.75, 3, 80.5], [0, 0, 0], 0.7)];
    const a = new Scene(), b = new Scene();
    a.appendToBatches(meshes(), device, pipeline);
    b.appendToBatches(meshes().reverse(), device, pipeline);
    assert.deepEqual(origins(a), [[0, 0, 0], [0, 0, 0]]);
    assert.deepEqual(origins(b), [[0, 0, 0], [0, 0, 0]]);
  });

  it('keeps the first batch\'s own frame for geometry past its reach (a georeferenced overlay, #6894)', () => {
    const scene = new Scene();
    const far = MODEL_FRAME_REACH + 5000.25;
    scene.appendToBatches([triangle(3, [far, 0, 0])], device, pipeline);
    const [origin] = origins(scene);
    assert.ok(origin && Math.abs(origin[0] - far) < 1, `framed at the mesh, not at the model's origin: ${origin}`);
  });

  it('follows the model\'s translation', () => {
    const scene = new Scene();
    scene.setModelTranslation(0, [100, 0, 0]);
    scene.appendToBatches([triangle(4, [1, 2, 3])], device, pipeline);
    assert.deepEqual(origins(scene), [[100, 0, 0]]);
  });

  it('judges a mesh again once its origin is rewritten in place (a federation RTC rebase, #11907)', () => {
    const mesh = triangle(5, [10, 0, 0]);
    assert.equal(meshesNearFrame([mesh], [0, 0, 0]), true);
    mesh.origin = [5000, 0, 0]; // the same object, now 5 km out: past the model frame's reach
    assert.equal(meshesNearFrame([mesh], [0, 0, 0]), false);
    mesh.positions = new Float32Array([-4990, 0, 0, -4989, 0, 0, -4990, 1, 0]); // and back, through new geometry
    assert.equal(meshesNearFrame([mesh], [0, 0, 0]), true);
  });
});

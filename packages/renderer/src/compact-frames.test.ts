/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { pageFrame, seedCompactFrames, type CompactFrameHost } from './compact-frames.js';
import { automaticBatchOrigin } from './scene-precision.js';

type Vec3 = [number, number, number];

/** A mesh with one triangle spanning `min`..`max` (f32 positions under `origin`). */
function f32Mesh(min: Vec3, max: Vec3, origin?: Vec3, modelIndex = 0): MeshData {
  const o = origin ?? [0, 0, 0];
  const positions = new Float32Array([min[0] - o[0], min[1] - o[1], min[2] - o[2], max[0] - o[0], min[1] - o[1], min[2] - o[2], max[0] - o[0], max[1] - o[1], max[2] - o[2]]);
  return { expressId: 1, modelIndex, color: [1, 1, 1, 1], positions, normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), ...(origin ? { origin } : {}) } as MeshData;
}

/** A compact mesh whose encoder box is `box` (min xyz, max xyz) and `indexCount` indices; its geometry must not be read. */
function compactMesh(box: number[], modelIndex = 0, indexCount = 36): MeshData {
  const payload = { table: new Uint32Array([0, 0, 8, 0, indexCount, 10, 8]), bounds: new Float64Array(box) };
  const mesh = { expressId: 2, modelIndex, color: [1, 1, 1, 1], compact: { payload, row: 0 } } as unknown as MeshData;
  for (const key of ['positions', 'normals', 'indices'] as const) {
    Object.defineProperty(mesh, key, { get: () => { throw new Error(`a compact mesh's ${key} were read`); } });
  }
  return mesh;
}

function host(placed: number[] = []): CompactFrameHost & { asked: MeshData[] } {
  const asked: MeshData[] = [];
  return {
    asked,
    sharedFrameOrigins: new Map(),
    modelTranslations: { isPlaced: (model) => placed.includes(model) },
    splitMeshForStreaming: (mesh) => [mesh],
    bucketFrameOf: (mesh) => { asked.push(mesh); return automaticBatchOrigin([mesh]); },
  };
}

describe('seedCompactFrames', () => {
  it('gives a model the frame the f32 path takes from the same first mesh', () => {
    // The source mesh as the f32 path has it, and the box the encoder writes for it: f64 `origin + position`.
    const source = f32Mesh([2.3, -1.01, 7.777], [5.1, 3.003, 9.25], [1000.25, 2.5, -333.125]);
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = 0; i < 9; i++) {
      const w = source.origin![i % 3] + source.positions[i];
      box[i % 3] = Math.min(box[i % 3], w); box[3 + (i % 3)] = Math.max(box[3 + (i % 3)], w);
    }
    const h = host();
    seedCompactFrames(h, [compactMesh(box), compactMesh([100, 100, 100, 101, 101, 101])]);
    assert.deepEqual(h.sharedFrameOrigins.get(0), automaticBatchOrigin([source]));
  });

  it('asks the bucket path for an f32 first mesh, and keeps a frame already set', () => {
    const h = host();
    const first = f32Mesh([0, 0, 0], [1, 1, 1], undefined, 1);
    h.sharedFrameOrigins.set(0, [9, 9, 9]);
    seedCompactFrames(h, [compactMesh([0, 0, 0, 4, 4, 4], 0), first, compactMesh([50, 0, 0, 52, 1, 1], 1)]);
    assert.deepEqual(h.sharedFrameOrigins.get(0), [9, 9, 9]);
    assert.deepEqual(h.asked, [first]);
    assert.deepEqual(h.sharedFrameOrigins.get(1), automaticBatchOrigin([first]));
  });

  it('skips a textured mesh (it sets no bucket frame) and leaves a placed model to the bucket path', () => {
    const h = host([1]);
    const textured = { ...f32Mesh([40, 0, 0], [41, 1, 1]), uvs: new Float32Array(6), texture: {} } as MeshData;
    seedCompactFrames(h, [textured, compactMesh([0, 0, 0, 2, 2, 2]), compactMesh([0, 0, 0, 2, 2, 2], 1)]);
    assert.deepEqual(h.sharedFrameOrigins.get(0), [1, 1, 1]);
    assert.equal(h.sharedFrameOrigins.has(1), false);
  });

  it('sets nothing for a compact first mesh the bucket path would split for streaming', () => {
    const h = host();
    seedCompactFrames(h, [compactMesh([0, 0, 0, 2, 2, 2], 0, 180_003), compactMesh([10, 0, 0, 12, 2, 2])]);
    assert.equal(h.sharedFrameOrigins.has(0), false);
  });
});

describe('pageFrame', () => {
  const mesh = { modelIndex: 0 } as MeshData;
  const window: Vec3 = [-16 * 1024, -16 * 1024, -16 * 1024];
  it('is the model frame on the 2^-9 lattice', () => {
    const frame: Vec3 = [3.5, 1 / 512, -2];
    assert.deepEqual(pageFrame(new Map([[0, frame]]), mesh, window, 2 ** -10), frame);
    assert.deepEqual(pageFrame(new Map([[0, frame]]), mesh, window, 2 ** -14), frame);
  });
  it('is undefined without a frame, off the lattice, or past the exact f32 range of the page window', () => {
    assert.equal(pageFrame(new Map(), mesh, window, 2 ** -10), undefined);
    assert.equal(pageFrame(new Map([[0, [1 / 1024, 0, 0]]]), mesh, window, 2 ** -10), undefined, 'an authored (#6515) frame off the lattice');
    assert.equal(pageFrame(new Map([[0, [0, 0, 600]]]), mesh, window, 2 ** -14), undefined, '616 m from the window at 2^-14: past 2^23 steps');
    assert.deepEqual(pageFrame(new Map([[0, [0, 0, 600]]]), mesh, window, 2 ** -10), [0, 0, 600], 'the same offset is in range at 2^-10');
  });
});

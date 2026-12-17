/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Witness tests for the time-sliced streaming finalize (#13378): a chunk that
 * throws while building a replacement batch must reject the promise, put the
 * old drawables back, and clear the in-progress flag so later work proceeds.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Scene } from './scene.js';
import type { RenderPipeline } from './pipeline.js';
import type { BatchedMesh } from './types.js';
import type { MeshData } from '@ifc-lite/geometry';

function fakeBatch(id: number): BatchedMesh {
  const buffer = { size: 0, destroy() { /* no-op */ } };
  return { id, colorKey: `c${id}`, vertexBuffer: buffer, indexBuffer: buffer, indexCount: 3, color: [0, 0, 0, 1], expressIds: [] } as unknown as BatchedMesh;
}

const device = {} as GPUDevice;
const pipeline = {} as RenderPipeline;

/** One streamed bucket the finalize re-groups and rebuilds; routing is an identity. */
function seedStreamedBucket(scene: Scene): BatchedMesh {
  const batch = fakeBatch(2);
  const md = { color: [1, 0, 0, 1], positions: new Float32Array(0), indices: new Uint32Array(0), expressId: 1 } as unknown as MeshData;
  scene.buckets.set('keyS', { key: 'keyS', meshData: [md], batchedMesh: batch, vertexBytes: 0 });
  scene.streamedBucketKeys.add('keyS');
  scene.bucketBaseKey = () => 'keyS';
  scene.resolveActiveBucket = (baseKey: string) => baseKey;
  return batch;
}

describe('Scene.finalizeStreamingAsync — chunk failure', () => {
  it('rejects, restores the previous drawables and clears the in-progress flag', async () => {
    const scene = new Scene();
    const fragment = fakeBatch(1);
    const batch = seedStreamedBucket(scene);
    scene.streamingFragments = [fragment];
    scene.batchedMeshes = [batch];
    scene.createBatchedMesh = () => { throw new RangeError('createBuffer failed'); };

    await assert.rejects(scene.finalizeStreamingAsync(device, pipeline, 0), /createBuffer failed/);

    assert.equal(scene.finalizeInProgress, false);
    assert.deepEqual(scene.streamingFragments, [fragment]);
    assert.deepEqual(scene.batchedMeshes, [batch]);
    assert.equal(scene.buckets.get('keyS')?.batchedMesh, batch);
  });

  it('clears the in-progress flag when the synchronous preamble throws', async () => {
    const scene = new Scene();
    scene.streamingFragments = [fakeBatch(1)];
    seedStreamedBucket(scene);
    scene.bucketBaseKey = () => { throw new Error('regroup failed'); };

    await assert.rejects(scene.finalizeStreamingAsync(device, pipeline, 0), /regroup failed/);
    assert.equal(scene.finalizeInProgress, false);
  });
});

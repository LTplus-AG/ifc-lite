/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { Scene } from './scene.js';
import type { RenderPipeline } from './pipeline.js';
import type { Mesh } from './types.js';

const g = globalThis as Record<string, unknown>;
g.GPUBufferUsage ??= {
  MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16,
  VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512,
};
g.GPUTextureUsage ??= {
  COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16,
};
g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };

interface TrackedHandle {
  destroyed: number;
  destroy(): void;
}

function makeTrackedDevice() {
  const buffers: TrackedHandle[] = [];
  const textures: TrackedHandle[] = [];
  const device = {
    limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28 },
    createBuffer: (desc: GPUBufferDescriptor) => {
      const handle: TrackedHandle & { size: number; getMappedRange: () => ArrayBuffer; unmap: () => void } = {
        destroyed: 0,
        size: desc.size,
        destroy() { this.destroyed++; },
        getMappedRange: () => new ArrayBuffer(desc.size),
        unmap() {},
      };
      buffers.push(handle);
      return handle;
    },
    createTexture: () => {
      const handle: TrackedHandle & { createView: () => object } = {
        destroyed: 0,
        destroy() { this.destroyed++; },
        createView: () => ({}),
      };
      textures.push(handle);
      return handle;
    },
    createSampler: () => ({}),
    createBindGroupLayout: () => ({}),
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({ copyBufferToBuffer() {}, finish: () => ({}) }),
    queue: {
      submit() {},
      writeBuffer() {},
      writeTexture() {},
      copyExternalImageToTexture() {},
    },
  } as unknown as GPUDevice;
  return { device, buffers, textures };
}

function makePipeline(): RenderPipeline {
  return {
    getUniformBufferSize: () => 256,
    getBindGroupLayout: () => ({}),
    getUniformBuffer: () => ({}),
    getEntityColorTable: () => undefined,
    createTexturedBindGroup: () => ({}),
    createBindGroup: () => ({}),
  } as unknown as RenderPipeline;
}

function makeFlatMesh(expressId: number, xOffset = 0, triangles = 1): MeshData {
  const positions = new Float32Array(triangles * 9);
  const normals = new Float32Array(triangles * 9);
  const indices = new Uint32Array(triangles * 3);
  for (let t = 0; t < triangles; t++) {
    const baseV = t * 3;
    const baseP = t * 9;
    positions[baseP] = xOffset + t;
    positions[baseP + 1] = 0;
    positions[baseP + 2] = 0;
    positions[baseP + 3] = xOffset + t + 1;
    positions[baseP + 4] = 0;
    positions[baseP + 5] = 0;
    positions[baseP + 6] = xOffset + t;
    positions[baseP + 7] = 1;
    positions[baseP + 8] = 0;
    normals[baseP + 2] = 1;
    normals[baseP + 5] = 1;
    normals[baseP + 8] = 1;
    indices[baseV] = baseV;
    indices[baseV + 1] = baseV + 1;
    indices[baseV + 2] = baseV + 2;
  }
  return {
    expressId,
    positions,
    normals,
    indices,
    color: [0.5, 0.5, 0.5, 1],
  };
}

function makeEmbeddedTexturedMesh(expressId: number, rgba = new Uint8Array([255, 128, 64, 255])): MeshData {
  return {
    ...makeFlatMesh(expressId),
    uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
    texture: { width: 1, height: 1, rgba, repeatS: false, repeatT: false },
  };
}

function makeSharedRefTexturedMesh(expressId: number, textureId: number): MeshData {
  return {
    ...makeFlatMesh(expressId),
    uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
    textureRef: { textureId, url: `images/tex-${textureId}.png`, repeatS: true, repeatT: true },
    textureBitmap: { width: 2, height: 2 } as unknown as ImageBitmap,
  };
}

describe('Scene entity removal GPU & queue safety (#15589, #15590)', () => {
  it('#15589 removes a textured-only entity, GPU buffers, texture, and highlight after releaseGeometryData()', () => {
    const scene = new Scene();
    const { device, buffers, textures } = makeTrackedDevice();
    const pipeline = makePipeline();

    scene.appendToBatches([makeEmbeddedTexturedMesh(77)], device, pipeline);
    assert.equal(scene.getTexturedMeshes().length, 1);
    assert.equal(textures.length, 1);
    assert.equal(buffers.length, 3, 'vertex, index, and uniform buffers');

    let highlightDestroyed = 0;
    const highlightBuf = { destroy() { highlightDestroyed++; } };
    scene.addMesh({
      expressId: 77,
      vertexBuffer: highlightBuf,
      indexBuffer: highlightBuf,
      indexCount: 3,
      transform: { m: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) },
      color: [1, 1, 0, 1],
      hydrated: true,
    } as unknown as Mesh);

    scene.releaseGeometryData();
    assert.equal(scene.isGeometryDataReleased(), true);
    assert.equal(scene.getMeshDataPieces(77), undefined);
    assert.equal(scene.getTexturedMeshes().length, 1);

    const beforePickRev = scene.getPickGeometryRevision();
    assert.equal(scene.removeMeshesForEntities([77]), 1);
    assert.equal(scene.getTexturedMeshes().length, 0);
    assert.equal(scene.getMeshes().length, 0);
    assert.equal(highlightDestroyed, 2);
    assert.ok(scene.getPickGeometryRevision() > beforePickRev, 'pick revision must advance when textured draw is removed');
    assert.deepEqual(buffers.map((b) => b.destroyed), [1, 1, 1], 'vertex, index, and uniform buffers must be destroyed');
    assert.equal(textures[0].destroyed, 1, 'embedded RGBA texture must be released and destroyed');
  });

  it('#15589 removes multi-piece and shared-ref textured draws after releaseGeometryData() with exact refcounting', () => {
    const scene = new Scene();
    const { device, textures } = makeTrackedDevice();
    const pipeline = makePipeline();

    scene.appendToBatches([
      makeSharedRefTexturedMesh(77, 900),
      makeSharedRefTexturedMesh(77, 900),
      makeSharedRefTexturedMesh(78, 900),
    ], device, pipeline);
    assert.equal(scene.getTexturedMeshes().length, 3);
    assert.equal(textures.length, 1);

    scene.releaseGeometryData();

    assert.equal(scene.removeMeshesForEntities([77]), 1);
    assert.deepEqual(scene.getTexturedMeshes().map((tm) => tm.expressId), [78]);
    assert.equal(textures[0].destroyed, 0, 'shared texture survives while entity 78 still references it');

    assert.equal(scene.removeMeshesForEntity(78), true);
    assert.equal(scene.getTexturedMeshes().length, 0);
    assert.equal(textures[0].destroyed, 1, 'shared texture is destroyed when its last post-release entity is removed');
  });

  it('#15590 prunes pending non-compact meshQueue uploads and pending triangle counts before flush', () => {
    const scene = new Scene();
    const { device } = makeTrackedDevice();
    const pipeline = makePipeline();

    scene.queueMeshes([makeFlatMesh(41, 0, 2), makeFlatMesh(42, 10, 1)]);
    assert.equal(scene.hasQueuedMeshes(), true);
    assert.equal(scene.getTriangleCounts()?.get(41), 2);
    assert.equal(scene.getTriangleCounts()?.get(42), 1);

    assert.equal(scene.removeMeshesForEntities([41]), 1);
    assert.equal(scene.getTriangleCounts()?.has(41), false, 'removed queued entity must leave pending triangle counts');
    assert.equal(scene.getTriangleCounts()?.get(42), 1);

    assert.equal(scene.flushPending(device, pipeline, 50), true);
    scene.finalizeStreaming(device, pipeline);

    assert.equal(scene.getMeshDataPieces(41), undefined, 'removed queued entity must not be resurrected by flush');
    assert.equal(scene.getMeshDataPieces(42)?.length, 1);
    const batchIds = scene.getBatchedMeshes().flatMap((batch) => batch.expressIds);
    assert.deepEqual(batchIds, [42]);
    assert.equal(scene.getTriangleCounts()?.has(41), false);
    assert.equal(scene.getTriangleCounts()?.get(42), 1);
  });

  it('#15590 prevents stale queued upload from coexisting with a replacement queued before flush', () => {
    const scene = new Scene();
    const { device } = makeTrackedDevice();
    const pipeline = makePipeline();

    scene.queueMeshes([makeFlatMesh(41, 0, 1), makeFlatMesh(42, 10, 1)]);
    assert.equal(scene.removeMeshesForEntity(41), true);
    scene.queueMeshes([makeFlatMesh(41, 50, 3)]);

    assert.equal(scene.flushPending(device, pipeline, 50), true);
    scene.finalizeStreaming(device, pipeline);

    const pieces41 = scene.getMeshDataPieces(41);
    assert.equal(pieces41?.length, 1, 'only replacement piece for entity 41 should be registered');
    assert.equal(pieces41![0].positions[0], 50);
    assert.equal(scene.getTriangleCounts()?.get(41), 3);
    assert.equal(scene.getTriangleCounts()?.get(42), 1);
  });

  it('#15590 prunes pending tail past non-zero meshQueueReadIndex, deduplicates bulk counts, and preserves color-merged meshes', () => {
    const scene = new Scene();
    const { device } = makeTrackedDevice();
    const pipeline = makePipeline();

    // Queue 514 small meshes; a 0 ms budget drains the first 512-mesh chunk, leaving readIndex = 512 with 513 & 514 pending.
    const batch = Array.from({ length: 514 }, (_, i) => makeFlatMesh(i + 1, i));
    scene.queueMeshes(batch);
    assert.equal(scene.flushPending(device, pipeline, 0), true);
    assert.equal(scene.hasQueuedMeshes(), true);

    assert.equal(scene.removeMeshesForEntities([513, 513, 514]), 2);
    assert.equal(scene.hasQueuedMeshes(), false, 'pruning all remaining pending entries empties the queue');
    assert.equal(scene.flushPending(device, pipeline, 50), false);
    assert.equal(scene.getMeshDataPieces(513), undefined);
    assert.equal(scene.getMeshDataPieces(514), undefined);
    assert.equal(scene.getMeshDataPieces(1)?.length, 1);

    // Color-merged mesh hosting multiple entities stays queued for the surviving entity.
    const shared: MeshData = {
      ...makeFlatMesh(0, 0, 2),
      entityIds: new Uint32Array([601, 601, 601, 602, 602, 602]),
    };
    scene.queueMeshes([shared]);
    assert.equal(scene.removeMeshesForEntity(601), false);
    assert.equal(scene.getTriangleCounts()?.has(601), false);
    assert.equal(scene.getTriangleCounts()?.get(602), 1);
    assert.equal(scene.flushPending(device, pipeline, 50), true);
    assert.equal(scene.getMeshDataPieces(602)?.length, 1);
  });
});

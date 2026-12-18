/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { Scene } from './scene.js';
import type { PrecisionBucket } from './scene-bucket-routing.js';
import type { Mesh } from './types.js';

function makeMeshData(
  expressId: number,
  color: [number, number, number, number] = [0.6, 0.6, 0.6, 1],
  extra: Partial<MeshData> = {},
): MeshData {
  return {
    expressId,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    color,
    ...extra,
  };
}

function makeStubBuffer(onDestroy: () => void): GPUBuffer {
  return {
    __brand: 'GPUBuffer',
    label: '',
    size: 0,
    usage: 0,
    mapState: 'unmapped',
    mapAsync: async () => undefined,
    getMappedRange: () => new ArrayBuffer(0),
    unmap: () => undefined,
    destroy: () => {
      onDestroy();
      return undefined;
    },
  };
}

function makeGpuMesh(expressId: number, opts: { hydrated?: boolean; modelIndex?: number; geometryItemId?: number } = {}) {
  const destroyOrder: Array<'vertex' | 'index'> = [];
  const vertexBuffer = makeStubBuffer(() => destroyOrder.push('vertex'));
  const indexBuffer = makeStubBuffer(() => destroyOrder.push('index'));
  const mesh: Mesh = {
    expressId,
    vertexBuffer,
    indexBuffer,
    indexCount: 3,
    transform: { m: new Float32Array(16) },
    color: [1, 1, 1, 1],
    hydrated: opts.hydrated,
    modelIndex: opts.modelIndex,
    geometryItemId: opts.geometryItemId,
  };
  return { mesh, getDestroyOrder: () => destroyOrder };
}

describe('Scene flat MeshData registry and hydrated mesh disposal', () => {
  it('registers, merges, extracts per-entity pieces, and filters by modelIndex/itemId', () => {
    const scene = new Scene();
    const p1 = makeMeshData(10, [0.5, 0.5, 0.5, 1], { modelIndex: 0, geometryItemId: 100 });
    const p2 = makeMeshData(10, [0.5, 0.5, 0.5, 1], { modelIndex: 0, geometryItemId: 200 });
    const pOtherModel = makeMeshData(10, [0.2, 0.4, 0.6, 1], { modelIndex: 1, geometryItemId: 100 });
    scene.addMeshData(p1);
    scene.addMeshData(p2);
    scene.addMeshData(pOtherModel);

    assert.equal(scene.hasMeshData(10, 0), true);
    assert.equal(scene.hasMeshData(10, 2), false);

    const merged = scene.getMeshData(10, 0);
    assert.ok(merged);
    assert.equal(merged.indices.length, 6);

    const filtered = scene.getMeshDataPieces(10, 0, 200);
    assert.equal(filtered?.length, 1);
    assert.equal(filtered?.[0].geometryItemId, 200);

    // Color-merged mesh registers once per unique entityId and extracts per-entity vertices.
    const batch = makeMeshData(0, [0.8, 0.2, 0.2, 1], {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 0, 3, 0, 0, 2, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
      entityIds: new Uint32Array([50, 50, 50, 51, 51, 51]),
    });
    scene.addMeshData(batch);
    assert.equal(scene.hasMeshData(50), true);
    assert.equal(scene.hasMeshData(51), true);
    const extracted51 = scene.getMeshData(51);
    assert.ok(extracted51);
    assert.equal(extracted51.expressId, 51);
    assert.equal(extracted51.indices.length, 3);
    assert.deepEqual(Array.from(extracted51.positions), [2, 0, 0, 3, 0, 0, 2, 1, 0]);

    // Flat iteration deduplicates the shared color-merged batch.
    const flatVisited: MeshData[] = [];
    for (const piece of scene.iterateFlatMeshData()) flatVisited.push(piece);
    assert.equal(flatVisited.length, 4);
    assert.equal(flatVisited.filter((m) => m.entityIds === batch.entityIds).length, 1);

    // Visibility budget check stops cleanly and respects hidden/isolated sets.
    assert.equal(scene.visibleMeshDataEntitiesExceed(2), true);
    assert.equal(scene.visibleMeshDataEntitiesExceed(1, new Set([10, 50])), false);
    assert.equal(scene.visibleMeshDataEntitiesExceed(0, null, new Set([51])), true);
  });

  it('disposes only non-kept hydrated meshes and preserves subclass removeMeshesWhere dispatch', () => {
    let overrideCalls = 0;
    class TrackingScene extends Scene {
      override removeMeshesWhere(remove: (mesh: Mesh) => boolean): number {
        overrideCalls += 1;
        return super.removeMeshesWhere(remove);
      }
    }

    const scene = new TrackingScene();
    const authored = makeGpuMesh(1, { hydrated: false, modelIndex: 0 });
    const keptItem = makeGpuMesh(2, { hydrated: true, modelIndex: 0, geometryItemId: 7 });
    const staleItem = makeGpuMesh(2, { hydrated: true, modelIndex: 0, geometryItemId: 8 });
    const otherModel = makeGpuMesh(2, { hydrated: true, modelIndex: 1, geometryItemId: 7 });
    scene.meshes = [authored.mesh, keptItem.mesh, staleItem.mesh, otherModel.mesh];

    const removed = scene.disposeHydratedMeshesExcept(new Set([2]), 0, 2, 7);
    assert.equal(overrideCalls, 1);
    assert.equal(removed, 2);
    assert.deepEqual(scene.meshes, [authored.mesh, keptItem.mesh]);
    assert.deepEqual(authored.getDestroyOrder(), []);
    assert.deepEqual(keptItem.getDestroyOrder(), []);
    assert.deepEqual(staleItem.getDestroyOrder(), ['vertex', 'index']);
    assert.deepEqual(otherModel.getDestroyOrder(), ['vertex', 'index']);

    // When nothing is removed, the meshes array identity stays untouched.
    const arrayRef = scene.meshes;
    assert.equal(scene.removeMeshesWhere(() => false), 0);
    assert.equal(scene.meshes, arrayRef);
  });

  it('reads live meshDataMap/meshes references after collection replacement', () => {
    const scene = new Scene();
    scene.addMeshData(makeMeshData(1));
    scene.meshDataMap = new Map();
    scene.addMeshData(makeMeshData(2));
    assert.equal(scene.hasMeshData(1), false);
    assert.equal(scene.hasMeshData(2), true);
  });

  it('reads live meshDataBucket during forEachFlatMeshData when visit clears the scene', () => {
    const scene = new Scene();
    const first = makeMeshData(7, [0.5, 0.5, 0.5, 1], { geometryItemId: 1 });
    const second = makeMeshData(7, [0.5, 0.5, 0.5, 1], { geometryItemId: 2 });
    scene.addMeshData(first);
    scene.addMeshData(second);
    const stored = scene.getMeshDataPieceList(7)!;
    assert.equal(stored.length, 2);
    const bucket: PrecisionBucket = {
      key: 'bucket-0',
      meshData: [...stored],
      batchedMesh: null,
      vertexBytes: 0,
    };
    scene.meshDataBucket.set(stored[0], bucket);
    scene.meshDataBucket.set(stored[1], bucket);

    const visitedIds: Array<number | undefined> = [];
    scene.forEachFlatMeshData((piece) => {
      visitedIds.push(piece.geometryItemId);
      scene.clear();
    });
    assert.deepEqual(visitedIds, [1]);
  });
});

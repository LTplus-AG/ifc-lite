/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `materializeShardOccurrences` must give a decoded shard's occurrences exactly
 * as the scene materializes the same shard after upload: released-geometry
 * readback (#10264) measures and exports them, so any transform, anchor or
 * selection drift would be a wrong answer.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DecodedInstancedShard, MeshData } from '@ifc-lite/geometry';
import { Scene } from './scene.js';
import { materializeShardOccurrences } from './scene-instance-materialization.js';

(globalThis as Record<string, unknown>).GPUBufferUsage = { COPY_DST: 1, INDEX: 2, VERTEX: 4 };

function device(): GPUDevice {
  return {
    limits: { maxBufferSize: 1 << 30, maxStorageBufferBindingSize: 1 << 30 },
    createBuffer: ({ size }: { size: number }) => {
      const bytes = new ArrayBuffer(size);
      return { size, getMappedRange: () => bytes, unmap() {}, destroy() {} };
    },
    queue: { writeBuffer() {} },
  } as unknown as GPUDevice;
}

/** Two templates; a rotated + far-translated occurrence, a plain one, and a transparent one. */
function shard(): DecodedInstancedShard {
  const c = Math.cos(0.7), s = Math.sin(0.7);
  return {
    carriesItemIds: true,
    templates: [
      { positions: Float32Array.from([-1, 0, -1, 1, 0, -1, 0, 0, 1]), normals: Float32Array.from([0, -1, 0, 0, -1, 0, 0, -1, 0]),
        indices: Uint32Array.from([0, 1, 2]), origin: [2_600_000.1, 1_200_000.3, 431.7] }, // not f32-representable: narrowing would show
      { positions: Float32Array.from([0, 0, 0, 2, 0, 0, 0, 2, 0, 2, 2, 0]), normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: Uint32Array.from([0, 1, 2, 1, 3, 2]), origin: [0, 0, 0] },
    ],
    instances: [
      { templateIndex: 0, entityId: 11, itemId: 911, color: [0.2, 0.4, 0.6, 1],
        transform: Float32Array.from([c, -s, 0, 12.5, s, c, 0, -3.25, 0, 0, 1, 7, 0, 0, 0, 1]) },
      { templateIndex: 1, entityId: 12, color: [1, 1, 1, 1], transform: Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) },
      { templateIndex: 1, entityId: 13, color: [1, 1, 1, 0.3], transform: Float32Array.from([1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) },
    ],
  };
}

const view = (m: MeshData) => ({ expressId: m.expressId, modelIndex: m.modelIndex, positions: [...m.positions], normals: [...m.normals],
  indices: [...m.indices], origin: m.origin, color: m.color, geometryItemId: m.geometryItemId,
  fenceIsIndices: m.appearanceSource?.indices === m.indices, sourceIsIndices: m.appearanceSource?.sourceIndices === m.indices });

describe('materializeShardOccurrences', () => {
  it('equals the scene materialization of the same uploaded shard, model-local and opaque only', () => {
    const scene = new Scene();
    scene.addInstancedShard(device(), shard(), 3);
    const fromScene = [11, 12, 13].flatMap((id) => scene.getInstancedMeshDataPieces(id) ?? []);
    const backed = materializeShardOccurrences(shard(), 3, 'readback:');
    assert.deepEqual(backed.map(view), fromScene.map(view));
    assert.equal(backed.some((m) => m.expressId === 13), false, 'transparent occurrences go the flat route, as on upload');
    assert.ok(backed.every((m) => m.occurrenceKey?.startsWith('readback:')), 'keys never collide with the scene cache');
    assert.equal(backed[0].geometryItemId, 911);
    assert.ok(Math.abs(backed[0].origin![0]) > 1e6, 'the f64 anchor is kept, not narrowed through the f32 matrix');
    for (const v of backed[0].origin!.slice(0, 2)) assert.notEqual(v, Math.fround(v), 'sub-f32 precision survives (f32 spacing is 0.25 m here)');
  });

  it('r4649781982 a byte budget refuses BEFORE the occurrence that would cross it is expanded', () => {
    // Entity 11: template 0, 9 + 9 floats and 3 indices = 84 bytes. Entity 12: template 1, 120 bytes.
    assert.throws(() => materializeShardOccurrences(shard(), 0, 'k', undefined, 84), RangeError, 'the second occurrence would cross 84 bytes');
    assert.deepEqual(materializeShardOccurrences(shard(), 0, 'k', undefined, 204).map((m) => m.expressId), [11, 12], 'an exact fit is whole');
    assert.throws(() => materializeShardOccurrences(shard(), 0, 'k', undefined, Number.NaN), RangeError, 'NaN is no budget');
  });

  it('turns the normal of a sloped face as the face itself turns, also when the scale differs per axis or mirrors (#14909)', () => {
    // A 45 degree slope around x: corners (0,0,0), (1,0,0), (0,1,1), outside (0,-1,1).
    const slope = (transform: number[]): DecodedInstancedShard => ({ carriesItemIds: false,
      templates: [{ positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 1]), normals: Float32Array.from([0, -1, 1, 0, -1, 1, 0, -1, 1].map((v) => v / Math.SQRT2 || 0)),
        indices: Uint32Array.from([0, 1, 2]), origin: [0, 0, 0] }],
      instances: [{ templateIndex: 0, entityId: 11, color: [1, 1, 1, 1], transform: Float32Array.from(transform) }] });
    const cases: Array<[string, number[], number]> = [
      ['height scaled by 3', [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 3, 0, 0, 0, 0, 1], 1],
      ['mirrored in x', [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], -1],
    ];
    for (const [name, transform, winding] of cases) {
      const [piece] = materializeShardOccurrences(slope(transform), 0, 'k');
      const p = piece.positions, edge = (i: number) => [p[i * 3] - p[0], p[i * 3 + 1] - p[1], p[i * 3 + 2] - p[2]];
      const u = edge(1), v = edge(2);
      const face = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]].map((c) => c * winding);
      const length = Math.hypot(...face);
      for (let k = 0; k < 9; k++) assert.ok(Math.abs(piece.normals[k] - face[k % 3] / length) < 1e-6, `${name}: normal ${[...piece.normals.slice(0, 3)]}, face ${face.map((c) => c / length)}`);
    }
  });

  it('keeps normals square to the face, outward and of length 1 under an uneven stretch (#14962)', () => {
    // A 45 degree face between x and y, outside (1,1,0). The point matrix is off by 36.9 and 82.4 degrees here.
    const h = Math.SQRT1_2;
    for (const [sx, sy, sz] of [[2, 1, 1], [3, 0.2, 1]]) {
      const [piece] = materializeShardOccurrences({ carriesItemIds: false,
        templates: [{ positions: Float32Array.from([0, 0, 0, 1, -1, 0, 0, 0, -1]), normals: Float32Array.from([h, h, 0, h, h, 0, h, h, 0]),
          indices: Uint32Array.from([0, 1, 2]), origin: [0, 0, 0] }],
        instances: [{ templateIndex: 0, entityId: 11, color: [1, 1, 1, 1], transform: Float32Array.from([sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, sz, 0, 0, 0, 0, 1]) }] }, 0, 'k');
      const p = piece.positions, u = [p[3] - p[0], p[4] - p[1], p[5] - p[2]], v = [p[6] - p[0], p[7] - p[1], p[8] - p[2]];
      const face = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], length = Math.hypot(...face);
      for (let i = 0; i < 9; i += 3) {
        const n = piece.normals.subarray(i, i + 3), cosine = (n[0] * face[0] + n[1] * face[1] + n[2] * face[2]) / length;
        assert.ok(Math.abs(Math.hypot(...n) - 1) < 1e-6, `${sx} x ${sy} x ${sz}: length ${Math.hypot(...n)}`);
        assert.ok(cosine > 1 - 1e-6, `${sx} x ${sy} x ${sz}: off by ${(Math.acos(cosine) * 180 / Math.PI).toFixed(1)} degrees`);
      }
    }
  });

  it('limits work to the wanted entities', () => {
    assert.deepEqual(materializeShardOccurrences(shard(), 0, 'k', (id) => id === 12).map((m) => m.expressId), [12]);
  });

  it('iterateInstancedPieces yields template-local geometry and transforms without copying arrays (#12881)', () => {
    const scene = new Scene();
    const s = shard();
    scene.addInstancedShard(device(), s, 3);
    assert.equal(typeof scene.iterateInstancedPieces, 'function');
    const first = Array.from(scene.iterateInstancedPieces());
    const second = Array.from(scene.iterateInstancedPieces());
    assert.equal(first.length, 2);
    assert.equal(second.length, 2);
    // Repeated walks reuse the exact template typed arrays — zero world-space array copies.
    for (let i = 0; i < first.length; i++) {
      assert.equal(first[i].positions, second[i].positions);
      assert.equal(first[i].normals, second[i].normals);
      assert.equal(first[i].indices, second[i].indices);
    }
    // Transforming template-local vertices by linear + origin matches getInstancedMeshDataPieces.
    const materialized = [11, 12].flatMap((id) => scene.getInstancedMeshDataPieces(id) ?? []);
    assert.equal(first.length, materialized.length);
    for (let idx = 0; idx < first.length; idx++) {
      const piece = first[idx];
      const mat = materialized[idx];
      assert.equal(piece.expressId, mat.expressId);
      assert.equal(piece.modelIndex, mat.modelIndex);
      assert.deepEqual(piece.origin, mat.origin);
      assert.deepEqual(piece.color, mat.color);
      assert.equal(piece.geometryItemId, mat.geometryItemId);
      const [m0, m1, m2, m4, m5, m6, m8, m9, m10] = piece.linear;
      for (let k = 0; k < piece.positions.length; k += 3) {
        const x = piece.positions[k], y = piece.positions[k + 1], z = piece.positions[k + 2];
        assert.ok(Math.abs((m0 * x + m4 * y + m8 * z) - mat.positions[k]) < 1e-5);
        assert.ok(Math.abs((m1 * x + m5 * y + m9 * z) - mat.positions[k + 1]) < 1e-5);
        assert.ok(Math.abs((m2 * x + m6 * y + m10 * z) - mat.positions[k + 2]) < 1e-5);
      }
    }
    // f64 canonical anchor precision survives on the rotated far-translated occurrence.
    for (const v of first[0].origin.slice(0, 2)) assert.notEqual(v, Math.fround(v));
  });

  it('getInstancedClashSnapshot exposes live templates/entityMap without copying and empties after releaseGeometryData', () => {
    const scene = new Scene();
    scene.addInstancedShard(device(), shard(), 3);
    const snap = scene.getInstancedClashSnapshot();
    assert.equal(snap.entityMap.size, 2);
    assert.equal(snap.isSuppressed(11), false);
    const occ11 = snap.entityMap.get(11);
    assert.ok(occ11 && occ11.length === 1);
    const tpl = snap.templates[occ11[0].templateIndex];
    assert.ok(tpl && tpl.positions.length === 9 && tpl.indices.length === 3);
    assert.equal(tpl.modelIndex, 3);
    // Repeated reads share the exact template buffer references (zero copies).
    assert.equal(scene.getInstancedClashSnapshot().templates[occ11[0].templateIndex]?.positions, tpl.positions);

    // Clearing and loading a fresh shard resets both containers in place so a
    // retained snapshot never mixes old-model templates with new occurrences.
    scene.clear();
    assert.equal(snap.templates.length, 0);
    assert.equal(snap.entityMap.size, 0);
    const secondShard = shard();
    secondShard.instances[0].entityId = 99;
    scene.addInstancedShard(device(), secondShard, 7);
    const occ99 = snap.entityMap.get(99);
    assert.ok(occ99 && occ99.length === 1);
    assert.equal(snap.templates[occ99[0].templateIndex]?.modelIndex, 7);

    scene.releaseGeometryData();
    const afterRelease = scene.getInstancedClashSnapshot();
    assert.equal(afterRelease.templates.length, 0);
    assert.equal(afterRelease.entityMap.size, 0);
  });
});

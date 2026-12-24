/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The order of the triangles of mirrored copies. A shard whose templates are in
 * their own order says so; its mirrored copies are turned over, whatever their
 * normals look like. A shard that does not say keeps the template's order.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DecodedInstancedShard, MeshData } from '@ifc-lite/geometry';
import type { InstanceFrame } from './instance-frame.js';
import { materializeShardOccurrences } from './scene-instance-materialization.js';
import { Scene } from './scene.js';

(globalThis as Record<string, unknown>).GPUBufferUsage = { COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64 };

type Template = DecodedInstancedShard['templates'][number];

/** A closed 1 x 1 x 0.001 box with four corners per face, in counter-clockwise order. `normal` gives a face's normal by its true one. */
function thinBox(normal: (outward: number[]) => number[]): Template {
  const positions: number[] = [], normals: number[] = [], indices: number[] = [];
  const size = [1, 1, 0.001];
  for (let axis = 0; axis < 3; axis++) for (const side of [0, 1]) {
    const u = (axis + 1) % 3, v = (axis + 2) % 3, base = positions.length / 3;
    const corners = side ? [[0, 0], [1, 0], [1, 1], [0, 1]] : [[0, 0], [0, 1], [1, 1], [1, 0]];
    const outward = [0, 0, 0];
    outward[axis] = side ? 1 : -1;
    for (const [a, b] of corners) {
      const p = [0, 0, 0];
      p[axis] = side * size[axis]; p[u] = a * size[u]; p[v] = b * size[v];
      positions.push(...p);
      normals.push(...normal(outward));
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { positions: Float32Array.from(positions), normals: Float32Array.from(normals), indices: Uint32Array.from(indices), origin: [0, 0, 0] };
}

const scale = (x: number, y: number, z: number) => Float32Array.from([x, 0, 0, 5, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1]);

function shard(templates: Template[], placed: [template: number, transform: Float32Array][], extra: Partial<DecodedInstancedShard> = {}): DecodedInstancedShard {
  return {
    carriesItemIds: false, templates, ...extra,
    instances: placed.map(([templateIndex, transform], i) => ({ templateIndex, entityId: 10 + i, color: [1, 1, 1, 1], transform })),
  };
}

/** Positive when the triangles face outward. */
function signedVolume({ positions: p, indices }: MeshData): number {
  let volume = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [...indices.subarray(t, t + 3)].map((i) => i * 3);
    volume += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1])
      + p[a + 1] * (p[b + 2] * p[c] - p[b] * p[c + 2])
      + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return volume / 6;
}

const near = (got: number, want: number, what: string) => assert.ok(Math.abs(got - want) < 1e-6, `${what}: volume ${got}, expected ${want}`);

const NORMALS: [string, (outward: number[]) => number[]][] = [
  ['true normals', (n) => n],
  ['zero normals', () => [0, 0, 0]],
  // The two broad faces cancel out and the narrow sides say nothing.
  ['both broad faces downward', (n) => (n[2] === 0 ? [0, 0, 0] : [0, 0, -1])],
];

function mockDevice(): GPUDevice {
  const buffer = ({ size }: GPUBufferDescriptor) => {
    const data = new ArrayBuffer(size);
    return { size, getMappedRange: () => data, unmap() {}, destroy() {} };
  };
  return {
    limits: { maxBufferSize: 1 << 30, maxStorageBufferBindingSize: 1 << 30 },
    createBuffer: buffer, createBindGroup: () => ({}), queue: { writeBuffer() {} },
  } as unknown as GPUDevice;
}

describe('triangle order of mirrored copies', () => {
  for (const [name, normal] of NORMALS) {
    it(`a thin box with ${name} faces outward in every copy`, () => {
      const box = thinBox(normal);
      const before = [...box.indices];
      const [plain, stretched, mirrored, twice] = materializeShardOccurrences(shard([box],
        [[0, scale(1, 1, 1)], [0, scale(3, 0.2, 1)], [0, scale(-3, 0.2, 1)], [0, scale(-3, -0.2, 1)]], { ownOrder: true }), 0, 'k');
      near(signedVolume(plain), 0.001, 'plain');
      near(signedVolume(stretched), 0.0006, 'stretched');
      near(signedVolume(mirrored), 0.0006, 'mirrored');
      near(signedVolume(twice), 0.0006, 'mirrored twice');
      assert.deepEqual([...box.indices], before, 'the template is untouched');
    });
  }

  it('mirrored copies share one array, which is also their fence', () => {
    const box = thinBox((n) => n);
    const [plain, first, second] = materializeShardOccurrences(
      shard([box], [[0, scale(1, 1, 1)], [0, scale(-1, 1, 1)], [0, scale(1, 1, -2)]], { ownOrder: true }), 0, 'k');
    assert.equal(plain.indices, box.indices);
    assert.notEqual(first.indices, box.indices);
    assert.equal(first.indices, second.indices);
    for (const mesh of [plain, first, second]) {
      assert.equal(mesh.appearanceSource?.indices, mesh.indices);
      assert.equal(mesh.appearanceSource?.sourceIndices, mesh.indices);
    }
  });

  it('templates that share one index array do not decide for each other', () => {
    const indices = Uint32Array.from([0, 1, 2]);
    const normals = Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1]);
    const at = (positions: number[]): Template => ({ positions: Float32Array.from(positions), normals, indices, origin: [0, 0, 0] });
    const templates = [at([0, 0, 0, 1, 0, 0, 0, 1, 0]), at([0, 0, 0, -1, 0, 0, 0, 1, 0])];
    for (const order of [[0, 1], [1, 0]]) {
      const meshes = materializeShardOccurrences(shard(templates, order.map((t) => [t, scale(-1, 1, 1)]), { ownOrder: true }), 0, 'k');
      for (const mesh of meshes) assert.deepEqual([...mesh.indices], [0, 2, 1]);
      assert.deepEqual([...indices], [0, 1, 2]);
    }
  });

  it('a shard without the mark keeps the order of its template, as before', () => {
    const box = thinBox((n) => n);
    for (const mesh of materializeShardOccurrences(shard([box], [[0, scale(1, 1, 1)], [0, scale(-3, 0.2, 1)]]), 0, 'k')) {
      assert.equal(mesh.indices, box.indices);
    }
  });

  it('the scene hands out the same order, keyed or not, and joins no records that read it differently', () => {
    const device = mockDevice();
    const box = thinBox(() => [0, 0, 0]);
    const mirrored: [number, Float32Array][] = [[0, scale(-3, 0.2, 1)]];
    for (const templateKeys of [undefined, ['21:7']]) {
      const scene = new Scene();
      const keyed = templateKeys ? { templateKeys } : {};
      scene.addInstancedShard(device, shard([box], mirrored, { ownOrder: true, ...keyed }));
      const [piece] = scene.iterateInstancedPieces();
      const [mesh] = scene.getInstancedMeshDataPieces(10) ?? [];
      near(signedVolume(mesh), 0.0006, 'materialized');
      assert.equal(piece.indices, mesh.indices, 'both ways out agree');
      scene.addInstancedShard(device, shard([box], mirrored, keyed));
      assert.equal(scene.getInstancedTemplates().length, 2);
    }
  });

  it('keeps mirrored copies outward with a model alignment frame', () => {
    const assertNormalsOutward = ({ positions: p, normals: n, indices }: MeshData, what: string): void => {
      for (let t = 0; t < indices.length; t += 3) {
        const [a, b, c] = [indices[t] * 3, indices[t + 1] * 3, indices[t + 2] * 3];
        const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
        const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
        const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
        for (const k of [a, b, c]) {
          const d = n[k] * fx + n[k + 1] * fy + n[k + 2] * fz;
          assert.ok(d > 0, `${what}: normal opposes face (dot ${d})`);
        }
      }
    };
    const device = mockDevice();
    const box = thinBox((n) => n);
    const s = shard([box], [[0, scale(1, 1, 1)], [0, scale(-3, 0.2, 1)]], { ownOrder: true });

    // Rotated + unevenly stretched positive-det frame (det = 2 * 2 * 0.5 = 2).
    const c = Math.cos(Math.PI / 6) * 2, sn = Math.sin(Math.PI / 6) * 2;
    const stretchedFrame: InstanceFrame = { map: (x, y, z) => [c * x + sn * z + 100, 0.5 * y + 5, -sn * x + c * z - 50] };
    // Mirroring frame (det = -1): flips plain -> mirrored and mirrored -> double-mirrored.
    const mirrorFrame: InstanceFrame = { map: (x, y, z) => [-x + 10, y, z] };

    for (const [label, frame, plainVol, mirroredVol, mirroredKeepsTemplate] of [
      ['stretched frame', stretchedFrame, 0.002, 0.0012, false],
      ['mirroring frame', mirrorFrame, 0.001, 0.0006, true],
    ] as const) {
      const [plain, mirrored] = materializeShardOccurrences(s, 0, 'k', undefined, undefined, frame);
      near(signedVolume(plain), plainVol, `${label} shard plain`);
      near(signedVolume(mirrored), mirroredVol, `${label} shard mirrored`);
      assertNormalsOutward(plain, `${label} shard plain`);
      assertNormalsOutward(mirrored, `${label} shard mirrored`);
      assert.equal(mirrored.indices === box.indices, mirroredKeepsTemplate, `${label} mirrored index sharing`);

      const scene = new Scene();
      scene.addInstancedShard(device, s, 1);
      assert.equal(scene.setModelInstanceFrame(1, frame), true);
      const [scenePlain] = scene.getInstancedMeshDataPieces(10) ?? [];
      const [sceneMirrored] = scene.getInstancedMeshDataPieces(11) ?? [];
      near(signedVolume(scenePlain), plainVol, `${label} scene plain`);
      near(signedVolume(sceneMirrored), mirroredVol, `${label} scene mirrored`);
      assertNormalsOutward(scenePlain, `${label} scene plain`);
      assertNormalsOutward(sceneMirrored, `${label} scene mirrored`);
    }
  });
});

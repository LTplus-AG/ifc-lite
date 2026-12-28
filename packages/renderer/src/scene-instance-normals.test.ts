/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Normals of copies whose placement stretches unevenly or mirrors. The shape
 * is a wedge: its slanted face is what a box would hide.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DecodedInstancedShard, MeshData } from '@ifc-lite/geometry';
import { materializeShardOccurrences } from './scene-instance-materialization.js';

type V = [number, number, number];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** A closed wedge with one normal per face, outward, in counter-clockwise order. */
function wedge(): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } {
  const [a, b, c, d, e, f]: V[] = [[0, 0, 0], [2, 0, 0], [0, 1, 0], [0, 0, 1], [2, 0, 1], [0, 1, 1]];
  const faces: V[][] = [[a, c, b], [d, e, f], [a, b, e, d], [a, d, f, c], [b, c, f, e]];
  const positions: number[] = [], normals: number[] = [], indices: number[] = [];
  for (const face of faces) {
    const base = positions.length / 3;
    const n = cross(face[1].map((x, i) => x - face[0][i]) as V, face[2].map((x, i) => x - face[0][i]) as V);
    for (const p of face) { positions.push(...p); normals.push(...n.map(x => x / Math.hypot(...n))); }
    for (let i = 2; i < face.length; i++) indices.push(base, base + i - 1, base + i);
  }
  return { positions: Float32Array.from(positions), normals: Float32Array.from(normals), indices: Uint32Array.from(indices) };
}

const reversed = (indices: Uint32Array) => Uint32Array.from(indices, (_, i) => indices[i + [0, 1, -1][i % 3]]);

const diagonal = (x: number, y: number, z: number) => Float32Array.from([x, 0, 0, 5, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1]);

function copies(template: ReturnType<typeof wedge>, transforms: Float32Array[]): MeshData[] {
  const shard: DecodedInstancedShard = {
    carriesItemIds: false,
    templates: [{ ...template, origin: [0, 0, 0] }],
    instances: transforms.map((transform, i) => ({ templateIndex: 0, entityId: 10 + i, color: [1, 1, 1, 1], transform })),
  };
  return materializeShardOccurrences(shard, 0, 'k');
}

/**
 * Every corner's normal has unit length, stands square to its triangle and
 * points away from the middle of the wedge. The order of the triangles is not
 * looked at: the normals must be right whichever way they are listed.
 */
function assertNormalsOutward(mesh: MeshData): void {
  const at = (array: Float32Array, i: number) => [...array.subarray(i * 3, i * 3 + 3)] as V;
  const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const count = mesh.positions.length / 3;
  const middle: V = [0, 0, 0];
  for (let i = 0; i < count; i++) at(mesh.positions, i).forEach((x, k) => { middle[k] += x / count; });
  assert.equal(mesh.indices.length, 24);
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const corners = [...mesh.indices.subarray(t, t + 3)];
    const [a, b, c] = corners.map(i => at(mesh.positions, i));
    const g = cross(b.map((x, i) => x - a[i]) as V, c.map((x, i) => x - a[i]) as V);
    const outward = dot(g, a.map((x, i) => x - middle[i]) as V) < 0 ? -1 : 1;
    for (const i of corners) {
      const n = at(mesh.normals, i);
      const cosine = outward * dot(n, g) / Math.hypot(...g);
      assert.ok(Math.abs(Math.hypot(...n) - 1) < 1e-6, `triangle ${t / 3}: length of normal ${n}`);
      assert.ok(cosine > 0.99999, `triangle ${t / 3}: cosine ${cosine} between normal ${n} and the outside of its face`);
    }
  }
}

const PLACEMENTS = [
  { name: 'unchanged', transform: diagonal(1, 1, 1) },
  { name: 'stretched 3 x 0.2 x 1', transform: diagonal(3, 0.2, 1) },
  { name: 'mirrored', transform: diagonal(-1, 1, 1) },
  { name: 'mirrored and stretched', transform: diagonal(3, -0.2, 1) },
];

describe('normals of copies that stretch or mirror', () => {
  for (const { name, transform } of PLACEMENTS) {
    it(`${name}: square to the faces and outward`, () => {
      const own = wedge();
      // The engine hands templates over in both orders (a mirrored copy taken back keeps its own).
      for (const template of [own, { ...own, indices: reversed(own.indices) }]) {
        const [mesh] = copies(template, [transform]);
        assertNormalsOutward(mesh);
      }
    });
  }
});

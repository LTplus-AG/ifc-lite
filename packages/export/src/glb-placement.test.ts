/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { loadGLBToMeshData } from '@ifc-lite/cache';
import { describe, expect, it } from 'vitest';
import { parseGLBToMeshData } from './glb.js';

const TRIANGLE = [0, 0, 0, 1, 0, 0, 0, 2, 0];

/** One triangle with 16-bit indices, the layout our Rust writer uses. */
function glb(nodes: unknown[], primitives = 1, normal = [0, 0, 1]): Uint8Array {
  const bin = new Uint8Array(80);
  bin.set(new Uint8Array(new Float32Array([...TRIANGLE, ...normal, ...normal, ...normal]).buffer), 0);
  bin.set(new Uint8Array(new Uint16Array([0, 1, 2]).buffer), 72);
  const json = {
    asset: { version: '2.0' },
    nodes,
    meshes: [{
      primitives: Array.from({ length: primitives }, (_, material) => (
        { attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material })),
    }],
    materials: Array.from({ length: primitives }, (_, i) => (
      { pbrMetallicRoughness: { baseColorFactor: [i, 0, 1, 0.5] } })),
    accessors: [
      { bufferView: 0, byteOffset: 0, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 0, byteOffset: 36, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 1, byteOffset: 0, componentType: 5123, count: 3, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 72, byteStride: 12 },
      { buffer: 0, byteOffset: 72, byteLength: 6 },
    ],
    buffers: [{ byteLength: 80 }],
  };
  const text = new TextEncoder().encode(JSON.stringify(json));
  const jsonLength = Math.ceil(text.length / 4) * 4;
  const out = new Uint8Array(12 + 8 + jsonLength + 8 + bin.length).fill(0x20);
  const words = new DataView(out.buffer);
  [0x46546c67, 2, out.length, jsonLength, 0x4e4f534a].forEach((w, i) => words.setUint32(i * 4, w, true));
  out.set(text, 20);
  words.setUint32(20 + jsonLength, bin.length, true);
  words.setUint32(24 + jsonLength, 0x004e4942, true);
  out.set(bin, 28 + jsonLength);
  return out;
}

/** Corners in the world, triangle by triangle. */
function world(mesh: ReturnType<typeof parseGLBToMeshData>[number]): number[][] {
  const o = mesh.origin ?? [0, 0, 0];
  return Array.from(mesh.indices, (v) => [0, 1, 2].map((k) => mesh.positions[v * 3 + k] + o[k]));
}

describe('parseGLBToMeshData: placement', () => {
  it('adds up translations from the root and keeps them out of the 32-bit positions', () => {
    const [mesh] = parseGLBToMeshData(glb([
      { mesh: 0, translation: [12.125, 0, -3], extras: { expressId: 7 } },
      { children: [0], translation: [2_600_000.5, 10, 0] },
    ]));
    expect(mesh.expressId).toBe(7);
    expect(mesh.origin).toEqual([2_600_012.625, 10, -3]);
    expect(Array.from(mesh.positions)).toEqual(TRIANGLE);
  });

  it('places two copies of one mesh independently', () => {
    const quarterTurn = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 5, 6, 7, 1];
    const [plain, turned] = parseGLBToMeshData(glb([{ mesh: 0 }, { mesh: 0, matrix: quarterTurn }]));
    expect(world(plain)).toEqual([[0, 0, 0], [1, 0, 0], [0, 2, 0]]);
    expect(world(turned)).toEqual([[5, 6, 7], [5, 7, 7], [3, 6, 7]]);
    expect(Array.from(turned.normals.slice(0, 3)).map((n) => n + 0)).toEqual([0, 0, 1]);
  });

  it('winds a mirrored copy back so its front stays its front', () => {
    const mirror = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const [mesh] = parseGLBToMeshData(glb([{ mesh: 0, matrix: mirror }]));
    expect(Array.from(mesh.indices)).toEqual([0, 2, 1]);
    expect(mesh.normals[2]).toBe(1);
  });

  it('applies rotation and scale of a node without a matrix', () => {
    const h = Math.SQRT1_2;
    const [mesh] = parseGLBToMeshData(glb([{ mesh: 0, rotation: [0, 0, h, h], scale: [2, 2, 2] }]));
    const [, b, c] = world(mesh);
    [0, 2, 0].forEach((v, k) => expect(b[k]).toBeCloseTo(v, 6));
    [-4, 0, 0].forEach((v, k) => expect(c[k]).toBeCloseTo(v, 6));
  });

  it.each([1, -1])('turns the normal of a stretched slope against the stretch (x times %i)', (side) => {
    const r = 1 / Math.sqrt(3);
    const stretched = [3 * side, 0, 0, 0, 0, 0.2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const [mesh] = parseGLBToMeshData(glb([{ mesh: 0, matrix: stretched }], 1, [r, r, r]));
    const size = Math.hypot(1 / 3, 5, 1);
    [side / 3, 5, 1].forEach((v, k) => expect(mesh.normals[k]).toBeCloseTo(v / size, 6));
    expect(Array.from(mesh.indices)).toEqual(side < 0 ? [0, 2, 1] : [0, 1, 2]);
  });

  it('leaves the shared shape alone when one of its copies is mirrored', () => {
    const mirror = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const meshes = parseGLBToMeshData(glb([{ mesh: 0, matrix: mirror }, { mesh: 0 }, { mesh: 0, matrix: mirror }]));
    expect(meshes.map((m) => Array.from(m.indices))).toEqual([[0, 2, 1], [0, 1, 2], [0, 2, 1]]);
  });

  it('reads every primitive of a mesh', () => {
    expect(parseGLBToMeshData(glb([{ mesh: 0, extras: { expressId: 3 } }], 2)).map((m) => m.expressId)).toEqual([3, 3]);
  });

  it('reads 16-bit indices and two parts exactly as the reader in the cache package', () => {
    const file = glb([{ mesh: 0, translation: [4, 5, 6], extras: { expressId: 3 } }], 2);
    const meshes = parseGLBToMeshData(file);
    expect(meshes.map((m) => m.color.map((c) => Math.round(c * 100) / 100))).toEqual([[0, 0, 1, 0.5], [1, 0, 1, 0.5]]);
    expect(meshes.map((m) => m.indices)).toEqual([new Uint32Array([0, 1, 2]), new Uint32Array([0, 1, 2])]);
    expect(meshes).toEqual(loadGLBToMeshData(file).map((m) => ({ ...m, ifcType: 'IfcElement' })));
  });
});

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Copies that stretch unevenly or mirror, written to a GLB from the meshes the
 * viewer holds and read back: normals outward, and triangles too. The shape is a
 * wedge: on a box, wrong normals would not show.
 */

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { loadGLBToMeshData, parseGLB, parseGLBToMeshData } from '@ifc-lite/cache';
import { decodeInstancedShard, encodeInstancedShard, GeometryProcessor, type GeometryResult, type MeshData } from '@ifc-lite/geometry';
import { materializeShardOccurrences } from '@ifc-lite/renderer/core';
import { buildMergedGLB } from '../geo/cesium-glb.js';
import { exportGlbFromGeometry } from './glb.js';

type V = [number, number, number];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const edge = (a: V, b: V): V => [b[0] - a[0], b[1] - a[1], b[2] - a[2]];

/** A closed wedge: one normal per face, outward, counter-clockwise. */
function wedge() {
  const [a, b, c, d, e, f]: V[] = [[0, 0, 0], [2, 0, 0], [0, 1, 0], [0, 0, 1], [2, 0, 1], [0, 1, 1]];
  const positions: number[] = [], normals: number[] = [], indices: number[] = [];
  for (const face of [[a, c, b], [d, e, f], [a, b, e, d], [a, d, f, c], [b, c, f, e]]) {
    const base = positions.length / 3;
    const n = cross(edge(face[0], face[1]), edge(face[0], face[2]));
    for (const p of face) { positions.push(...p); normals.push(...n.map(x => x / Math.hypot(...n))); }
    for (let i = 2; i < face.length; i++) indices.push(base, base + i - 1, base + i);
  }
  return { positions: Float32Array.from(positions), normals: Float32Array.from(normals), indices: Uint32Array.from(indices) };
}

const place = (x: number, y: number, z: number) => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];

/** One copy of the wedge, as the viewer holds it after a load by this engine. */
function copy(transform: number[]): MeshData[] {
  const bytes = encodeInstancedShard([{ ...wedge(), origin: [0, 0, 0] }],
    [{ templateIndex: 0, entityId: 7, color: [0.5, 0.5, 0.5, 1], transform }], { ownOrder: true });
  return materializeShardOccurrences(decodeInstancedShard(new Uint8Array(bytes)), 0, 'export:');
}

/**
 * Every corner's normal stands square to its triangle and points away from the
 * middle of the wedge, and the triangle is listed counter-clockwise from there.
 */
function assertOutward(meshes: MeshData[]): void {
  let triangles = 0;
  for (const mesh of meshes) {
    const at = (array: Float32Array, i: number) => [...array.subarray(i * 3, i * 3 + 3)] as V;
    const count = mesh.positions.length / 3;
    const middle: V = [0, 0, 0];
    for (let i = 0; i < count; i++) at(mesh.positions, i).forEach((x, k) => { middle[k] += x / count; });
    for (let t = 0; t < mesh.indices.length; t += 3, triangles++) {
      const corners = [...mesh.indices.subarray(t, t + 3)];
      const [a, b, c] = corners.map(i => at(mesh.positions, i));
      const g = cross(edge(a, b), edge(a, c));
      assert.ok(dot(g, edge(middle, a)) > 0, `triangle ${triangles} is listed inside out`);
      for (const i of corners) {
        const cosine = dot(at(mesh.normals, i), g) / Math.hypot(...g);
        assert.ok(cosine > 0.9999, `triangle ${triangles}: cosine ${cosine} between its normal and the outside of its face`);
      }
    }
  }
  assert.equal(triangles, 8);
}

/** Read a world-view GLB back. Its colours are per vertex, which the reader refuses, and are not under test. */
function readWorldView(glb: Uint8Array): MeshData[] {
  const { json, bin } = parseGLB(glb);
  assert.ok(bin);
  for (const { primitives } of json.meshes ?? []) for (const { attributes } of primitives) delete attributes.COLOR_0;
  return parseGLBToMeshData(json, bin);
}

const COPIES = [
  { name: 'stretched 3 x 0.2 x 1', transform: place(3, 0.2, 1) },
  { name: 'mirrored', transform: place(-1, 1, 1) },
  { name: 'mirrored and stretched', transform: place(3, -0.2, 1) },
];

/** The native writer, `null` where the engine is not built. */
async function nativeWriter(t: TestContext): Promise<((meshes: MeshData[]) => Promise<Uint8Array>) | null> {
  const main = new URL('../../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url);
  const extras = new URL('../../../../../packages/wasm/pkg-extras/ifc-lite-extras_bg.wasm', import.meta.url);
  try { await Promise.all([access(main), access(extras)]); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    t.skip('Run pnpm build:wasm for the native GLB writer');
    return null;
  }
  const { default: init, initExtras } = await import('@ifc-lite/wasm');
  await init({ module_or_path: await readFile(main) });
  await initExtras({ module_or_path: await readFile(extras) });
  return meshes => exportGlbFromGeometry({ meshes } as unknown as GeometryResult, {}, () => new GeometryProcessor());
}

for (const { name, transform } of COPIES) {
  test(`a ${name} copy comes back from the world-view GLB facing outward`, () => {
    assertOutward(readWorldView(buildMergedGLB(copy(transform))));
  });

  test(`a ${name} copy comes back from the native GLB facing outward`, async t => {
    const write = await nativeWriter(t);
    if (write) assertOutward(loadGLBToMeshData(await write(copy(transform))));
  });
}

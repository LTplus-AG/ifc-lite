/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14908: a released mesh, read from its record after its model was turned, against the same mesh kept in memory. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { ModelRotationBaker } from '@/lib/model-placement/rotation-bake';
import { ZERO_ROTATION, type ModelRotation } from '@/lib/model-placement/rotation';
import { mergeReleased } from './store-mesh-readback';
import { turnRecord } from './turned-records';

const A: ModelRotation = { angle: 0.65, pivot: [13.7, -4.9, 0] }, B: ModelRotation = { angle: -1.1, pivot: [-3.2, 8.4, 0] };
const zero = { x: 0, y: 0, z: 0 };
/** `x`: where its vertices stand. A turn moves the centre of a mesh into its origin if they stand beyond 1 km. */
const geometry = (x: number, origin?: [number, number, number]) => ({
  meshes: [{ expressId: 1, positions: new Float32Array([x, 1, 0, x + 3, 1, 0, x + 3, 2, 1]), normals: new Float32Array([1, 0, 0, 0, 0, 1, 0.6, 0, 0.8]),
    indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1], ...(origin && { origin }) } as MeshData],
  coordinateInfo: { originShift: zero, shiftedBounds: { min: zero, max: zero } } } as unknown as GeometryResult);
const world = (mesh: MeshData) => Array.from(mesh.positions, (v, i) => v + (mesh.origin?.[i % 3] ?? 0));

const MESHES: Record<string, () => GeometryResult> = {
  'without an origin': () => geometry(2),
  'with an origin': () => geometry(2, [418.6, 7.4, -253.2]),
  'far from zero, without an origin': () => geometry(5000),
  'with vertices far from its origin': () => geometry(2500, [418.6, 7.4, -253.2]),
};
for (const [what, make] of Object.entries(MESHES)) for (const stored of [ZERO_ROTATION, A]) for (const now of [ZERO_ROTATION, A, B, 'unbaked'] as const) {
  it(`a mesh ${what}, stored at ${stored.angle} and read at ${now === 'unbaked' ? now : now.angle}, stands where it stands in memory`, () => {
    const [kept, released] = [make(), make()].map((value) => ({ value, baker: new ModelRotationBaker() }));
    const turn = (rotation: ModelRotation) => { for (const { value, baker } of [kept, released]) baker.reconcile(new Map([['m', { geometry: value, rotation }]])); };
    turn(stored);
    const mesh = released.value.meshes[0], heading = released.baker.headingOf('m');
    const record: MeshData = { ...mesh, positions: mesh.positions.slice(), normals: mesh.normals.slice() }, before = [...record.positions, ...record.normals];
    mesh.positions = new Float32Array(0);
    mesh.normals = new Float32Array(0);
    if (now === 'unbaked') for (const { value, baker } of [kept, released]) baker.unbake(() => value); // what an alignment does first
    else turn(now);
    const read = turnRecord(mergeReleased(mesh, record), record, heading, released.baker.headingOf('m')), expected = kept.value.meshes[0];
    const near = (a: readonly number[], b: readonly number[]) => assert.ok(a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 0.002), `${a} is not ${b}`);
    near(world(read), world(expected));
    near([...read.normals], [...expected.normals]);
    assert.deepEqual([...record.positions, ...record.normals], before, 'the record belongs to the reader');
  });
}

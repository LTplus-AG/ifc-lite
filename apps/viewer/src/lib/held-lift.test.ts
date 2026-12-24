/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { before, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { adoptCompactMeshes, compactHydrationStats, loadCompactGeometry } from '@ifc-lite/geometry/compact';
import { atLoadedHeight, atOneHeight, bringToLevel, copyLiftedPositions, heldLift, missingLift, noteHeldLift, replacePositions } from './held-lift.js';

before(async () => { await loadCompactGeometry(); });

const mesh = (expressId = 1): MeshData => ({ expressId, positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1] });
const at = (y: number, id = 1) => new Map([[id, y]]);
const height = (m: MeshData) => m.positions[1];

/** One triangle at x, z = 0..1 on the 1/1024 m lattice, as the encoder delivers it. */
function compactMesh(): MeshData {
  const records = new Uint8Array(36), view = new DataView(records.buffer);
  [[0, 0, 0], [1, 0, 0], [0, 1, 0]].forEach((corner, i) => corner.forEach((v, axis) => view.setUint16(i * 12 + axis * 2, v * 1024, true)));
  const shell = { expressId: 1, color: [1, 1, 1, 1], origin: [0, 0, 0], positions: new Float32Array(0), normals: new Float32Array(0),
    indices: new Uint32Array(0), compact: { batch: 0, row: 0 } } as unknown as MeshData;
  adoptCompactMeshes([shell], [{ records, indices: Uint16Array.from([0, 1, 2]), table: Uint32Array.from([0, 0, 3, 0, 3, 10, 3]),
    windows: new Float64Array(3), bounds: Float64Array.from([0, 0, 0, 1, 1, 0]), cells: new Int32Array(3) }]);
  return shell;
}

it('writes only what is missing, and goes back to the loaded height exactly', () => {
  const m = mesh(), writes: MeshData[] = [];
  for (const y of [2, 2, 5, 0, 0]) bringToLevel([m], at(y), (written) => writes.push(written));
  assert.equal(writes.length, 3, 'a mesh that is there already is not written');
  assert.deepEqual([height(m), heldLift(m)], [0, 0]);
});

it('a recoloured copy shares the array, so it needs no lift of its own', () => {
  const m = mesh(), copy = { ...m, color: [0, 0, 0, 1] as MeshData['color'] };
  bringToLevel([m, copy], at(2));
  assert.deepEqual([height(copy), heldLift(copy)], [2, 2]);
});

it('a copied array takes the lift over, and loses it on its own', () => {
  const m = mesh();
  bringToLevel([m], at(2));
  const copy = { ...m, positions: copyLiftedPositions(m.positions) };
  bringToLevel([copy], new Map());
  assert.deepEqual([height(copy), height(m), heldLift(m)], [0, 2, 2]);
});

it('leaves a mesh that carries two elements alone', () => {
  const m = { ...mesh(), entityIds: new Uint32Array([1, 1, 2]) };
  bringToLevel([m], at(2));
  assert.deepEqual([height(m), missingLift(m, at(2))], [0, 0]);
});

it('never keeps a lift for the empty array that released meshes share', () => {
  const empty = new Float32Array(0);
  noteHeldLift(empty, 2);
  assert.equal(heldLift({ ...mesh(), positions: empty }), 0);
});

it('does not decode a compact mesh to ask, and draws a lifted one from its vertices', () => {
  const m = compactMesh(), decoded = compactHydrationStats().meshes;
  bringToLevel([m], new Map());
  assert.equal(heldLift(m), 0);
  assert.ok(m.compact);
  assert.equal(compactHydrationStats().meshes, decoded, 'nothing was decoded');
  bringToLevel([m], at(2));
  assert.equal(m.compact, undefined, 'its records describe the place before the lift');
  assert.deepEqual([height(m), heldLift(m)], [2, 2]);
});

it('gives a private copy at the loaded height, for what is stored or shared', () => {
  const m = mesh();
  assert.equal(atLoadedHeight(m), m, 'no copy of a mesh that is not lifted');
  bringToLevel([m], at(2));
  assert.deepEqual([height(atLoadedHeight(m)), height(m)], [0, 2]);
});

/** How often `meshes` are read when `during` happens in the first attempt, and the height each is read at last. */
async function readWhile(meshes: MeshData[], during: () => void): Promise<[number, number[]]> {
  let attempts = 0;
  const heights = await atOneHeight(meshes, async (atLoaded) => {
    const first = height(atLoaded[0]);
    if (attempts++ === 0) during();
    await Promise.resolve();
    return [first, ...atLoaded.slice(1).map(height)];
  });
  return [attempts, heights];
}

it('a move by hand, a turned model or a lift of another model does not start a read again', async () => {
  const [a, b, lifted, other] = [mesh(1), mesh(2), mesh(3), mesh(4)];
  bringToLevel([lifted], at(2, 3));
  const [attempts] = await readWhile([a, b, lifted], () => {
    a.positions[0] += 1; // the scene moves the array in place and records no lift
    for (const m of [b, lifted, lifted]) replacePositions(m, copyLiftedPositions(m.positions)); // as a turn or an undo does
    noteHeldLift(b.positions, 0);
    bringToLevel([other], at(2, 4));
  });
  assert.equal(attempts, 1);
});

it('reads again when a mesh of its own was lifted, also when it is back or has another array by then', async () => {
  const turn = (m: MeshData, from = m.positions) => replacePositions(m, copyLiftedPositions(from));
  const lift = (m: MeshData) => bringToLevel([m], at(2, m.expressId)), lower = (m: MeshData) => bringToLevel([m], new Map());
  const liftedBefore = mesh();
  lift(liftedBefore);
  const cases: Array<(m: MeshData) => void> = [
    lift,
    (m) => { lift(m); lower(m); },
    (m) => { turn(m); lift(m); },
    (m) => { const loaded = m.positions.slice(); lift(m); turn(m, loaded); },
    (m) => { const loaded = m.positions.slice(); turn(m); lift(m); turn(m, loaded); turn(m); },
    (m) => { const loaded = m.positions.slice(); replacePositions(m, liftedBefore.positions); turn(m, loaded); },
  ];
  // The compact one has no array of its own at the start.
  for (const change of cases) for (const m of [mesh(2), compactMesh()]) {
    assert.deepEqual(await readWhile([mesh(1), m], () => change(m)), [2, [0, 0]]);
  }
});

it('gives up when Exploded is switched on and off during every attempt', async () => {
  const m = mesh();
  await assert.rejects(atOneHeight([m], async () => { for (const y of [2, 0]) bringToLevel([m], at(y)); }), /every attempt/);
});

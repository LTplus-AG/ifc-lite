/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * How much Exploded lift a position array holds (#14935).
 *
 * The scene moves the store's `positions` arrays in place, so a mesh that is uploaded a second time
 * may already stand at its storey's height, while a new one does not. This is the one record of it, per
 * array rather than per mesh or element, because recoloured and placed copies of a mesh share the array.
 *
 * Only a lift changes the record; a move by hand does not. An array nobody lifted has no entry and holds
 * 0. A copy of an array takes the record over ({@link copyLiftedPositions}).
 */

import type { MeshData } from '@ifc-lite/geometry';
import { compactDecodedArrays, materializeCompactMesh } from '@ifc-lite/geometry/compact';
import { hostsOtherEntities } from '@ifc-lite/renderer/core';

const held = new WeakMap<Float32Array, number>();
/** How often a lift was recorded; `atOneHeight` sees by it that one was written meanwhile. */
let liftWrites = 0;
/** Below a micrometre: rounding between two sums, not a lift. */
const NO_LIFT_M = 1e-6;

/** The array `mesh` keeps its vertices in, without decoding a compact mesh for the question. */
function vertexArray(mesh: MeshData): Float32Array | undefined {
  if (!mesh.compact) return mesh.positions;
  return compactDecodedArrays(mesh)[0] as Float32Array | undefined;
}

/** The lift `mesh`'s vertices hold, in metres of renderer Y. */
export function heldLift(mesh: MeshData): number {
  const positions = vertexArray(mesh);
  return positions ? held.get(positions) ?? 0 : 0;
}

/** Record that `positions` hold `lift`. */
export function noteHeldLift(positions: Float32Array, lift: number): void {
  liftWrites++;
  if (Math.abs(lift) < NO_LIFT_M) held.delete(positions);
  else if (positions.length > 0) held.set(positions, lift); // the arrays of released meshes are shared and empty
}

/** `to` was made from `from`, vertex by vertex: it holds the same lift. */
export function carryHeldLift(from: Float32Array, to: Float32Array): void {
  noteHeldLift(to, held.get(from) ?? 0);
}

/** A copy of `positions` that is known to hold the same lift. */
export function copyLiftedPositions(positions: Float32Array): Float32Array<ArrayBuffer> {
  const copy = new Float32Array(positions);
  carryHeldLift(positions, copy);
  return copy;
}

/** What `mesh` lacks of the lift it should have. A mesh that carries other elements too is never lifted. */
export function missingLift(mesh: MeshData, levelY: ReadonlyMap<number, number>): number {
  if (hostsOtherEntities(mesh)) return 0;
  const missing = (levelY.get(mesh.expressId) ?? 0) - heldLift(mesh);
  return Math.abs(missing) < NO_LIFT_M ? 0 : missing;
}

/**
 * Bring the store's own `meshes` to `levelY`, in place, so that the screen and everything that reads the
 * store (clash detection, exports) see one height. Only arrays that are not there yet are written;
 * `beforeWrite` is told first.
 */
export function bringToLevel(
  meshes: Iterable<MeshData>, levelY: ReadonlyMap<number, number>, beforeWrite?: (mesh: MeshData) => void,
): void {
  for (const mesh of meshes) {
    const missing = missingLift(mesh, levelY);
    if (missing === 0) continue;
    materializeCompactMesh(mesh); // its records describe the unlifted place
    const { positions } = mesh;
    if (positions.length === 0) continue;
    beforeWrite?.(mesh);
    for (let i = 1; i < positions.length; i += 3) positions[i] += missing;
    noteHeldLift(positions, levelY.get(mesh.expressId) ?? 0);
  }
}

/** `mesh` at its loaded height, for a copy that outlives the view: a private copy if it is lifted now. */
export function atLoadedHeight(mesh: MeshData): MeshData {
  const lift = heldLift(mesh);
  if (lift === 0) return mesh;
  const positions = new Float32Array(mesh.positions);
  for (let i = 1; i < positions.length; i += 3) positions[i] -= lift;
  return { ...mesh, positions };
}

/**
 * What `read` returns, read while no array changed its lift. For a reader that pauses between the meshes: a switch of
 * Exploded meanwhile would leave some at another height, so it reads again. Copying all arrays first would take too much
 * memory. Throws if that never ends.
 */
export async function atOneHeight<T>(read: () => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const before = liftWrites, result = await read();
    if (liftWrites === before) return result;
  }
  throw new Error('Exploded was switched during every attempt to read the shapes');
}

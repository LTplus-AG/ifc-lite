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
/** When an array, or one that a mesh has given up since, was last lifted or lowered, counted in such changes. */
const changedAt = new WeakMap<Float32Array | MeshData, number>();
let changes = 0;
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
  if (positions.length > 0 && Math.abs(lift - (held.get(positions) ?? 0)) >= NO_LIFT_M) changedAt.set(positions, ++changes);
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

/** Give `mesh` another array. What happened to the old one stays known: a reader may have read it ({@link atOneHeight}). */
export function replacePositions(mesh: MeshData, positions: Float32Array): void {
  // The empty array of a released mesh says that it was released, and how much it held: another one would lose that (#14908).
  if (positions.length === 0 && vertexArray(mesh)?.length === 0) return;
  const at = held.has(positions) ? ++changes : lastChange(mesh);
  if (at > 0) changedAt.set(mesh, at);
  mesh.positions = positions;
}

/** When a lift was last written to the array of `mesh`, or to one it had before. */
function lastChange(mesh: MeshData): number {
  const positions = vertexArray(mesh);
  return Math.max(changedAt.get(mesh) ?? 0, (positions && changedAt.get(positions)) ?? 0);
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
 * What `read` makes of `meshes` at their loaded height. For a reader that pauses between the meshes: a switch of Exploded
 * meanwhile would leave some of them at another height, so it reads again. Copying all arrays first would take too much
 * memory. Other models, moves by hand and new copies do not count. Throws if the switching never ends.
 */
export async function atOneHeight<T>(meshes: readonly MeshData[], read: (atLoaded: MeshData[]) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const atLoaded = meshes.map(atLoadedHeight), before = changes, result = await read(atLoaded);
    if (atLoaded.every((mesh) => lastChange(mesh) <= before)) return result;
  }
  throw new Error('Exploded was switched during every attempt to read the shapes');
}

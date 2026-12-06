/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import * as meshesModule from './photoreal-meshes';
import { collectPhotorealScene } from './photoreal-scene';

const triangle = (expressId: number, x: number, color: [number, number, number, number]): MeshData => ({
  expressId, ifcType: 'IfcWall', color, origin: [x, 0, 0],
  positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0), normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1), indices: Uint32Array.of(0, 1, 2),
});

/**
 * Read off the namespace: a named import of the new class stops the revert
 * oracle loading this file, and asserting it exists turns its absence into a
 * failed assertion rather than a TypeError.
 */
function createMeshes() {
  const { PhotorealMeshes } = meshesModule;
  assert.equal(typeof PhotorealMeshes, 'function', 'PhotorealMeshes holds meshes across scene updates');
  return new PhotorealMeshes();
}

describe('PhotorealMeshes (#12593)', () => {
  const grey: [number, number, number, number] = [0.5, 0.5, 0.5, 1];
  const red: [number, number, number, number] = [1, 0, 0, 1];
  const pieces = [triangle(1, 0, grey), triangle(2, 10, red), triangle(3, 20, red)];
  const source = { iterateMeshData: () => pieces };

  it('keeps the mesh of a retained group and builds only the changed one', () => {
    const meshes = createMeshes();
    const held = collectPhotorealScene(source);
    const before = meshes.update(held);
    const next = collectPhotorealScene(source, { hiddenIds: new Set([3]) }, held);
    const after = meshes.update(next);
    assert.equal(after.length, 2);
    const kept = after.filter((mesh) => before.includes(mesh));
    assert.equal(kept.length, 1, 'the unchanged grey group keeps its mesh, and with it its BLAS');
    assert.equal(after.find((mesh) => !before.includes(mesh))?.materials[0], before.find((mesh) => !kept.includes(mesh))?.materials[0],
      'the rebuilt red group shares the cached material');
  });

  it('releases materials no held mesh uses', () => {
    const meshes = createMeshes();
    const held = collectPhotorealScene(source);
    const greyMaterial = meshes.update(held)[0].materials[0]; // groups follow first-piece order: grey first
    const recoloured = collectPhotorealScene({ iterateMeshData: () => [triangle(1, 0, red), ...pieces.slice(1)] }, {}, held);
    meshes.update(recoloured);
    const again = meshes.update(collectPhotorealScene(source, {}, recoloured));
    assert.notEqual(again[0].materials[0], greyMaterial, 'grey went unused for one update, so it was built again');
  });

  it('refuses a retained group it does not hold', () => {
    const held = collectPhotorealScene(source);
    const next = collectPhotorealScene(source, { hiddenIds: new Set([3]) }, held);
    const meshes = createMeshes();
    assert.throws(() => meshes.update(next), /does not hold/);
  });
});

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The example's own loading and conversion code, with the published geometry
 * package and its real worker pool: every element has to end up in the scene,
 * in its right place, and nothing else (#16103).
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import * as THREE from 'three';
import type { MeshData } from '@ifc-lite/geometry';
import { FAR, makeHall } from '../../../packages/create-ifc-lite/test/support/hall.js';
import { installNodeWorkers } from '../../../packages/create-ifc-lite/test/support/node-worker.js';
import { ALL_IN_PLACE, ElementBoxes, compareWithPlaces, loadHouse, movedLike, skipHouse } from '../../../packages/create-ifc-lite/test/support/places.js';
import {
  addStreamingBatchToScene, batchWithVertexColors, geometryResultToBatched, geometryResultToThree, type TriangleMaps,
} from '../src/ifc-to-threejs.js';
import { createGeometryProcessor, streamModelMeshes } from '../src/model-meshes.js';

const workers = installNodeWorkers();
const geometry = createGeometryProcessor();
before(() => geometry.init());
after(async () => { geometry.dispose(); await workers.stop(); });

async function load(bytes: Uint8Array): Promise<MeshData[]> {
  const before = workers.started();
  const all: MeshData[] = [];
  for await (const meshes of streamModelMeshes(geometry, bytes)) all.push(...meshes);
  assert.ok(workers.started() > before, 'the worker pool has to run, otherwise this proves nothing about repeated parts');
  return all;
}

/** Element boxes of a merged scene, read back through the table that picking uses. */
function boxesOfMerged(triangleMaps: TriangleMaps): ElementBoxes['boxes'] {
  const found = new ElementBoxes();
  const point = new THREE.Vector3();
  for (const [mesh, ranges] of triangleMaps) {
    mesh.updateWorldMatrix(true, false);
    const position = mesh.geometry.getAttribute('position');
    const index = mesh.geometry.getIndex();
    assert.ok(index);
    assert.equal(ranges.reduce((sum, range) => sum + range.count, 0), index.count / 3, 'every triangle belongs to an element');
    for (const { expressId, start, count } of ranges) {
      found.addTriangles(expressId, count);
      for (let i = start * 3; i < (start + count) * 3; i++) {
        point.fromBufferAttribute(position, index.getX(i)).applyMatrix4(mesh.matrixWorld);
        found.add(expressId, point.x, point.y, point.z);
      }
    }
  }
  return found.boxes;
}

/** Element boxes of a scene with one object per part. */
function boxesOfObjects(root: THREE.Object3D): ElementBoxes['boxes'] {
  const found = new ElementBoxes();
  root.updateWorldMatrix(true, true);
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const box = new THREE.Box3().setFromObject(object);
    found.addTriangles(object.userData.expressId, object.geometry.getIndex()!.count / 3);
    found.add(object.userData.expressId, box.min.x, box.min.y, box.min.z);
    found.add(object.userData.expressId, box.max.x, box.max.y, box.max.z);
  });
  return found.boxes;
}

test('the hall: 213 elements where the file puts them, 200 of them equal posts, and nothing else', async () => {
  const hall = makeHall();
  const meshes = await load(hall.bytes);
  assert.equal(hall.places.size, 213);
  assert.deepEqual(compareWithPlaces(boxesOfMerged(batchWithVertexColors(meshes).triangleMaps), hall.places), ALL_IN_PLACE);

  const result = { meshes };
  assert.deepEqual(compareWithPlaces(boxesOfObjects(geometryResultToThree(result).group), hall.places), ALL_IN_PLACE);
  const streamed = addStreamingBatchToScene(meshes, new THREE.Scene(), new Map());
  assert.deepEqual(compareWithPlaces(boxesOfObjects(streamed), hall.places), ALL_IN_PLACE);

  // Merged by colour there is no table of elements, but the whole has to fill the same space.
  const merged = new THREE.Box3().setFromObject(geometryResultToBatched(result).group);
  const single = new THREE.Box3().setFromObject(geometryResultToThree(result).group);
  assert.ok(merged.min.distanceTo(single.min) < 0.001 && merged.max.distanceTo(single.max) < 0.001);
});

test('a hall far from zero: the engine moves it as a whole, and every element keeps its place in it', async () => {
  const hall = makeHall({ at: FAR });
  const drawn = boxesOfMerged(batchWithVertexColors(await load(hall.bytes)).triangleMaps);
  const near = movedLike(drawn, hall.places);
  assert.ok(Math.hypot(...near.by) > 2_000_000, 'the shift has to happen, otherwise this proves nothing');
  assert.deepEqual(compareWithPlaces(drawn, near.places), ALL_IN_PLACE);
});

test('the FZK house: 83 of 83 elements in place, and nothing extra', { skip: skipHouse }, async () => {
  const house = await loadHouse((bytes) => geometry.process(bytes));
  assert.ok(house);
  assert.equal(house.places.size, 83);
  const meshes = await load(house.bytes);
  const { triangleMaps } = batchWithVertexColors(meshes);
  assert.deepEqual(compareWithPlaces(boxesOfMerged(triangleMaps), house.places), ALL_IN_PLACE);

  const roof = geometryResultToThree({ meshes: meshes.filter((mesh) => mesh.expressId === 59553) });
  assert.deepEqual(shownColours(roof.group), [[0.745, 0.337, 0.094, 1]], 'the roof tiles are rgb(190, 86, 24)');
});

/** Colour and alpha on the screen, in sRGB, for each element of a scene. */
function shownColours(root: THREE.Object3D): number[][] {
  const shown: number[][] = [];
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const material = object.material as THREE.MeshStandardMaterial;
    const colour = material.color.clone();
    const perVertex = object.geometry.getAttribute('color');
    if (material.vertexColors) colour.multiply(new THREE.Color().fromBufferAttribute(perVertex, 0));
    const { r, g, b } = colour.getRGB({ r: 0, g: 0, b: 0 }, THREE.SRGBColorSpace);
    assert.equal(material.transparent, material.opacity < 1);
    shown.push([r, g, b, material.opacity].map((value) => Math.round(value * 1000) / 1000));
  });
  return shown;
}

test('on the screen, colours are the ones from the file, and glass stays see-through', () => {
  const triangle = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) };
  const meshes: MeshData[] = [
    { ...triangle, expressId: 1, color: [0.72, 0.34, 0.13, 1] },
    { ...triangle, expressId: 2, color: [0.6, 0.7, 0.8, 0.3] },
  ];
  const expected = meshes.map((mesh) => [...mesh.color]);
  assert.deepEqual(shownColours(geometryResultToThree({ meshes }).group), expected);
  assert.deepEqual(shownColours(geometryResultToBatched({ meshes }).group), expected);
  assert.deepEqual(shownColours(batchWithVertexColors(meshes).group), expected);
});

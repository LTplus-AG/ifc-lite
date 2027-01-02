/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The example's own loading and conversion code, with the published geometry
 * package and its real worker pool: every element has to end up in the scene,
 * in its right place, the right way round, and nothing else (#16103).
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import {
  FreeCamera, Matrix, Mesh, NullEngine, StandardMaterial, Vector3, VertexBuffer, type AbstractMesh, type TransformNode,
} from '@babylonjs/core';
import type { MeshData } from '@ifc-lite/geometry';
import { FAR, makeHall } from '../../../packages/create-ifc-lite/test/support/hall.js';
import { installNodeWorkers } from '../../../packages/create-ifc-lite/test/support/node-worker.js';
import { ALL_IN_PLACE, ElementBoxes, compareWithPlaces, loadHouse, movedLike, skipHouse } from '../../../packages/create-ifc-lite/test/support/places.js';
import {
  batchWithVertexColors, computeBounds, createIfcScene, geometryResultToBatched, meshDataToBabylon, type TriangleMaps,
} from '../src/ifc-to-babylon.js';
import { createGeometryProcessor, streamModelMeshes } from '../src/model-meshes.js';

const workers = installNodeWorkers();
const geometry = createGeometryProcessor();
const engine = new NullEngine();
before(() => geometry.init());
after(async () => { engine.dispose(); geometry.dispose(); await workers.stop(); });

async function load(bytes: Uint8Array): Promise<MeshData[]> {
  const before = workers.started();
  const all: MeshData[] = [];
  for await (const meshes of streamModelMeshes(geometry, bytes)) all.push(...meshes);
  assert.ok(workers.started() > before, 'the worker pool has to run, otherwise this proves nothing about repeated parts');
  return all;
}

function addTriangles(found: ElementBoxes, id: number, mesh: AbstractMesh, start = 0, count?: number): void {
  const world = mesh.computeWorldMatrix(true);
  const positions = mesh.getVerticesData(VertexBuffer.PositionKind);
  const indices = mesh.getIndices();
  assert.ok(positions && indices);
  const end = count === undefined ? indices.length : (start + count) * 3;
  found.addTriangles(id, end / 3 - start);
  for (let i = start * 3; i < end; i++) {
    const at = Vector3.TransformCoordinates(Vector3.FromArray(positions, indices[i] * 3), world);
    found.add(id, at.x, at.y, at.z);
  }
}

/** Element boxes of a merged scene, read back through the table that picking uses. */
function boxesOfMerged(triangleMaps: TriangleMaps): ElementBoxes['boxes'] {
  const found = new ElementBoxes();
  for (const [mesh, ranges] of triangleMaps) {
    assert.equal(ranges.reduce((sum, range) => sum + range.count, 0), mesh.getTotalIndices() / 3, 'every triangle belongs to an element');
    for (const { expressId, start, count } of ranges) addTriangles(found, expressId, mesh, start, count);
  }
  return found.boxes;
}

test('the hall: 213 elements where the file puts them, 200 of them equal posts, and nothing else', async () => {
  const hall = makeHall();
  const meshes = await load(hall.bytes);
  const scene = createIfcScene(engine);
  assert.equal(hall.places.size, 213);
  const merged = batchWithVertexColors(meshes, scene);
  assert.deepEqual(compareWithPlaces(boxesOfMerged(merged.triangleMaps), hall.places), ALL_IN_PLACE);

  const single = new ElementBoxes();
  for (const mesh of meshes) addTriangles(single, mesh.expressId, meshDataToBabylon(mesh, scene));
  assert.deepEqual(compareWithPlaces(single.boxes, hall.places), ALL_IN_PLACE);

  // Merged by colour there is no table of elements, but the whole has to fill the same space.
  const byColour = computeBounds(geometryResultToBatched({ meshes }, scene).root);
  const whole = computeBounds(merged.root);
  assert.ok(Vector3.Distance(byColour.center, whole.center) < 0.001 && Vector3.Distance(byColour.size, whole.size) < 0.001);
  scene.dispose();
});

test('a hall far from zero: the engine moves it as a whole, and every element keeps its place in it', async () => {
  const hall = makeHall({ at: FAR });
  const scene = createIfcScene(engine);
  const drawn = boxesOfMerged(batchWithVertexColors(await load(hall.bytes), scene).triangleMaps);
  const near = movedLike(drawn, hall.places);
  assert.ok(Math.hypot(...near.by) > 2_000_000, 'the shift has to happen, otherwise this proves nothing');
  assert.deepEqual(compareWithPlaces(drawn, near.places), ALL_IN_PLACE);
  scene.dispose();
});

test('the building is not mirrored: seen from the south, east is on the right', () => {
  const scene = createIfcScene(engine);
  const camera = new FreeCamera('south', new Vector3(0, 0, 10), scene); // viewer axes: +x is east, +z is south
  camera.setTarget(Vector3.Zero());
  scene.updateTransformMatrix(true);
  const screen = (point: Vector3) => Vector3.Project(point, Matrix.Identity(), scene.getTransformMatrix(), camera.viewport.toGlobal(200, 100));
  const [east, west] = [screen(new Vector3(1, 0, 0)), screen(new Vector3(-1, 0, 0))];
  assert.ok(east.x > 100 && west.x < 100, `east at ${east.x}, west at ${west.x}, middle at 100`);
  scene.dispose();
});

test('the FZK house: 83 of 83 elements in place, and nothing extra', { skip: skipHouse }, async () => {
  const house = await loadHouse((bytes) => geometry.process(bytes));
  assert.ok(house);
  assert.equal(house.places.size, 83);
  const scene = createIfcScene(engine);
  const meshes = await load(house.bytes);
  const { triangleMaps } = batchWithVertexColors(meshes, scene);
  assert.deepEqual(compareWithPlaces(boxesOfMerged(triangleMaps), house.places), ALL_IN_PLACE);

  const roof = meshes.filter((mesh) => mesh.expressId === 59553).map((mesh) => shownColour(meshDataToBabylon(mesh, scene)));
  assert.deepEqual(roof, [[0.745, 0.337, 0.094, 1]], 'the roof tiles are rgb(190, 86, 24)');
  scene.dispose();
});

/** Colour and alpha on the screen for each mesh. `StandardMaterial` shows sRGB values as they are. */
function shownColour(mesh: Mesh): number[] {
  const material = mesh.material;
  assert.ok(material instanceof StandardMaterial);
  const perVertex = mesh.getVerticesData(VertexBuffer.ColorKind) ?? [1, 1, 1, 1];
  const { r, g, b } = material.diffuseColor;
  assert.equal(Boolean(material.needAlphaBlendingForMesh(mesh)), material.alpha < 1);
  return [r * perVertex[0], g * perVertex[1], b * perVertex[2], material.alpha].map((value) => Math.round(value * 1000) / 1000);
}

test('on the screen, colours are the ones from the file, and glass stays see-through', () => {
  const triangle = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) };
  const meshes: MeshData[] = [
    { ...triangle, expressId: 1, color: [0.72, 0.34, 0.13, 1] },
    { ...triangle, expressId: 2, color: [0.6, 0.7, 0.8, 0.3] },
  ];
  const expected = meshes.map((mesh) => [...mesh.color]);
  const scene = createIfcScene(engine);
  assert.deepEqual(meshes.map((mesh) => shownColour(meshDataToBabylon(mesh, scene))), expected);
  const inGroup = (root: TransformNode) => root.getChildMeshes(false, (node): node is Mesh => node instanceof Mesh).map(shownColour);
  assert.deepEqual(inGroup(geometryResultToBatched({ meshes }, scene).root), expected);
  assert.deepEqual(inGroup(batchWithVertexColors(meshes, scene).root), expected);
  scene.dispose();
});

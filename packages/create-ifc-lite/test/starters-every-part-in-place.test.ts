/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The browser starters, as a user gets them: create the project, run its own
 * loading and conversion code with the real worker pool, and check every
 * element in the scene against the place the file gives it (#16103).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FreeCamera, Matrix, NullEngine, Vector3, type AbstractEngine, type AbstractMesh, type Scene } from '@babylonjs/core';
import type { GeometryProcessor, MeshData } from '@ifc-lite/geometry';
import * as THREE from 'three';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FAR, makeHall } from './support/hall.js';
import { installNodeWorkers } from './support/node-worker.js';
import { ALL_IN_PLACE, ElementBoxes, compareWithPlaces, movedLike } from './support/places.js';

vi.mock('../src/utils/config-fixers.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/utils/config-fixers.js')>();
  return { ...actual, getPinnedPackageVersion: () => '1.0.0-test' };
});

import { createBabylonjsTemplate } from '../src/templates/babylonjs.js';
import { createReactTemplate } from '../src/templates/react.js';
import { createThreejsTemplate } from '../src/templates/threejs.js';

interface ModelMeshes {
  createGeometryProcessor(): GeometryProcessor;
  streamModelMeshes(geometry: GeometryProcessor, bytes: Uint8Array): AsyncGenerator<MeshData[]>;
}

const packageDir = join(import.meta.dirname, '..');
const hall = makeHall();
const engine = new NullEngine();
const projects: string[] = [];
let workers: ReturnType<typeof installNodeWorkers>;

beforeAll(() => { workers = installNodeWorkers(); });
afterAll(async () => {
  await workers.stop();
  engine.dispose();
  for (const dir of projects) rmSync(dir, { recursive: true, force: true });
});

/** Create the project inside this package, so that its imports find the installed libraries. */
function create(template: (dir: string, name: string) => void): string {
  const dir = mkdtempSync(join(packageDir, 'tmpclaude-starter-'));
  projects.push(dir);
  template(dir, 'starter');
  return dir;
}

async function sourceOf<T>(dir: string, file: string): Promise<T> {
  return (await import(/* @vite-ignore */ pathToFileURL(join(dir, 'src', file)).href)) as T;
}

/** Load the hall with the project's own code. */
async function load(dir: string, bytes = hall.bytes): Promise<MeshData[]> {
  const { createGeometryProcessor, streamModelMeshes } = await sourceOf<ModelMeshes>(dir, 'model-meshes.ts');
  const geometry = createGeometryProcessor();
  const before = workers.started();
  const all: MeshData[] = [];
  try {
    await geometry.init();
    for await (const meshes of streamModelMeshes(geometry, bytes)) all.push(...meshes);
  } finally {
    geometry.dispose();
  }
  expect(workers.started(), 'the worker pool has to run').toBeGreaterThan(before);
  return all;
}

describe('browser starters show every part in its place, and nothing else', () => {
  it('three.js', async () => {
    const dir = create(createThreejsTemplate);
    const { meshDataToThree } = await sourceOf<{ meshDataToThree(mesh: MeshData): THREE.Mesh }>(dir, 'ifc-to-threejs.ts');
    const drawn = new ElementBoxes();
    const meshes = await load(dir);
    for (const mesh of meshes) {
      const object = meshDataToThree(mesh);
      drawn.addTriangles(object.userData.expressId, object.geometry.getIndex()!.count / 3);
      const { min, max } = new THREE.Box3().setFromObject(object);
      drawn.add(object.userData.expressId, min.x, min.y, min.z);
      drawn.add(object.userData.expressId, max.x, max.y, max.z);
    }
    expect(hall.places.size).toBe(213);
    expect(compareWithPlaces(drawn.boxes, hall.places)).toEqual(ALL_IN_PLACE);

    // IFC colours are sRGB, and that is what the screen has to show: here rgb(184, 87, 33).
    const tile = { ...meshes[0], color: [0.72, 0.34, 0.13, 1] as MeshData['color'] };
    expect((meshDataToThree(tile).material as THREE.MeshStandardMaterial).color.getHexString()).toBe('b85721');
  });

  it('Babylon.js, and the building is not mirrored', async () => {
    const dir = create(createBabylonjsTemplate);
    const { createIfcScene, meshDataToBabylon } = await sourceOf<{
      createIfcScene(engine: AbstractEngine): Scene;
      meshDataToBabylon(mesh: MeshData, scene: Scene): AbstractMesh;
    }>(dir, 'ifc-to-babylon.ts');
    const scene = createIfcScene(engine);
    const drawn = new ElementBoxes();
    for (const data of await load(dir)) {
      const mesh = meshDataToBabylon(data, scene);
      mesh.computeWorldMatrix(true);
      drawn.addTriangles(mesh.metadata.expressId, mesh.getTotalIndices() / 3);
      const { minimumWorld: min, maximumWorld: max } = mesh.getBoundingInfo().boundingBox;
      drawn.add(mesh.metadata.expressId, min.x, min.y, min.z);
      drawn.add(mesh.metadata.expressId, max.x, max.y, max.z);
    }
    expect(compareWithPlaces(drawn.boxes, hall.places)).toEqual(ALL_IN_PLACE);

    // Seen from the south (viewer axes: +x is east, +z is south), east is on the right.
    const camera = new FreeCamera('south', new Vector3(0, 0, 10), scene);
    camera.setTarget(Vector3.Zero());
    scene.updateTransformMatrix(true);
    const across = (x: number) =>
      Vector3.Project(new Vector3(x, 0, 0), Matrix.Identity(), scene.getTransformMatrix(), camera.viewport.toGlobal(200, 100)).x;
    expect(across(1)).toBeGreaterThan(100);
    expect(across(-1)).toBeLessThan(100);
  });

  it('React: what it hands to the renderer', async () => {
    const drawn = new ElementBoxes();
    for (const mesh of await load(create(createReactTemplate))) addToBoxes(drawn, mesh);
    expect(compareWithPlaces(drawn.boxes, hall.places)).toEqual(ALL_IN_PLACE);
  });

  it('far from zero: the engine moves the hall as a whole, and every element keeps its place in it', async () => {
    const far = makeHall({ at: FAR });
    const drawn = new ElementBoxes();
    for (const mesh of await load(create(createThreejsTemplate), far.bytes)) addToBoxes(drawn, mesh);
    const near = movedLike(drawn.boxes, far.places);
    expect(Math.hypot(...near.by), 'the shift has to happen').toBeGreaterThan(2_000_000);
    expect(compareWithPlaces(drawn.boxes, near.places)).toEqual(ALL_IN_PLACE);
  });
});

/** The renderer package adds `origin` itself, so the hand-over is checked with it. */
function addToBoxes(drawn: ElementBoxes, mesh: MeshData): void {
  const [ox, oy, oz] = mesh.origin ?? [0, 0, 0];
  drawn.addTriangles(mesh.expressId, mesh.indices.length / 3);
  for (let i = 0; i < mesh.positions.length; i += 3) {
    drawn.add(mesh.expressId, mesh.positions[i] + ox, mesh.positions[i + 1] + oy, mesh.positions[i + 2] + oz);
  }
}

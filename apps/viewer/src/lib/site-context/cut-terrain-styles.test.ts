/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Cutting a building pad while the style of the terrain changes (#14745). */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { Renderer } from '@ifc-lite/renderer';
import type { MeshData } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { fixtureModel } from '@/test/store-fixture';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene';
import { setGlobalRendererRef } from '@/lib/renderer-ref';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { applySiteContextVisualStyle, clearSavedSiteContextDrapes } from './apply-lookdev-style';
import { cutAnchorFootprintFromTerrain } from './cut-terrain-footprint';

const initial = useViewerStore.getState();
afterEach(() => {
  setGlobalRendererRef(null);
  clearSavedSiteContextDrapes();
  useViewerStore.setState(initial, true);
  mock.restoreAll();
});

const NODES = 61;
const STEP = 2;
const SURFACE = ((NODES - 1) * STEP) ** 2;
/** The 12 x 10 m model with the default 0.25 m margin around it. */
const PAD = 12.5 * 10.5;

/** Ground that rises 12 m from west to east, so every elevation band has some of it. */
function slope(): MeshData {
  const half = ((NODES - 1) * STEP) / 2;
  const positions = new Float32Array(NODES * NODES * 3);
  const normals = new Float32Array(NODES * NODES * 3);
  const uvs = new Float32Array(NODES * NODES * 2);
  const indices: number[] = [];
  for (let row = 0; row < NODES; row += 1) {
    for (let col = 0; col < NODES; col += 1) {
      const i = row * NODES + col;
      positions.set([col * STEP - half, 30 + col / 5, row * STEP - half], i * 3);
      normals[i * 3 + 1] = 1;
      uvs.set([col / (NODES - 1), row / (NODES - 1)], i * 2);
      if (row < NODES - 1 && col < NODES - 1) indices.push(i, i + NODES, i + NODES + 1, i, i + NODES + 1, i + 1);
    }
  }
  return { expressId: 1, positions, normals, uvs, indices: new Uint32Array(indices), color: [0.8, 0.78, 0.72, 1] };
}

function open(meshes: MeshData[] = [slope()]) {
  const native = appearanceInstanceScene([]);
  const renderer = new Renderer(document.createElement('canvas'));
  mock.method(renderer, 'isReady', () => true);
  mock.method(renderer, 'getScene', () => native.scene);
  mock.method(renderer, 'requestRender', () => {});
  const upload = mock.method(renderer, 'addMeshes', (added: MeshData[]) => {
    native.scene.appendToBatches(added, native.device, native.pipeline, false);
    return { ok: true as const, value: undefined };
  });
  setGlobalRendererRef({ current: renderer });
  const bounds = { min: { x: -6, y: 30, z: -5 }, max: { x: 6, y: 38, z: 5 } };
  const coordinateInfo = { originShift: { x: 0, y: 0, z: 0 }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false };
  const load = (loaded: MeshData[]) => useViewerStore.setState((state) => ({
    models: new Map([...state.models, ['terrain', { ...fixtureModel('terrain'), geometryResult: { meshes: loaded, totalVertices: 0, totalTriangles: 0, coordinateInfo } }]]),
    siteContextModels: new Map([['terrain', { kind: 'terrain' as const, attribution: [], issues: [], complete: true, origin: [0, 0, 0] as [number, number, number] }]]),
  }));
  useViewerStore.setState({ models: new Map([['ifc', { ...fixtureModel('ifc'), geometryResult: { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo } }]]) });
  load(meshes);
  return {
    uploads: () => upload.mock.callCount(),
    load,
    terrain: () => useViewerStore.getState().models.get('terrain')!.geometryResult!.meshes,
    cut: () => cutAnchorFootprintFromTerrain('ifc'),
    move: (x: number, z: number) => native.scene.setModelTranslation(modelIndices(useViewerStore.getState().models).get('ifc')!, [x, 0, z]),
  };
}

/** Area in plan. Ground that lies there twice counts twice. */
const area = (meshes: readonly MeshData[]) => meshes.reduce((sum, { indices, positions }) => {
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t]! * 3, indices[t + 1]! * 3, indices[t + 2]! * 3];
    sum += Math.abs((positions[b]! - positions[a]!) * (positions[c + 2]! - positions[a + 2]!)
      - (positions[c]! - positions[a]!) * (positions[b + 2]! - positions[a + 2]!)) / 2;
  }
  return sum;
}, 0);
const hasGround = (meshes: readonly MeshData[], x: number, z: number) => meshes.some(({ indices, positions }) => {
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => [positions[indices[t + k]! * 3]!, positions[indices[t + k]! * 3 + 2]!] as const);
    const side = (p: readonly [number, number], q: readonly [number, number]) => (q[0] - p[0]) * (z - p[1]) - (q[1] - p[1]) * (x - p[0]);
    const sides = [side(a!, b!), side(b!, c!), side(c!, a!)];
    if (sides.every((s) => s >= 0) || sides.every((s) => s <= 0)) return true;
  }
  return false;
});
const colours = (meshes: readonly MeshData[]) => new Set(meshes.map((mesh) => mesh.color.join()));
/** One hole of one pad, under the model at `x`, `z`; ground again where the pad was before. */
function onePad(meshes: readonly MeshData[], [x, z]: [number, number], before: [number, number]): void {
  const got = area(meshes);
  assert.ok(Math.abs(got - (SURFACE - PAD)) < 0.5, `expected ${SURFACE - PAD} m² of ground, got ${got}`);
  assert.equal(hasGround(meshes, x + 0.3, z + 0.1), false, 'the hole is under the model');
  assert.equal(hasGround(meshes, before[0] + 0.3, before[1] + 0.1), true, 'the old hole is closed');
}

test('after a switch to Topo, a cut closes the old hole and keeps the elevation colours (#14745)', async () => {
  const { cut, move, terrain } = open();
  await cut();
  applySiteContextVisualStyle('topographic-elevation');
  const bands = colours(terrain());
  assert.ok(bands.size >= 5);

  move(30, 20);
  await cut();
  onePad(terrain(), [30, 20], [0, 0]);
  assert.deepEqual(colours(terrain()), bands);

  // The same again: neither the bands nor the vertices pile up.
  const count = terrain().length;
  const vertices = terrain()[0]!.positions.length;
  for (const [x, z] of [[-30, 20], [30, 20]] as const) { move(x, z); await cut(); }
  onePad(terrain(), [30, 20], [-30, 20]);
  assert.equal(terrain().length, count);
  assert.equal(terrain()[0]!.positions.length, vertices);
});

test('the old hole closes whatever the order of styles and cuts, and leaving Topo leaves one surface (#14745)', async () => {
  const { cut, move, terrain } = open();
  applySiteContextVisualStyle('topographic-elevation');
  await cut();
  for (const style of ['architectural-clay', 'topographic-elevation', 'topographic-elevation', 'shadow-study', 'topographic-elevation'] as const) applySiteContextVisualStyle(style);
  move(30, 20);
  await cut();
  onePad(terrain(), [30, 20], [0, 0]);

  applySiteContextVisualStyle('architectural-clay');
  assert.equal(terrain().length, 1, 'the bands are one surface again');
  onePad(terrain(), [30, 20], [0, 0]);
  move(-30, -20);
  await cut();
  onePad(terrain(), [-30, -20], [30, 20]);
  assert.equal(colours(terrain()).size, 1);
});

test('in Topo a pad that covered a whole piece of terrain gives it back in all its colours (#14745)', async () => {
  const { cut, move, terrain } = open();
  const model = useViewerStore.getState().models.get('ifc')!;
  const geometry = model.geometryResult!;
  const large = { min: { x: -70, y: 30, z: -70 }, max: { x: 70, y: 38, z: 70 } };
  useViewerStore.getState().updateModel('ifc', { geometryResult: { ...geometry, coordinateInfo: { ...geometry.coordinateInfo, shiftedBounds: large } } });
  applySiteContextVisualStyle('topographic-elevation');
  const bands = colours(terrain());
  await cut();
  assert.equal(area(terrain()), 0);
  move(500, 0);
  await cut();
  assert.ok(Math.abs(area(terrain()) - SURFACE) < 0.5);
  assert.deepEqual(colours(terrain()), bands);
});

test('an image draped on the Topo terrain stays through a cut (#14745)', async () => {
  const { cut, move, terrain } = open();
  await cut();
  applySiteContextVisualStyle('topographic-elevation');
  const textureRef = { textureId: -3, url: 'ortho.png', repeatS: false, repeatT: false };
  const geometry = useViewerStore.getState().models.get('terrain')!.geometryResult!;
  useViewerStore.getState().updateModel('terrain', { geometryResult: { ...geometry, meshes: geometry.meshes.map((mesh) => ({ ...mesh, textureRef, color: [1, 1, 1, 1] as [number, number, number, number] })) } });
  move(30, 20);
  await cut();
  onePad(terrain(), [30, 20], [0, 0]);
  assert.ok(terrain().every((mesh) => mesh.textureRef?.textureId === -3 && mesh.color.every((c) => c === 1)));
});

test('a cut in Topo keeps the pre-alignment snapshot in step with the surface (#14745)', async () => {
  const { cut, terrain } = open();
  const [mesh] = terrain();
  useViewerStore.getState().updateModel('terrain', {
    preAlignment: { positions: [mesh!.positions], normals: [mesh!.normals], origins: [[100, 0, 0]], geometryAabbs: [], instancedGeometryAabbs: undefined,
      coordinateInfo: useViewerStore.getState().models.get('terrain')!.geometryResult!.coordinateInfo },
  });
  applySiteContextVisualStyle('topographic-elevation');
  await cut();
  const { preAlignment } = useViewerStore.getState().models.get('terrain')!;
  assert.equal(preAlignment?.positions.length, terrain().length, 'a slot for each band');
  assert.ok(preAlignment.positions.every((positions, i) => positions === terrain()[i]!.positions));
  assert.ok(preAlignment.origins.every((origin) => origin?.join() === '100,0,0'));
});

test('a terrain that is loaded again starts without the pads of the one before (#14745)', async () => {
  const { cut, load, move, terrain } = open();
  await cut();
  applySiteContextVisualStyle('topographic-elevation');
  await cut();
  useViewerStore.getState().removeModel('terrain');
  await cut();
  load([slope()]);
  move(30, 20);
  await cut();
  onePad(terrain(), [30, 20], [0, 0]);
});

test('a terrain removed while it is being cut does not come back to the scene (#14745)', async () => {
  const { cut, uploads } = open();
  const cutting = cut();
  useViewerStore.getState().removeModel('terrain');
  await cutting;
  assert.equal(uploads(), 0);
  assert.equal(useViewerStore.getState().models.has('terrain'), false);
});

test('the uncut surface is freed with its terrain (#14745)', async () => {
  setFlagsFromString('--expose-gc');
  const collect = runInNewContext('gc') as () => void;
  const { cut, load } = open([]);
  // The stand-in scene is not told about removals and would hold every mesh itself.
  setGlobalRendererRef(null);
  mock.restoreAll();
  const uncut = await (async () => {
    const mesh = slope();
    load([mesh]);
    await cut();
    applySiteContextVisualStyle('topographic-elevation');
    await cut();
    return new WeakRef(mesh.indices);
  })();
  const freed = async () => {
    for (let i = 0; i < 10 && uncut.deref(); i += 1) { await new Promise((done) => { setTimeout(done, 5); }); collect(); }
    return uncut.deref() === undefined;
  };
  assert.equal(await freed(), false, 'kept for the next cut');
  useViewerStore.getState().removeModel('terrain');
  assert.equal(await freed(), true);
});

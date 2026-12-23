/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What a pad cut starts from after the first one: the ground as it was before any pad (#14745). */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { Renderer } from '@ifc-lite/renderer';
import type { MeshData } from '@ifc-lite/geometry';
import { capturePreAlignment, restorePreAlignment } from '@/hooks/ingest/federationPreAlignment';
import { measureCpuGeometryHeld } from '@/lib/perf/cpuGeometryHeld';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { setGlobalRendererRef } from '@/lib/renderer-ref';
import { useViewerStore, type FederatedModel } from '@/store';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene';
import { fixtureModel } from '@/test/store-fixture';
import { applySiteContextVisualStyle, clearSavedSiteContextDrapes } from './apply-lookdev-style';
import { releaseContextBudgetsAfterSceneCleanup } from './context-budget-session';
import { cutAnchorFootprintFromTerrain } from './cut-terrain-footprint';
import { reconcileTerrainReplacement } from './terrain-replacement';
import { uncutTerrainMeshes } from './uncut-terrain';

const initial = useViewerStore.getState();
const store = () => useViewerStore.getState();
afterEach(() => {
  setGlobalRendererRef(null);
  clearSavedSiteContextDrapes();
  store().clearAllModels();
  useViewerStore.setState(initial, true);
  mock.restoreAll();
});

/** Square ground around the origin that rises to the east. */
function ground(expressId = 1, nodes = 61, step = 2, colourAndPlace: Partial<MeshData> = {}): MeshData {
  const half = ((nodes - 1) * step) / 2;
  const positions = new Float32Array(nodes * nodes * 3);
  const normals = new Float32Array(nodes * nodes * 3);
  const uvs = new Float32Array(nodes * nodes * 2);
  const indices = new Uint32Array((nodes - 1) ** 2 * 6);
  for (let i = 0; i < nodes * nodes; i += 1) {
    const col = i % nodes, row = Math.floor(i / nodes);
    positions.set([col * step - half, 30 + (col * step) / 10, row * step - half], i * 3);
    normals.set([-0.0995, 0.995, 0], i * 3);
    uvs.set([col / (nodes - 1), row / (nodes - 1)], i * 2);
    if (row < nodes - 1 && col < nodes - 1) indices.set([i, i + nodes, i + nodes + 1, i, i + nodes + 1, i + 1], (row * (nodes - 1) + col) * 6);
  }
  return { expressId, positions, normals, uvs, indices, color: [0.8, 0.78, 0.72, 1], ...colourAndPlace };
}
const SURFACE = 120 ** 2;

type Box = [minX: number, minZ: number, maxX: number, maxZ: number];
const SMALL: Box = [-6, -5, 6, 5];
/** Plan area of a building with the 0.25 m margin around it. */
const padOf = ([minX, minZ, maxX, maxZ]: Box) => (maxX - minX + 0.5) * (maxZ - minZ + 0.5);
const PAD = padOf(SMALL);
const frameOf = ([minX, minZ, maxX, maxZ]: Box) => {
  const bounds = { min: { x: minX, y: 30, z: minZ }, max: { x: maxX, y: 38, z: maxZ } };
  return { originShift: { x: 0, y: 0, z: 0 }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false };
};
const model = (id: string, meshes: MeshData[], box: Box = SMALL): [string, FederatedModel] => [id, {
  ...fixtureModel(id), geometryResult: { meshes, totalVertices: 0, totalTriangles: 0, coordinateInfo: frameOf(box) },
}];

const meshesOf = (id: string) => store().models.get(id)!.geometryResult!.meshes;
function area(meshes: readonly MeshData[]): number {
  let sum = 0;
  for (const { indices, positions } of meshes) {
    for (let t = 0; t < indices.length; t += 3) {
      const [a, b, c] = [indices[t]! * 3, indices[t + 1]! * 3, indices[t + 2]! * 3];
      sum += Math.abs((positions[b]! - positions[a]!) * (positions[c + 2]! - positions[a + 2]!) - (positions[c]! - positions[a]!) * (positions[b + 2]! - positions[a + 2]!)) / 2;
    }
  }
  return sum;
}
const near = (actual: number, expected: number, what = 'ground') => assert.ok(Math.abs(actual - expected) < 0.6, `${what}: expected about ${expected} m², got ${actual}`);
/** Whether there is ground at a point, origins included. */
const hasGround = (meshes: readonly MeshData[], x: number, z: number) => meshes.some(({ indices, positions, origin }) => {
  for (let t = 0; t < indices.length; t += 3) {
    const p = [0, 1, 2].map((k) => { const i = indices[t + k]! * 3; return [positions[i]! + (origin?.[0] ?? 0), positions[i + 2]! + (origin?.[2] ?? 0)] as const; });
    const sides = p.map(([ax, az], k) => { const [bx, bz] = p[(k + 1) % 3]!; return (bx - ax) * (z - az) - (bz - az) * (x - ax); });
    if (Math.abs(sides[0]! + sides[1]! + sides[2]!) > 1e-6 && (sides.every((s) => s >= 0) || sides.every((s) => s <= 0))) return true;
  }
  return false;
});

/** Terrains `t1`, `t2`, … and buildings, in a real scene. */
function open(terrains: MeshData[][], buildings: Record<string, Box> = { house: SMALL }) {
  const native = appearanceInstanceScene([]);
  const renderer = new Renderer(document.createElement('canvas'));
  const refusals: number[] = [];
  mock.method(renderer, 'isReady', () => true);
  mock.method(renderer, 'getScene', () => native.scene);
  mock.method(renderer, 'requestRender', () => {});
  mock.method(renderer, 'addMeshes', (added: MeshData[]) => {
    const at = refusals.findIndex((id) => added.some((mesh) => mesh.expressId === id));
    if (at >= 0) { refusals.splice(at, 1); return { ok: false as const, reason: 'device-lost' as const }; }
    native.scene.appendToBatches(added, native.device, native.pipeline, false);
    return { ok: true as const, value: undefined };
  });
  setGlobalRendererRef({ current: renderer });
  const info = { kind: 'terrain' as const, attribution: [], issues: [], complete: true, origin: [0, 0, 0] as [number, number, number] };
  useViewerStore.setState({
    models: new Map([...Object.entries(buildings).map(([id, box]) => model(id, [], box)), ...terrains.map((meshes, i) => model(`t${i + 1}`, meshes))]),
    siteContextModels: new Map(terrains.map((_, i) => [`t${i + 1}`, info])),
  });
  return {
    native,
    cut: (id = 'house') => cutAnchorFootprintFromTerrain(id),
    move: (id: string, x: number, z: number) => native.scene.setModelTranslation(modelIndices(store().models).get(id)!, [x, 0, z]),
    /** The next uploads with these express ids are refused, one each. */
    refuse: (...ids: number[]) => { refusals.push(...ids); },
    add: (id: string, box: Box) => useViewerStore.setState((s) => ({ models: new Map([...s.models, model(id, [], box)]) })),
  };
}

/** Other vertices in the shown meshes, as an alignment writes them. */
function place(id: string, to: (x: number, y: number, z: number) => [number, number, number], normal = (n: number[]) => n): void {
  const { geometryResult } = store().models.get(id)!;
  for (const mesh of geometryResult!.meshes) {
    const [positions, normals] = [new Float32Array(mesh.positions.length), new Float32Array(mesh.normals.length)];
    const [ox, oy, oz] = mesh.origin ?? [0, 0, 0];
    for (let i = 0; i < positions.length; i += 3) {
      const at = to(mesh.positions[i]! + ox, mesh.positions[i + 1]! + oy, mesh.positions[i + 2]! + oz);
      positions.set(at.map((value, axis) => value - [ox, oy, oz][axis]!), i);
      normals.set(normal([...mesh.normals.subarray(i, i + 3)]), i);
    }
    Object.assign(mesh, { positions, normals });
  }
}

// ---- Never worse than without the uncut ground ------------------------------

test('when all pads in the uncut ground are too much, this pad is cut into the ground as it is (#14745)', async () => {
  // 99,856 vertices. The narrow building crosses many triangles, and each gets vertices of its own.
  const narrow: Box = [-30, 20, 30, 20.1];
  const large: Box = [-15, -15, 15, 15];
  const { cut, move } = open([[ground(1, 316, 0.3)]], { house: large, narrow });
  const whole = area(meshesOf('t1'));
  await cut();
  move('house', 500, 0);
  const { cut: done, refused } = await cut('narrow');
  assert.deepEqual([done, refused], [['t1'], []]);
  near(area(meshesOf('t1')), whole - padOf(large) - padOf(narrow), 'the old hole stays, the new one is there');

  // The record still fits what is shown: with less to cut, everything closes.
  move('narrow', 500, 0);
  await cut('narrow');
  near(area(meshesOf('t1')), whole);
});

test('when the renderer refuses the uncut ground, this pad is cut into the ground as it is (#14745)', async () => {
  const { cut, move, refuse } = open([[ground()]]);
  await cut();
  move('house', 30, 20);
  refuse(1);
  const { cut: done, refused } = await cut();
  assert.deepEqual([done, refused], [['t1'], []]);
  near(area(meshesOf('t1')), SURFACE - 2 * PAD);
  assert.deepEqual(store().siteContextModels.get('t1')!.issues, []);
  await cut();
  near(area(meshesOf('t1')), SURFACE - PAD);
  assert.ok(hasGround(meshesOf('t1'), 0.3, 0.1));
});

test('a terrain that is refused keeps its record, and the others go on (#14745)', async () => {
  const { cut, move, refuse } = open([[ground(1)], [ground(2)]]);
  await cut();
  const before = store().models.get('t2')!.geometryResult;
  move('house', 30, 20);
  refuse(2, 2);
  const { cut: done, refused } = await cut();
  assert.deepEqual([done, refused.map(({ modelId }) => modelId)], [['t1'], ['t2']]);
  near(area(meshesOf('t1')), SURFACE - PAD);
  assert.equal(store().models.get('t2')!.geometryResult, before);
  await cut();
  for (const id of ['t1', 't2']) {
    near(area(meshesOf(id)), SURFACE - PAD, id);
    assert.equal(hasGround(meshesOf(id), 30.3, 20.1), false);
  }
});

for (const value of [Number.NaN, Infinity]) {
  test(`a terrain with a point at ${value} is refused, not taken for one the pad does not reach (#14745)`, async () => {
    const broken = ground();
    broken.positions[0] = value;
    const { cut } = open([[broken]]);
    const { cut: done, refused } = await cut();
    assert.deepEqual([done, refused.map(({ modelId }) => modelId)], [[], ['t1']]);
    assert.match(refused[0]!.reason, /^The terrain has a point/);
    assert.equal(meshesOf('t1')[0], broken);
    assert.deepEqual([...uncutTerrainMeshes()], []);
  });
}

for (const [what, damage] of [
  ['a height that is not a number', (mesh) => { mesh.positions[1] = Number.NaN; }],
  ['an infinite normal', (mesh) => { mesh.normals[1] = Infinity; }],
  ['an image position that is not a number', (mesh) => { mesh.uvs![0] = Number.NaN; }],
  ['several objects in one mesh', (mesh) => { mesh.entityIds = new Uint32Array(mesh.positions.length / 3); }],
] as Array<[string, (mesh: MeshData) => void]>) {
  test(`a terrain is also refused for ${what} in a piece the pad does not reach (#14745)`, async () => {
    const east = ground(2, 4, 2, { origin: [200, 0, 0] });
    damage(east);
    const pieces = [ground(1), east];
    const { cut } = open([pieces]);
    const { cut: done, refused } = await cut();
    assert.deepEqual([done, refused.map(({ modelId }) => modelId)], [[], ['t1']]);
    assert.deepEqual(meshesOf('t1').map((mesh, i) => mesh === pieces[i]), [true, true]);
    assert.deepEqual([...uncutTerrainMeshes()], []);
  });
}

for (const withSkirt of [false, true]) {
  test(`a terrain a pad covered whole${withSkirt ? ' but for its skirt' : ''} is not reported as cut when it cannot come back (#14745)`, async () => {
    const { uvs: _uvs, ...skirt } = ground(2, 4, 2, { origin: [200, 0, 0] });
    const large: Box = [-70, -70, 70, 70];
    const { cut, move, refuse } = open([withSkirt ? [ground(1), skirt] : [ground(1)]], { house: large });
    await cut();
    assert.deepEqual(meshesOf('t1').map((mesh) => mesh.expressId), withSkirt ? [2] : []);
    const shown = store().models.get('t1')!.geometryResult;
    move('house', 500, 0);
    refuse(1);
    const { cut: done, refused } = await cut();
    assert.deepEqual([done, refused.map(({ modelId }) => modelId)], [[], ['t1']]);
    assert.match(refused[0]!.reason, /device-lost/);
    assert.equal(store().models.get('t1')!.geometryResult, shown);

    // The record is still there, so the ground comes back as soon as the renderer takes it.
    assert.deepEqual((await cut()).cut, ['t1']);
    near(area(meshesOf('t1').filter((mesh) => mesh.expressId === 1)), SURFACE);
  });
}

// ---- Other ground or another building under the same id ---------------------

test('a terrain that is replaced under the same id is not taken for the old one (#14745)', async () => {
  const { cut, move } = open([[ground()]]);
  await cut();
  const { geometryResult } = store().models.get('t1')!;
  move('house', 30, 20);
  const other = ground(1, 41);
  store().updateModel('t1', { geometryResult: { ...geometryResult!, meshes: [other] } });
  await cut();
  near(area(meshesOf('t1')), 80 ** 2 - PAD, 'the new ground, with one pad');
});

test('other points under the same triangles are not taken for the old terrain (#14745)', async () => {
  const { cut, move } = open([[ground()]]);
  await cut();
  const { geometryResult } = store().models.get('t1')!;
  const [cutMesh] = geometryResult!.meshes;
  move('house', 30, 20);
  // The index buffer is the one of the last cut, so only the vertices tell.
  const { positions } = cutMesh!;
  store().updateModel('t1', { geometryResult: { ...geometryResult!, meshes: [{ ...cutMesh!, positions: positions.map((value, i) => (i % 3 === 1 ? Math.sin(i) : value)) }] } });
  await cut();
  near(area(meshesOf('t1')), SURFACE - 2 * PAD, 'its own hole and the new pad');
  assert.ok(Math.max(...meshesOf('t1')[0]!.positions.filter((_, i) => i % 3 === 1)) <= 1, 'its own heights');
});

test('a building that is replaced gets the pad of its new footprint, also by a cut for another one (#14745)', async () => {
  const shed: Box = [40, 40, 44, 44];
  const { cut } = open([[ground()]], { house: SMALL, shed });
  await cut();
  const wide: Box = [-10, -5, 10, 5];
  store().updateModel('house', { geometryResult: model('house', [], wide)[1].geometryResult });
  await cut('shed');
  near(area(meshesOf('t1')), SURFACE - padOf(wide) - padOf(shed));
});

// ---- Pads of several buildings ----------------------------------------------

test('pads follow their buildings: hidden ones stay, removed ones close at the next cut (#14745)', async () => {
  const shed: Box = [40, 40, 44, 44];
  const { add, cut, move } = open([[ground()]], { house: SMALL, shed });
  await cut();
  await cut('shed');
  near(area(meshesOf('t1')), SURFACE - PAD - padOf(shed));

  store().setModelVisibility('house', false);
  move('shed', -20, -90);
  await cut('shed');
  near(area(meshesOf('t1')), SURFACE - PAD - padOf(shed), 'the hidden building keeps its pad');

  store().removeModel('house');
  near(area(meshesOf('t1')), SURFACE - PAD - padOf(shed), 'nothing changes by itself');
  add('house', SMALL); // Another building with the same id. Nobody cut a pad for it.
  await cut('shed');
  near(area(meshesOf('t1')), SURFACE - padOf(shed));
  assert.ok(hasGround(meshesOf('t1'), 0.3, 0.1));
});

// ---- Changes while the clipper works ----------------------------------------

for (const [what, change] of [
  ['the terrain moves', (s: ReturnType<typeof open>) => s.move('t1', 5, 0)],
  ['the terrain is aligned again', () => place('t1', (x, y, z) => [x + 5, y, z])],
  ['the terrain changes its style', () => applySiteContextVisualStyle('topographic-elevation')],
  ['another building with a pad moves', (s: ReturnType<typeof open>) => s.move('shed', -20, -90)],
  ['another building with a pad is removed', () => store().removeModel('shed')],
] as const) {
  test(`when ${what} during a cut, neither the ground nor the record of it changes (#14745)`, async () => {
    const shed: Box = [40, 40, 44, 44];
    const scene = open([[ground()]], { house: SMALL, shed });
    await scene.cut();
    await scene.cut('shed');
    scene.move('house', 30, -20);
    const cutting = scene.cut();
    change(scene);
    const shown = store().models.get('t1')!.geometryResult;
    assert.deepEqual(await cutting, { cut: [], refused: [], skipped: ['t1'] });
    assert.equal(store().models.get('t1')!.geometryResult, shown);
    await scene.cut();
    near(area(meshesOf('t1')), SURFACE - PAD - (store().models.has('shed') ? padOf(shed) : 0));
  });
}

test('a terrain removed during a cut leaves no record behind (#14745)', async () => {
  const { cut } = open([[ground()]]);
  await cut();
  const cutting = cut();
  store().removeModel('t1');
  await cutting;
  assert.deepEqual([...uncutTerrainMeshes()], []);
});

// ---- The terrain in another place -------------------------------------------

test('after the terrain was turned and shifted, the old hole closes in the new place (#14745)', async () => {
  const angle = 0.4, [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const { cut, move } = open([[ground(1, 61, 2, { origin: [3, 0, -2] })]]);
  await cut();
  place('t1', (x, y, z) => [x * cos + z * sin + 12, y - 4, -x * sin + z * cos - 7], ([x, y, z]) => [x! * cos + z! * sin, y!, -x! * sin + z! * cos]);
  move('house', 30, 20);
  await cut();
  const meshes = meshesOf('t1');
  near(area(meshes), SURFACE - PAD);
  assert.ok(hasGround(meshes, 12.3, -6.9), 'the old hole, where it is now');
  assert.equal(hasGround(meshes, 30.3, 20.1), false);
  const [{ positions, normals, origin }] = meshes as [MeshData];
  for (let i = 0; i < positions.length; i += 3) {
    const [x, y, z] = [positions[i]! + origin![0] - 12, positions[i + 1]! + origin![1] + 4, positions[i + 2]! + origin![2] + 7];
    const east = x * cos - z * sin - 3; // Back in the ground's own frame, where it rises 1 in 10 to the east.
    assert.ok(Math.abs(y - (30 + (east + 60) / 10)) < 2e-3, `height ${y} at ${east}`);
    assert.ok(Math.hypot(normals[i]! + 0.0995 * cos, normals[i + 1]! - 0.995, normals[i + 2]! - 0.0995 * sin) < 1e-3, 'the light falls the same way');
  }
});

test('a shift of the origin alone needs no new vertices (#14745)', async () => {
  const { cut, move } = open([[ground(1, 61, 2, { origin: [0, 0, 0] })]]);
  await cut();
  const uncut = [...uncutTerrainMeshes()][0]![0]!.positions;
  for (const mesh of meshesOf('t1')) mesh.origin = [100, 0, 0];
  move('house', 130, 20);
  await cut();
  assert.equal([...uncutTerrainMeshes()][0]![0]!.positions, uncut);
  near(area(meshesOf('t1')), SURFACE - PAD);
  assert.ok(hasGround(meshesOf('t1'), 100.3, 0.1));
});

test('when the move does not carry over, the cut starts from the ground as it is (#14745)', async () => {
  const { cut, move } = open([[ground()]]);
  await cut();
  place('t1', (x, y, z) => [x + (z * z) / 500, y, z]); // Bent: the old hole cannot be placed in it.
  const bent = area(meshesOf('t1'));
  move('house', 30, 20);
  const { cut: done } = await cut();
  assert.deepEqual(done, ['t1']);
  near(area(meshesOf('t1')), bent - PAD, 'the old hole stays');
  move('house', -30, 20);
  await cut();
  near(area(meshesOf('t1')), bent - PAD, 'from here on, holes close again');
});

test('the ground can be aligned again after a pad covered a whole piece in Topo (#14745)', async () => {
  const pieces = () => [ground(1), ground(2, 4, 2, { origin: [200, 0, 0] }), ground(3, 21, 2, { origin: [300, 0, 0] })];
  const large: Box = [190, -10, 210, 10];
  const { cut, move } = open([pieces()], { house: large });
  const { geometryResult } = store().models.get('t1')!;
  const preAlignment = capturePreAlignment(geometryResult!);
  store().updateModel('t1', { preAlignment });
  for (const mesh of geometryResult!.meshes) mesh.origin = [(mesh.origin?.[0] ?? 0) + 50, 0, 0];
  move('house', 50, 0);
  applySiteContextVisualStyle('topographic-elevation');
  await cut();
  assert.deepEqual([...new Set(meshesOf('t1').map((mesh) => mesh.expressId))], [1, 3]);
  move('house', 550, 0);
  await cut();

  for (const style of ['topographic-elevation', 'architectural-clay'] as const) {
    applySiteContextVisualStyle(style);
    const model = store().models.get('t1')!;
    assert.equal(model.preAlignment!.positions.length, model.geometryResult!.meshes.length);
    const restored = { ...model.geometryResult!, meshes: model.geometryResult!.meshes.map((mesh) => ({ ...mesh })) };
    restorePreAlignment(restored, model.preAlignment!);
    for (const { expressId, origin, positions } of restored.meshes) {
      assert.equal(origin?.[0] ?? 0, [0, 200, 300][expressId - 1]);
      assert.equal(positions.length / 3, [61 ** 2, 16, 21 ** 2][expressId - 1]);
    }
  }
  assert.deepEqual(meshesOf('t1').map((mesh) => mesh.expressId), [1, 2, 3]);
});

test('a covered piece of a draped terrain comes back with the image (#14745)', async () => {
  const large: Box = [55, -10, 85, 10];
  const { cut, move } = open([[ground(1), ground(2, 4, 2, { origin: [70, 0, 0] })]], { house: large });
  const textureRef = { textureId: -3, url: 'ortho.png', repeatS: false, repeatT: false };
  const { geometryResult } = store().models.get('t1')!;
  // One image over both pieces, from x = -100 to 100 and z = -100 to 100.
  const drape = (mesh: MeshData): MeshData => ({ ...mesh, textureRef, color: [1, 1, 1, 1], uvs: Float32Array.from(mesh.uvs!, (_, i) => (
    (mesh.positions[Math.floor(i / 2) * 3 + (i % 2) * 2]! + (mesh.origin?.[(i % 2) * 2] ?? 0) + 100) / 200)) });
  store().updateModel('t1', { geometryResult: { ...geometryResult!, meshes: geometryResult!.meshes.map(drape) } });
  await cut();
  assert.deepEqual(meshesOf('t1').map((mesh) => mesh.expressId), [1]);
  move('house', 500, 0);
  await cut();
  const back = meshesOf('t1').find((mesh) => mesh.expressId === 2)!;
  assert.equal(back.textureRef?.textureId, -3);
  drape(back).uvs!.forEach((value, i) => assert.ok(Math.abs(value - back.uvs![i]!) < 1e-5));
});

// ---- Under a regional terrain -----------------------------------------------

for (const restyled of [false, true]) {
  test(`with a regional terrain on top, removing it brings back neither an old hole nor loses a pad${restyled ? ', also after a style change' : ''} (#14745)`, async () => {
    const { cut, move, native } = open([[ground(1)], [ground(2, 11, 2, { origin: [-40, 2, -40] })]]);
    const info = {
      kind: 'terrain' as const, origin: [0, 0, 0] as [number, number, number], attribution: [], issues: [], complete: true,
      terrainReplacement: { compatibilityKey: 'DSM/EGM2008', sourceId: 'src' },
      snapshot: {
        sources: [], frame: { crs: 'EPSG:32632', verticalCrs: 'EPSG:3855', origin: [0, 0, 0] as [number, number, number], axes: 'east-north-up' as const, unit: 'metre' as const },
        coverage: { status: 'complete' as const, requestedExtent: null, receivedExtent: null, reasons: [] },
      },
    };
    useViewerStore.setState((s) => ({ siteContextModels: new Map([['t1', info], ['t2', info]]),
      models: new Map([...s.models].map(([id, m]) => [id, { ...m, federationAlignmentStatus: 'same-crs' as const }])) }));
    native.scene.appendToBatches(meshesOf('t2').map((mesh) => ({ ...mesh, modelIndex: modelIndices(store().models).get('t2') })), native.device, native.pipeline, false);
    await reconcileTerrainReplacement();
    const REGION = 20 ** 2;
    near(area(meshesOf('t1')), SURFACE - REGION, 'the regional terrain takes its place');
    await cut();
    near(area(meshesOf('t1')), SURFACE - REGION - PAD);
    if (restyled) {
      applySiteContextVisualStyle('topographic-elevation');
      // The style change starts taking the regional terrain out again by itself.
      for (let i = 0; i < 200 && area(meshesOf('t1')) > SURFACE - REGION; i += 1) await new Promise((done) => { setTimeout(done, 5); });
      near(area(meshesOf('t1')), SURFACE - REGION - PAD, 'in the new style');
    }
    move('house', 30, 20);
    await cut();
    near(area(meshesOf('t1')), SURFACE - REGION - PAD, 'both holes');
    store().updateModel('t2', { visible: false });
    await reconcileTerrainReplacement();
    near(area(meshesOf('t1')), SURFACE - PAD, 'the regional terrain is off');
    assert.ok(hasGround(meshesOf('t1'), 0.3, 0.1) && !hasGround(meshesOf('t1'), 30.3, 20.1));
    native.scene.clearFlatGeometryForRebuild([], new Set());
    releaseContextBudgetsAfterSceneCleanup(native.scene, new Set());
  });
}

// ---- Memory -----------------------------------------------------------------

test('the uncut ground costs one more surface, and is given back with the terrain or the session (#14745)', async (t) => {
  const held = () => measureCpuGeometryHeld({ models: store().models.values(), uncutTerrain: uncutTerrainMeshes() }).owners['siteContext.uncutTerrain']?.exclusiveBytes ?? 0;
  for (const [what, nodes, step] of [['500 m', 224, 1000 / 223], ['the vertex limit', 315, 1]] as const) {
    const { cut, move } = open([[ground(1, nodes, step)]]);
    assert.equal(held(), 0);
    await cut();
    const mesh = ground(1, nodes, step);
    const surface = mesh.positions.byteLength + mesh.normals.byteLength + mesh.uvs!.byteLength + mesh.indices.byteLength;
    const afterCut = held();
    assert.equal(afterCut, surface);
    place('t1', (x, y, z) => [x + 5, y, z]);
    const aligned = held();
    move('house', 30, 20);
    await cut();
    assert.equal(held(), surface, 'cutting again and aligning do not add up');
    t.diagnostic(`${what}: ${nodes ** 2} vertices, ${(afterCut / 2 ** 20).toFixed(2)} MiB, until the next cut after an alignment ${(aligned / 2 ** 20).toFixed(2)} MiB`);
    if (nodes === 224) store().removeModel('t1'); else store().clearAllModels();
    assert.deepEqual([...uncutTerrainMeshes()], []);
  }
});

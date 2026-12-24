/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The aerial image of a terrain after it was taken off or cut away (#14906): put on again it shows
 * every point of the ground where that point is, and ground a pad had covered comes back with it.
 * The drape, the cut and the styles are the real ones; only the network and the canvas are not.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { Renderer } from '@ifc-lite/renderer';
import type { MeshData } from '@ifc-lite/geometry';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { drapeRasterOnTerrains } from '@/hooks/ingest/terrainImageryDrape';
import { measureCpuGeometryHeld } from '@/lib/perf/cpuGeometryHeld';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { setGlobalRendererRef } from '@/lib/renderer-ref';
import { useViewerStore } from '@/store';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene';
import { fixtureModel } from '@/test/store-fixture';
import { applySiteContextVisualStyle, clearSavedSiteContextDrapes } from './apply-lookdev-style';
import { resolveContextPalette, SITE_CONTEXT_MATERIALS } from './context-lookdev';
import { cutAnchorFootprintFromTerrain } from './cut-terrain-footprint';
import { drapeSiteContextTerrain } from './site-context-imagery';
import { siteContextSpatialReference } from './site-context-model';
import { uncutTerrainMeshes } from './uncut-terrain';

const initial = useViewerStore.getState();
const store = () => useViewerStore.getState();

/** An image that knows which part of the country it shows, and how often it was asked for. */
interface Picture { width: number; height: number; box: number[]; request: number; close(): void }
let requests = 0;
const globals = { fetch: globalThis.fetch, createImageBitmap: globalThis.createImageBitmap, OffscreenCanvas: globalThis.OffscreenCanvas };
beforeEach(() => {
  requests = 0;
  class Canvas {
    drawn?: Picture;
    constructor(readonly width: number, readonly height: number) {}
    getContext() {
      return { fillRect() {}, drawImage: (source: Picture | Canvas) => { this.drawn = source instanceof Canvas ? source.drawn : source; }, getImageData: () => ({ data: new Uint8ClampedArray(4).fill(255) }) };
    }
    transferToImageBitmap(): Picture { return { ...this.drawn!, width: this.width, height: this.height }; }
  }
  Object.assign(globalThis, {
    OffscreenCanvas: Canvas,
    fetch: async (input: RequestInfo | URL) => {
      const box = new URL(String(input)).searchParams.get('BBOX')!.split(',').map(Number);
      return new Response(JSON.stringify({ box, request: ++requests }), { headers: { 'content-type': 'image/jpeg' } });
    },
    createImageBitmap: async (blob: Blob): Promise<Picture> => ({ width: 1, height: 1, close() {}, ...JSON.parse(await blob.text()) }),
  });
});
afterEach(() => {
  Object.assign(globalThis, globals);
  setGlobalRendererRef(null);
  clearSavedSiteContextDrapes();
  store().clearAllModels();
  useViewerStore.setState(initial, true);
  mock.restoreAll();
});

/** 600 m around the model in 4 x 4 pieces: the four in the middle get the near image, the others the far one. */
const EAST = 2_680_828, NORTH = 1_251_442, HALF = 300, STEPS = 6;
const SITE: [number, number, number, number] = [EAST - HALF, NORTH - HALF, EAST + HALF, NORTH + HALF];
function piece(row: number, col: number): MeshData {
  const side = STEPS + 1, size = (2 * HALF) / 4;
  const positions = new Float32Array(side * side * 3), normals = new Float32Array(side * side * 3), uvs = new Float32Array(side * side * 2);
  const indices: number[] = [];
  for (let i = 0; i < side * side; i += 1) {
    const x = (col + (i % side) / STEPS) * size - HALF, z = (row + Math.floor(i / side) / STEPS) * size - HALF;
    positions.set([x, 400 + x / 20, z], i * 3);
    normals.set([-0.05, 0.99875, 0], i * 3);
    uvs.set([(x + HALF) / (2 * HALF), (z + HALF) / (2 * HALF)], i * 2);
    if (i % side < STEPS && i < side * STEPS) indices.push(i, i + side, i + side + 1, i, i + side + 1, i + 1);
  }
  return { expressId: row * 4 + col + 1, positions, normals, uvs, indices: new Uint32Array(indices), color: [0.8, 0.78, 0.72, 1] };
}
const PIECES = [0, 1, 2, 3].flatMap((row) => [0, 1, 2, 3].map((col) => piece(row, col)));

type Box = [minX: number, minZ: number, maxX: number, maxZ: number];
function open(house: Box, pieces = PIECES) {
  const native = appearanceInstanceScene([]);
  const renderer = new Renderer(document.createElement('canvas'));
  const calls = [
    mock.method(renderer, 'isReady', () => true),
    mock.method(renderer, 'getScene', () => native.scene),
    mock.method(renderer, 'requestRender', () => {}),
    mock.method(renderer, 'addMeshes', () => ({ ok: true as const, value: undefined })),
  ];
  setGlobalRendererRef({ current: renderer });
  const model = (id: string, meshes: MeshData[], [minX, minZ, maxX, maxZ]: Box) => {
    const bounds = { min: { x: minX, y: 400, z: minZ }, max: { x: maxX, y: 410, z: maxZ } };
    return [id, { ...fixtureModel(id), geometryResult: { meshes, totalVertices: 0, totalTriangles: 0,
      coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false } } }] as const;
  };
  useViewerStore.setState({
    models: new Map([model('house', [], house), model('terrain', pieces.map((mesh) => ({ ...mesh })), [-HALF, -HALF, HALF, HALF])].map(([id, loaded]) => [id, { ...loaded,
      ...(id === 'terrain' ? { spatialReference: siteContextSpatialReference({ crs: 'EPSG:2056', verticalCrs: null, origin: [EAST, NORTH, 0] }, 'terrain') } : {}) }] as const)),
    siteContextModels: new Map([['terrain', { kind: 'terrain' as const, attribution: [], issues: [], complete: true, origin: [EAST, NORTH, 0] as [number, number, number], planBox: SITE }]]),
    siteContextVisualStyle: 'satellite-natural',
  });
  return {
    /** A recorded call holds on to its arguments, and by its stack to what the caller had. */
    forgetCalls: () => calls.forEach((method) => method.mock.resetCalls()),
    cut: () => cutAnchorFootprintFromTerrain('house'),
    moveAway: () => native.scene.setModelTranslation(modelIndices(store().models).get('house')!, [5000, 0, 0]),
  };
}
const drape = () => drapeSiteContextTerrain('terrain', { imagery: true });
const hazard = (on: boolean) => drapeSiteContextTerrain('terrain', { hazard: on });
const meshes = () => store().models.get('terrain')!.geometryResult!.meshes;
const pictureOf = (mesh: MeshData) => mesh.textureBitmap as unknown as Picture | undefined;
const imagery = () => store().siteContextModels.get('terrain')!.imagery;

/** The largest distance in metres between a point of the ground and what the image shows there. */
function imageOffset(shown: readonly MeshData[]): number {
  let worst = 0;
  for (const { positions, uvs, ...mesh } of shown) {
    const picture = pictureOf(mesh as MeshData);
    assert.ok(picture && uvs, `piece ${mesh.expressId} has no image`);
    const [minE, minN, maxE, maxN] = picture.box as [number, number, number, number];
    // The image lies inside a border of one texel.
    const across = (value: number, texels: number) => {
      // Beyond the image the border is shown, wherever the coordinates point.
      assert.ok(value * texels > 0.5 && value * texels < texels - 0.5, `piece ${mesh.expressId} reaches beyond its image`);
      return (value * texels - 1) / (texels - 2);
    };
    for (let i = 0; i < positions.length / 3; i += 1) {
      const east = minE + across(uvs[i * 2]!, picture.width) * (maxE - minE);
      const north = maxN - across(uvs[i * 2 + 1]!, picture.height) * (maxN - minN);
      worst = Math.max(worst, Math.hypot(east - (EAST + positions[i * 3]!), north - (NORTH - positions[i * 3 + 2]!)));
    }
  }
  return worst;
}
const inPlace = (what: string) => {
  const offset = imageOffset(meshes());
  assert.ok(offset < 0.05, `${what}: the image is ${offset.toFixed(1)} m off`);
};
/** A building over the whole site, one over the piece in the corner, and one in the middle. */
const ALL: Box = [-310, -310, 310, 310], CORNER: Box = [-310, -310, -140, -140], MIDDLE: Box = [-10, -10, 10, 10];

test('an image put on again in Clay shows the ground where it is, near and far (#14906)', async () => {
  open(MIDDLE);
  await drape();
  assert.equal(new Set(meshes().map((mesh) => mesh.textureRef!.textureId)).size, 2, 'a near and a far image');
  inPlace('the first image');
  applySiteContextVisualStyle('architectural-clay');
  assert.ok(meshes().every((mesh) => !mesh.textureRef));
  await drape();
  inPlace('the second image');
});

test('an image put on again after a pad cut shows the ground where it is (#14906)', async () => {
  const { cut } = open(MIDDLE);
  await drape();
  await cut();
  inPlace('after the cut');
  await drape();
  inPlace('put on again over the cut ground');
  applySiteContextVisualStyle('architectural-clay');
  await drape();
  inPlace('put on again after Clay');
});

for (const [crs, east, north] of [['EPSG:2056', EAST, NORTH], ['EPSG:32632', 462_999, 5_250_714]] as const) {
  test(`an aerial image put on after an image file of the user's own in ${crs} shows the ground where it is (#14919)`, async () => {
    const { cut } = open(MIDDLE);
    const raster = async () => {
      // 200 x 160 m, turned a little, somewhere on the site: it covers a part of the ground.
      const [outcome] = await drapeRasterOnTerrains({
        name: 'own.tif', source: 'file',
        placement: { width: 400, height: 320, affine: { a: 0.5, b: 0.02, c: east - 100, d: 0.02, e: -0.5, f: north + 80 }, crs, crsSource: 'test', placement: 'GeoTIFF' },
        texture: async () => ({ bitmap: { width: 402, height: 322, box: [], request: 0, close() {} } as never, imageWidth: 400, imageHeight: 320 }),
      });
      assert.ok(outcome!.result.ok, outcome!.result.ok ? '' : outcome!.result.message);
    };
    await raster();
    applySiteContextVisualStyle('architectural-clay');
    await drape();
    inPlace('after Clay');
    await raster();
    await cut();
    applySiteContextVisualStyle('architectural-clay');
    await drape();
    inPlace('after a second file, a pad cut and Clay');
  });
}

// Such a sliver is nearly a line: from its points alone, 0.5 mm do not tell where the image lies, and 3 mm only roughly.
for (const millimetres of [0.5, 3]) for (const what of ['a change to Clay', 'a new image']) {
  test(`after ${what} the ground closes where a pad had left ${millimetres} mm of a piece (#14919)`, async () => {
    const { cut, moveAway } = open([-310, -310, -150.25 - millimetres / 1000, -140]);
    await drape();
    await cut();
    const xs = meshes().find((mesh) => mesh.expressId === 1)!.positions.filter((_, i) => i % 3 === 0);
    assert.ok(Math.max(...xs) - Math.min(...xs) < 0.004, 'setup: a sliver is left');
    if (what === 'a new image') await drape();
    else applySiteContextVisualStyle('architectural-clay');
    moveAway();
    await cut();
    const size = (mesh: MeshData) => mesh.indices.length;
    assert.deepEqual(meshes().map(size), PIECES.map(size), 'all of the ground is back');
    if (what === 'a new image') inPlace('the ground that came back');
    await drape();
    inPlace('one more image');
  });
}

test('terrain whose own coordinates bend keeps none of an image file, and imagery is refused rather than misplaced (#14919)', async () => {
  // An image file always lies on the ground as a plain stretch and turn; one that bends is refused before.
  const { cut } = open(MIDDLE);
  const skirt: MeshData = { ...PIECES[0]!, expressId: 99, uvs: undefined, material: { roughness: SITE_CONTEXT_MATERIALS.skirt.roughness } as MeshData['material'] };
  const { geometryResult } = store().models.get('terrain')!;
  const bent = geometryResult!.meshes.map((mesh) => ({ ...mesh, uvs: mesh.uvs!.map((value) => value + 0.01 * value * (1 - value)) }));
  store().updateModel('terrain', { geometryResult: { ...geometryResult!, meshes: [...bent, skirt] } });
  const ground = () => meshes().filter((mesh) => mesh.expressId !== 99);
  const [outcome] = await drapeRasterOnTerrains({
    name: 'own.tif', source: 'file',
    placement: { width: 400, height: 400, affine: { a: 2, b: 0, c: EAST - 400, d: 0, e: -2, f: NORTH + 400 }, crs: 'EPSG:2056', crsSource: 'test', placement: 'GeoTIFF' },
    texture: async () => ({ bitmap: { width: 402, height: 402, box: [], request: 0, close() {} } as never, imageWidth: 400, imageHeight: 400 }),
  });
  assert.ok(outcome!.result.ok, outcome!.result.ok ? '' : outcome!.result.message);
  assert.ok(ground().every((mesh) => mesh.textureRef && mesh.uvs), 'setup: the file is on all of the ground');

  const palette = resolveContextPalette('architectural-clay');
  const isPlainGround = (what: string) => {
    assert.ok(ground().every((mesh) => !mesh.textureRef && !mesh.uvs), `${what}: no piece keeps coordinates of the file`);
    assert.deepEqual(ground().map((mesh) => [...mesh.color]), ground().map(() => [...palette.terrain]), `${what}: ground has the colour of ground`);
    assert.deepEqual([...meshes().find((mesh) => mesh.expressId === 99)!.color], [...palette.skirt], `${what}: the skirt that of a skirt`);
  };
  const isRefused = async (what: string) => {
    const before = meshes();
    await assert.rejects(drape(), /The terrain has no plan extent to request map layers for\./, what);
    assert.equal(meshes(), before, `${what}: nothing changes`);
    assert.deepEqual([requests, imagery()], [0, undefined]);
  };
  applySiteContextVisualStyle('architectural-clay');
  isPlainGround('after Clay');
  await isRefused('after Clay');

  // Ground is also cut as ground: a skirt would be passed over.
  const full = ground().reduce((sum, mesh) => sum + mesh.indices.length, 0);
  const { cut: done } = await cut();
  assert.deepEqual(done, ['terrain']);
  assert.notEqual(ground().reduce((sum, mesh) => sum + mesh.indices.length, 0), full, 'the pad is cut into it');
  isPlainGround('after a pad cut');
  await isRefused('after a pad cut');
});

test('ground under a pad that covered the whole terrain comes back with its image (#14906)', async () => {
  const { cut, moveAway } = open(ALL);
  await drape();
  const pictures = meshes().map(pictureOf);
  await cut();
  assert.equal(meshes().length, 0);
  moveAway();
  await cut();
  assert.equal(meshes().length, PIECES.length);
  inPlace('the ground that came back');
  assert.deepEqual(meshes().map((mesh) => pictures.indexOf(pictureOf(mesh)) >= 0), PIECES.map(() => true));
  assert.ok(imagery());
});

test('the image comes back with the ground after a second cut that still covers it (#14906)', async () => {
  const { cut, moveAway } = open(ALL);
  await drape();
  await cut();
  await cut();
  moveAway();
  await cut();
  inPlace('the ground that came back');
});

test('an image that was switched off meanwhile does not come back (#14906)', async () => {
  const { cut, moveAway } = open(ALL);
  await drape();
  await cut();
  applySiteContextVisualStyle('architectural-clay');
  assert.equal(imagery(), undefined, 'the terrain no longer counts as having an image');
  moveAway();
  await cut();
  assert.equal(meshes().length, PIECES.length);
  assert.ok(meshes().every((mesh) => !mesh.textureRef && !mesh.textureBitmap));
  await drape();
  inPlace('a new image on the ground that came back');
});

test('an image that was replaced meanwhile does not come back (#14906)', async () => {
  const { cut, moveAway } = open(CORNER);
  await drape();
  await cut();
  assert.equal(meshes().length, PIECES.length - 1);
  const old = requests;
  await drape();
  moveAway();
  await cut();
  assert.equal(meshes().length, PIECES.length);
  assert.ok(meshes().every((mesh) => pictureOf(mesh)!.request > old));
  inPlace('the ground that came back');
});

test('an image kept for covered ground is in the account of geometry memory, and goes with the terrain (#14906)', async () => {
  const { cut } = open(ALL);
  const kept = () => measureCpuGeometryHeld({ models: store().models.values(), uncutTerrain: uncutTerrainMeshes() }).keptImages;
  await drape();
  assert.deepEqual(kept(), { images: 0, bytes: 0 });
  const pictures = new Set(meshes().map((mesh) => pictureOf(mesh)!));
  await cut();
  assert.deepEqual(kept(), { images: 2, bytes: [...pictures].reduce((sum, { width, height }) => sum + width * height * 4, 0) });
  applySiteContextVisualStyle('architectural-clay');
  assert.deepEqual(kept(), { images: 0, bytes: 0 }, 'switching the image off lets go of it');
  applySiteContextVisualStyle('satellite-natural');
  store().removeModel('terrain');
  assert.deepEqual([...uncutTerrainMeshes()].flat(), []);
});

const SKIRT: MeshData = { ...PIECES[0]!, expressId: 99, uvs: undefined, material: { roughness: SITE_CONTEXT_MATERIALS.skirt.roughness } as MeshData['material'] };
for (const [left, pieces] of [['nothing', PIECES], ['only the skirt', [...PIECES, SKIRT]]] as const) {
  test(`a hazard map switched off while a pad leaves ${left} does not come back with the ground (#14906)`, async () => {
    const { cut, moveAway } = open(ALL, [...pieces]);
    await hazard(true);
    assert.ok(meshes().some((mesh) => mesh.textureRef), 'setup: the hazard map is on');
    await cut();
    assert.deepEqual(meshes().map((mesh) => mesh.expressId), pieces.filter((mesh) => !mesh.uvs).map((mesh) => mesh.expressId));
    await hazard(false);
    moveAway();
    await cut();
    assert.equal(meshes().length, pieces.length);
    assert.ok(meshes().every((mesh) => !mesh.textureRef && !mesh.textureBitmap), 'the ground has no map');
    await drape();
    assert.ok(imageOffset(meshes().filter((mesh) => mesh.uvs)) < 0.05);
  });
}

/** A pad over the whole depth of the site: of the pieces from x = 0 it leaves 120 m, and of those behind nothing. */
const SIDE: Box = [120.25, -310, 310, 310];
test('ground that comes back beyond the near image is in the far one (#14919)', async () => {
  const { cut, moveAway } = open(SIDE);
  await cut();
  await drape();
  inPlace('the ground that was left');
  moveAway();
  await cut();
  assert.equal(meshes().length, PIECES.length);
  inPlace('the ground that came back');
  await hazard(true);
  inPlace('one more image');
});

test('ground that comes back beyond the only image has none, and can get one (#14919)', async () => {
  const near = PIECES.filter(({ positions }) => positions.every((value, i) => i % 3 === 1 || Math.abs(value) <= 150));
  assert.equal(near.length, 4);
  const { cut, moveAway } = open(SIDE, near);
  await cut();
  await drape();
  assert.equal(new Set(meshes().map((mesh) => mesh.textureRef!.textureId)).size, 1, 'setup: only a near image');
  moveAway();
  await cut();
  const [back, kept] = [true, false].map((atSide) => meshes().filter((mesh) => (Math.max(...mesh.positions.filter((_, i) => i % 3 === 0)) > 0) === atSide));
  assert.equal(back!.length, 2);
  assert.ok(back!.every((mesh) => !mesh.textureRef && !mesh.textureBitmap), 'no image that ends short of the ground');
  assert.deepEqual(back!.map((mesh) => [...mesh.uvs!].map((value) => value.toFixed(4))),
    near.filter((mesh) => back!.some(({ expressId }) => expressId === mesh.expressId)).map((mesh) => [...mesh.uvs!].map((value) => value.toFixed(4))));
  assert.deepEqual(back!.map((mesh) => mesh.color), back!.map(() => PIECES[0]!.color));
  assert.ok(imageOffset(kept!) < 0.05);
  await drape();
  inPlace('a new image');
});

test('a replaced image is let go of although a pad was cut under it (#14919)', async () => {
  setFlagsFromString('--expose_gc');
  const collect = runInNewContext('gc') as () => void;
  const { cut, forgetCalls } = open(MIDDLE);
  await drape();
  const old = new Set(meshes().map((mesh) => pictureOf(mesh)!.request));
  const pictures = [...new Set(meshes().map((mesh) => pictureOf(mesh)!))].map((picture) => new WeakRef(picture));
  assert.equal(pictures.length, 2);
  await cut();
  await drape();
  assert.ok(meshes().every((mesh) => !old.has(pictureOf(mesh)!.request)), 'setup: all images are new');
  forgetCalls();
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    collect();
  }
  assert.deepEqual(pictures.map((picture) => picture.deref()?.request), [undefined, undefined]);
  inPlace('the new image');
});

test('elevation colours are back after an image file of the user\'s own and the hazard map (#14919)', async () => {
  open(MIDDLE);
  applySiteContextVisualStyle('topographic-elevation');
  const colours = () => meshes().map((mesh) => mesh.color.join());
  const bands = colours();
  assert.ok(new Set(bands).size > 3, 'setup: several bands');
  const [outcome] = await drapeRasterOnTerrains({
    name: 'own.tif', source: 'file',
    placement: { width: 400, height: 400, affine: { a: 2, b: 0, c: EAST - 400, d: 0, e: -2, f: NORTH + 400 }, crs: 'EPSG:2056', crsSource: 'test', placement: 'GeoTIFF' },
    texture: async () => ({ bitmap: { width: 402, height: 402, box: [], request: 0, close() {} } as never, imageWidth: 400, imageHeight: 400 }),
  });
  assert.ok(outcome!.result.ok);
  assert.equal(new Set(meshes().map((mesh) => mesh.textureRef!.textureId)).size, 1, 'one texture for all pieces');
  await hazard(true);
  inPlace('the hazard map');
  await hazard(false);
  assert.deepEqual(colours(), bands);
});

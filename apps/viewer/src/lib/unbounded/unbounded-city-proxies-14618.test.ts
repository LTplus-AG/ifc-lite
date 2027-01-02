/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { UnboundedHlodBoxRecord, UnboundedTileLayer } from '@ifc-lite/renderer/unbounded';
import { encodeTilePayload, type UnboundedPrototypePayload, type UnboundedTileMeta, type UnboundedTilePayload } from './tile-codec.js';
import { TileDemand } from './unbounded-tile-demand.js';

const WHITE = 0xffffffff;
const ORIGIN = [400, 0, 0] as const;
type Rows = readonly number[];
const at = (x: number, y = 0): Rows => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, 0];

/** Triangles over the given corners. */
function shape(hashLo: number, corners: ReadonlyArray<readonly [number, number, number]>): UnboundedPrototypePayload {
  const vertices = new Uint8Array(corners.length * 16), view = new DataView(vertices.buffer);
  corners.forEach((corner, i) => corner.forEach((value, axis) => view.setFloat32(i * 16 + axis * 4, value, true)));
  const side = (pick: (...values: number[]) => number) => [0, 1, 2].map(axis => pick(...corners.map(corner => corner[axis]!)));
  return {
    repMapId: hashLo, hashLo, hashHi: 1, vertices, indices: Uint32Array.from(corners.keys()),
    localBounds: Float32Array.of(...side(Math.min), ...side(Math.max)),
  };
}

function instances(rows: ReadonlyArray<{ id: number; rows: Rows; color?: number }>): Uint8Array {
  const bytes = new Uint8Array(rows.length * 56), view = new DataView(bytes.buffer);
  rows.forEach((row, i) => {
    row.rows.forEach((value, k) => view.setFloat32(i * 56 + k * 4, value, true));
    view.setUint32(i * 56 + 48, row.color ?? WHITE, true);
    view.setUint32(i * 56 + 52, row.id, true);
  });
  return bytes;
}

/** Each product is one triangle, two metres wide, two metres tall, one metre deep. */
function flatPage(xs: readonly number[]): UnboundedTilePayload['opaquePages'] {
  const vertices = new Uint8Array(xs.length * 60), view = new DataView(vertices.buffer);
  xs.forEach((x, slot) => [0, 2, 1].forEach((dx, i) => {
    const base = (slot * 3 + i) * 20;
    view.setFloat32(base, x + dx, true);
    view.setFloat32(base + 4, i === 2 ? 2 : 0, true);
    view.setFloat32(base + 8, i === 2 ? 1 : 0, true);
    view.setUint32(base + 16, slot, true);
  }));
  return [{ vertices, vertexCount: xs.length * 3, indices: Uint16Array.from({ length: xs.length * 3 }, (_, i) => i) }];
}

/** Each product is a 64-triangle fan centered at `(x, 4, 0)` with radius 2 m in XY and depth 1 m in Z. */
function fanPage(xs: readonly number[]): UnboundedTilePayload['opaquePages'] {
  const sectors = 64, vertsPerFan = sectors + 1, trisPerFan = sectors;
  const vertices = new Uint8Array(xs.length * vertsPerFan * 20), view = new DataView(vertices.buffer);
  const indices = new Uint16Array(xs.length * trisPerFan * 3);
  xs.forEach((cx, slot) => {
    const baseVertex = slot * vertsPerFan;
    const write = (v: number, x: number, y: number, z: number) => {
      const off = v * 20;
      view.setFloat32(off, x, true);
      view.setFloat32(off + 4, y, true);
      view.setFloat32(off + 8, z, true);
      view.setUint32(off + 16, slot, true);
    };
    write(baseVertex, cx, 4, 0);
    for (let k = 0; k < sectors; k++) {
      const angle = (k / sectors) * Math.PI * 2;
      write(baseVertex + 1 + k, cx + Math.cos(angle) * 2, 4 + Math.sin(angle) * 2, 1);
      const tri = (slot * trisPerFan + k) * 3;
      indices[tri] = baseVertex;
      indices[tri + 1] = baseVertex + 1 + k;
      indices[tri + 2] = baseVertex + 1 + ((k + 1) % sectors);
    }
  });
  return [{ vertices, vertexCount: xs.length * vertsPerFan, indices }];
}

function flatTile(tileId: number, xs: readonly number[], originYup: readonly [number, number, number] = [0, 0, 0]) {
  const minX = Math.min(...xs) + originYup[0];
  const maxX = Math.max(...xs) + 2 + originYup[0];
  return encodeTilePayload({
    tileId, originYup, boundsMin: [minX, originYup[1], originYup[2]], boundsMax: [maxX, originYup[1] + 2, originYup[2] + 1],
    productIds: Uint32Array.from(xs, (_, i) => tileId * 1000 + i + 1),
    productColors: new Uint32Array(xs.length).fill(WHITE),
    opaquePages: flatPage(xs), transparentPages: [], prototypes: [], instancedGroups: [],
    flatTriangles: xs.length, instanceCount: 0,
  });
}

type Content = Partial<Pick<UnboundedTilePayload, 'opaquePages' | 'productIds' | 'productColors' | 'prototypes' | 'instancedGroups' | 'flatTriangles' | 'instanceCount'>>;

const encoded = (tileId: number, originYup: readonly [number, number, number], content: Content) => encodeTilePayload({
  tileId, originYup, boundsMin: [originYup[0] - 1000, 0, 0], boundsMax: [originYup[0] + 1002, 60, 1],
  productIds: new Uint32Array(), productColors: new Uint32Array(), opaquePages: [], transparentPages: [],
  prototypes: [], instancedGroups: [], flatTriangles: 0, instanceCount: 0, ...content,
});

async function settleTicks(count = 20): Promise<void> {
  for (let i = 0; i < count; i++) await setImmediate();
}

/** Stand-ins for an unplaced second tile with `content` when GPU memory holds `room` tiles. */
async function standInsForUnplaced(t: TestContext, content: Content, room = 1): Promise<UnboundedHlodBoxRecord[]> {
  const controller = new AbortController();
  t.after(() => controller.abort());
  const tiles: UnboundedTileMeta[] = [1, 2].map(tileId => ({
    tileId, unplaced: true, suppressHlod: true, min: [-2000, 0, 0], max: [2000, 60, 1],
    productCount: 2, sampleProductId: tileId, rgba8: WHITE,
  }));
  const resident = new Set<number>(), warnings: Error[] = [];
  let boxes: UnboundedHlodBoxRecord[] = [];
  const layer: Pick<UnboundedTileLayer, 'hasTile' | 'evictTile' | 'uploadTile' | 'fitsBeside' | 'isFull' | 'memoryFreed' | 'setHlodBoxes'> = {
    hasTile: id => resident.has(id),
    evictTile: id => { resident.delete(id); },
    uploadTile({ tileId }) {
      if (resident.size >= room) return false;
      resident.add(tileId);
      return true;
    },
    fitsBeside: () => true, isFull: () => resident.size >= room, memoryFreed: async () => false,
    setHlodBoxes(next) { boxes = next; },
  };
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const fits: Content = {
    opaquePages: flatPage([-1000, 1000]), productIds: Uint32Array.of(1, 2), productColors: Uint32Array.of(WHITE, WHITE), flatTriangles: 2,
  };
  const demand = new TileDemand(tiles, {
    layer, signal: controller.signal, onUpload() {}, onWarning: e => warnings.push(e),
    cache: {
      async readCachedTile(id) {
        if (id === 2) await gate;
        return id === 1 ? encoded(1, [0, 0, 0], fits) : encoded(2, ORIGIN, content);
      },
      readTileProducts: async () => { throw new Error('unexpected cache miss'); },
      writeCachedTile: async () => true,
    },
    meshers: { mesh: async () => { throw new Error('unexpected mesh'); } },
  });
  demand.update([0, 1, 4000], 800, 0, [0, 0, -1]);
  await setImmediate();
  assert.equal(boxes.length, 0, 'no stand-in while the tile is still loading');
  release();
  await settleTicks();
  assert.deepEqual(warnings, []);
  assert.deepEqual([...resident], room === 1 ? [1] : [1, 2]);
  return boxes;
}

it('#14618 city-wide placed suppressHlod tiles without GPU room get stand-ins and report missing parts', async t => {
  const controller = new AbortController();
  t.after(() => controller.abort());
  const tiles: UnboundedTileMeta[] = [1, 2].map(tileId => ({
    tileId, suppressHlod: true, min: [0, 0, 0], max: [9000, 500, 21000],
    productCount: 2, sampleProductId: tileId * 2, rgba8: WHITE,
  }));
  const resident = new Set<number>(), warnings: Error[] = [], missing: boolean[] = [];
  let boxes: UnboundedHlodBoxRecord[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const demand = new TileDemand(tiles, {
    signal: controller.signal, onUpload() {}, onWarning: e => warnings.push(e),
    onPartsMissing: value => missing.push(value),
    layer: {
      hasTile: id => resident.has(id),
      evictTile: id => { resident.delete(id); },
      uploadTile({ tileId }) {
        if (resident.size >= 1) return false;
        resident.add(tileId);
        return true;
      },
      fitsBeside: () => true, isFull: () => resident.size >= 1, memoryFreed: async () => false,
      setHlodBoxes(next) { boxes = next; },
    },
    cache: {
      async readCachedTile(id) {
        if (id === 2) await gate;
        return id === 1 ? flatTile(1, [100, 5000]) : flatTile(2, [500, 8500]);
      },
      readTileProducts: async () => { throw new Error('unexpected cache miss'); },
      writeCachedTile: async () => true,
    },
    meshers: { mesh: async () => { throw new Error('unexpected mesh'); } },
  });

  demand.update([4500, 2000, 25000], 800, 0, [0, -1750, -14500]);
  await setImmediate();
  assert.equal(missing.includes(true), false, 'tiles still loading do not trigger the missing notice');
  assert.equal(boxes.length, 0, 'no stand-ins while tile 2 is still loading');

  release();
  await settleTicks();
  assert.deepEqual(warnings, []);
  assert.deepEqual([...resident], [1]);
  assert.equal(missing.at(-1), true);
  for (const x of [501, 8501]) {
    assert.ok(
      boxes.some(b => b.tileId === 2 && b.min[0] <= x && x <= b.max[0] && b.min[1] <= 1 && b.max[1] >= 1),
      `missing stand-in box at x=${x}`,
    );
  }
  assert.ok(boxes.every(b => b.tileId === 2 && (b.max[0] < 600 || b.min[0] > 8400)), 'keep the city gap clear');
});

it('#14618 origin-placed suppressHlod tiles whose drawn mesh sits kilometres away keep the warning through Home until the mesh fits', async t => {
  const controller = new AbortController();
  t.after(() => controller.abort());
  const tiles: UnboundedTileMeta[] = [1, 2].map(tileId => ({
    tileId, suppressHlod: true, min: [-1.5, -1.5, -1.5], max: [1.5, 1.5, 1.5],
    productCount: tileId, sampleProductId: tileId * 1000 + 1, rgba8: WHITE,
  }));
  const resident = new Set<number>(), warnings: Error[] = [];
  const missing: boolean[] = [], residentWhenCleared: boolean[] = [];
  let room = 1;
  let boxes: UnboundedHlodBoxRecord[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const demand = new TileDemand(tiles, {
    signal: controller.signal, onUpload() {}, onWarning: e => warnings.push(e),
    onPartsMissing(value) {
      missing.push(value);
      if (!value) residentWhenCleared.push(resident.has(2));
    },
    layer: {
      hasTile: id => resident.has(id),
      evictTile: id => { resident.delete(id); },
      uploadTile({ tileId }) {
        if (resident.size >= room) return false;
        resident.add(tileId);
        return true;
      },
      fitsBeside: () => true, isFull: () => resident.size >= room, memoryFreed: async () => false,
      setHlodBoxes(next) { boxes = next; },
    },
    cache: {
      async readCachedTile(id) {
        if (id === 2) await gate;
        return id === 1 ? flatTile(1, [1000]) : flatTile(2, [4000, 6000]);
      },
      readTileProducts: async () => { throw new Error('unexpected cache miss'); },
      writeCachedTile: async () => true,
    },
    meshers: { mesh: async () => { throw new Error('unexpected mesh'); } },
  });

  demand.update([0, 1, 20], 800, 0, [0, 0, -1]);
  await setImmediate();
  release();
  await settleTicks();
  assert.deepEqual([...resident], [1]);
  assert.ok(
    boxes.some(b => b.tileId === 2 && b.min[0] <= 4001 && b.max[0] >= 4001 && b.min[1] <= 1 && b.max[1] >= 1),
    'displaced building far from origin box gets a stand-in at its drawn coordinates',
  );
  assert.deepEqual(missing, [true]);

  // At Home the scan box scores < 1 px, but the refused mesh spans ~33 px.
  const eye = [5000, 1, 48000] as const;
  const lens = { up: [0, 1, 0] as const, fovY: Math.PI / 4, aspect: 1.5 };
  const standIns = boxes.length;
  demand.update(eye, 800, 200, [0, 0, -1], lens);
  await settleTicks();
  assert.deepEqual([[...resident], boxes.length, missing], [[1], standIns, [true]]);
  demand.update(eye, 800, 400, [0, 0, 1], lens);
  await settleTicks();
  assert.deepEqual(missing, [true, false], 'looking away clears the warning');
  demand.update(eye, 800, 600, [0, 0, -1], lens);
  await settleTicks();
  assert.deepEqual(missing, [true, false, true], 'the refused mesh is back in view');

  // A probe prioritizes the actual tile without moving the camera.
  room = 2;
  demand.setProbeTile(tiles[1]);
  await settleTicks();
  assert.deepEqual([...resident], [1, 2]);
  assert.deepEqual(missing, [true, false, true, false], 'the missing mesh now fits');
  assert.deepEqual(warnings, []);
  assert.deepEqual(residentWhenCleared, [false, true], 'only the second clear follows a successful upload');
});

/** Pause the move to Home with tile 1 still resident and tile 2 waiting on its cache read. */
async function pendingHomeUpload(t: TestContext) {
  const controller = new AbortController();
  t.after(() => controller.abort());
  const tiles: UnboundedTileMeta[] = [
    { tileId: 1, min: [-1, -1, -1], max: [1, 1, 1], suppressHlod: true, productCount: 2, sampleProductId: 1001, rgba8: WHITE },
    { tileId: 2, min: [4999, 0, 47980], max: [5001, 2, 47981], productCount: 1, sampleProductId: 2001, rgba8: WHITE },
  ];
  const resident = new Set<number>(), uploads: number[] = [], warnings: Error[] = [], missing: boolean[] = [];
  let boxes: UnboundedHlodBoxRecord[] = [];
  let room = 1;
  let release!: () => void;
  const secondRead = new Promise<void>(resolve => { release = resolve; });
  const demand = new TileDemand(tiles, {
    signal: controller.signal, onUpload() {}, onWarning: e => warnings.push(e), onPartsMissing: value => missing.push(value),
    layer: {
      hasTile: id => resident.has(id),
      evictTile: id => { resident.delete(id); },
      uploadTile({ tileId }, limits) {
        uploads.push(tileId);
        for (const id of limits?.spare ?? []) if (resident.size >= room) resident.delete(id);
        if (resident.size >= room) throw new Error('neither upload should be refused');
        resident.add(tileId);
        return true;
      },
      fitsBeside: () => true, isFull: () => resident.size >= room, memoryFreed: async () => false,
      setHlodBoxes(next) { boxes = next; },
    },
    cache: {
      async readCachedTile(id) {
        if (id === 1) return flatTile(1, [4000, 6000]);
        await secondRead;
        return flatTile(2, [0], [4999, 0, 47980]);
      },
      readTileProducts: async () => { throw new Error('unexpected cache miss'); },
      writeCachedTile: async () => true,
    },
    meshers: { mesh: async () => { throw new Error('unexpected mesh'); } },
  });

  demand.update([0, 1, 20], 800, 0, [0, 0, -1]);
  await settleTicks();
  assert.deepEqual([[...resident], missing, boxes], [[1], [false], []]);
  const eye = [5000, 1, 48000] as const;
  const lens = { up: [0, 1, 0] as const, fovY: Math.PI / 4, aspect: 1.5 };
  demand.update(eye, 800, 200, [0, 0, -1], lens);
  await setImmediate();
  assert.deepEqual(missing, [false], 'loading the new target is not an eviction');
  return {
    demand, tiles, eye, lens, uploads, resident, missing, warnings, release,
    get boxes() { return boxes; },
    makeRoom() { room = 2; },
  };
}

it('#14618 a tile lost while the Home read is pending is not an eviction by the next upload', async t => {
  const view = await pendingHomeUpload(t);
  view.makeRoom();
  assert.ok(view.resident.delete(1));
  // No camera update between the asynchronous loss and the upload.
  view.release();
  await settleTicks();
  assert.deepEqual([view.uploads, [...view.resident], view.warnings], [[1, 2], [2], []]);
  assert.deepEqual([view.missing, view.boxes], [[false], []], 'a loss with room needs neither a warning nor stand-ins');
  view.demand.update([5001, 1, 48000], 800, 400, [0, 0, -1], view.lens);
  await settleTicks();
  assert.deepEqual([view.missing, view.boxes], [[false], []], 'the loss stays cleared on the next view');
});

it('#14618 eviction at Home keeps a never-refused mesh visible after its scan falls below one pixel', async t => {
  const view = await pendingHomeUpload(t);
  const { demand, tiles, eye, lens, uploads, resident, missing, warnings } = view;
  view.release();
  await settleTicks();
  assert.deepEqual([uploads, [...resident], warnings], [[1, 2], [2], []]);
  // The 2 m scan radius now projects to 0.03 px, the 1001 m measured radius to 17 px.
  assert.deepEqual(missing, [false, true], 'the measured mesh is still in the picture');
  const proxies = view.boxes.filter(box => box.tileId === 1);
  assert.deepEqual(proxies.map(box => box.sampleProductId).sort(), [1001, 1002]);
  assert.ok(proxies.some(box => box.min[0] <= 4001 && box.max[0] >= 4001));

  demand.update(eye, 800, 400, [0, 0, 1], lens);
  await settleTicks();
  assert.deepEqual(missing, [false, true, false]);
  demand.update(eye, 800, 600, [0, 0, -1], lens);
  await settleTicks();
  assert.deepEqual(missing, [false, true, false, true]);
  assert.deepEqual(uploads, [1, 2], 'the measured extent does not promote a new demand target');
  view.makeRoom();
  demand.setProbeTile(tiles[0]);
  await settleTicks();
  assert.deepEqual([[...resident], missing, warnings], [[2, 1], [false, true, false, true, false], []]);
  assert.deepEqual(view.boxes.filter(box => box.tileId === 1), proxies, 'returning does not duplicate stand-ins');

  demand.setProbeTile();
  resident.delete(1);
  demand.update([5001, 1, 48000], 800, 800, [0, 0, -1], lens);
  await settleTicks();
  assert.deepEqual([...resident], [2]);
  assert.deepEqual(missing, [false, true, false, true, false], 'a later loss with space available is not a room eviction');
});

it('#14618 refused flat buildings retain face extents across cells without filling streets', async t => {
  const vertices = new Uint8Array(64 * 20), data = new DataView(vertices.buffer);
  const indices: number[] = [];
  const faces = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  const productIds = Uint32Array.from({ length: 8 }, (_, i) => 100 + i);
  for (let i = 0; i < productIds.length; i++) {
    for (let j = 0; j < 8; j++) {
      const offset = (8 * i + j) * 20;
      data.setFloat32(offset, 32 * i + 1 + 12 * (j & 1), true);
      data.setFloat32(offset + 4, 1 + 24 * ((j >> 1) & 1), true);
      data.setFloat32(offset + 8, 1 + 12 * (j >> 2), true);
      data.setUint32(offset + 16, i, true);
    }
    for (const face of faces) {
      for (const k of [0, 1, 2, 0, 2, 3]) indices.push(8 * i + face[k]!);
    }
  }
  const boxes = await standInsForUnplaced(t, {
    productIds, productColors: new Uint32Array(8).fill(WHITE), flatTriangles: indices.length / 3,
    opaquePages: [{ vertices, indices: Uint16Array.from(indices), vertexCount: 64 }],
  });
  assert.ok(boxes.length <= 64);
  for (const [i, id] of productIds.entries()) {
    const x = ORIGIN[0] + 32 * i + 1;
    const building = boxes.filter(b => b.sampleProductId === id);
    assert.ok(building.every(b => b.min[0] >= x - 0.02 && b.max[0] <= x + 12.02));
    assert.ok(building.some(b => b.min[0] <= x && b.max[0] >= x + 12 && b.min[1] <= 1 && b.max[1] >= 25),
      `missing full facade for product ${id}`);
  }
});

it('#14618 stand-ins for many flat products come from all over the tile, not only the first 64', async t => {
  const count = 400;
  const xs = Array.from({ length: count }, (_, i) => -1000 + i * 5);
  const boxes = await standInsForUnplaced(t, {
    opaquePages: flatPage(xs),
    productIds: Uint32Array.from(xs, (_, i) => 1000 + i),
    productColors: new Uint32Array(count).fill(WHITE),
    flatTriangles: count,
  });
  assert.equal(boxes.length, 64);
  for (let from = -600; from < 1400; from += 200) {
    assert.ok(
      boxes.some(b => b.min[0] >= from - 1 && b.min[0] < from + 200),
      `no flat stand-in from x=${from}`,
    );
  }
});

it('#14618 many short instances do not starve stand-ins for long mapped shapes', async t => {
  const wedge = shape(7, [[0, 0, 0], [4, 0, 0], [0, 2, 1]]);
  const tower = shape(8, [[0, 0, 0], [4, 0, 0], [0, 2, 1], [0, 58, 0], [4, 58, 0], [0, 60, 1]]);
  const shortRows = Array.from({ length: 200 }, (_, i) => ({ id: 100 + i, rows: at(i * 5 - 500) }));
  const boxes = await standInsForUnplaced(t, {
    prototypes: [wedge, tower],
    instanceCount: shortRows.length + 1,
    instancedGroups: [
      { repMapId: 7, protoKey: 7, hashLo: 7, hashHi: 1, instances: instances(shortRows) },
      { repMapId: 8, protoKey: 8, hashLo: 8, hashHi: 1, instances: instances([{ id: 900, rows: at(0) }]) },
    ],
  });
  assert.equal(boxes.length, 64);
  const towerBoxes = boxes.filter(b => b.sampleProductId === 900);
  assert.ok(towerBoxes.some(b => b.min[1] < 1 && b.max[1] > 1.9), 'tower base gets a stand-in');
  assert.ok(towerBoxes.some(b => b.min[1] < 58.1 && b.max[1] > 59.9), 'tower top gets a stand-in');
  assert.equal(boxes.length - towerBoxes.length, 62, 'short instances still use the remaining stand-in slots');
});

it('#14618 evicted wide tile receives stand-ins on camera shift without duplicating boxes on return', async t => {
  const controller = new AbortController();
  t.after(() => controller.abort());
  const tiles: UnboundedTileMeta[] = [
    { tileId: 1, suppressHlod: true, min: [-3000, 0, 0], max: [-2000, 2, 1], productCount: 1, sampleProductId: 1, rgba8: WHITE },
    { tileId: 2, suppressHlod: true, min: [2000, 0, 0], max: [3000, 2, 1], productCount: 1, sampleProductId: 2, rgba8: WHITE },
  ];
  const resident = new Set<number>(), warnings: Error[] = [];
  let boxes: UnboundedHlodBoxRecord[] = [];
  let firstReadOfTwo = true;
  let releaseFirstTwo!: () => void;
  const gate = new Promise<void>(resolve => { releaseFirstTwo = resolve; });
  const demand = new TileDemand(tiles, {
    signal: controller.signal, onUpload() {}, onWarning: e => warnings.push(e),
    layer: {
      hasTile: id => resident.has(id),
      evictTile: id => { resident.delete(id); },
      uploadTile({ tileId }, limits) {
        for (const id of limits?.spare ?? []) if (resident.size >= 1) resident.delete(id);
        if (resident.size >= 1) return false;
        resident.add(tileId);
        return true;
      },
      fitsBeside: () => true, isFull: () => resident.size >= 1, memoryFreed: async () => false,
      setHlodBoxes(next) { boxes = next; },
    },
    cache: {
      async readCachedTile(id) {
        if (id === 2 && firstReadOfTwo) { firstReadOfTwo = false; await gate; }
        return id === 1 ? flatTile(1, [-2500]) : flatTile(2, [2500]);
      },
      readTileProducts: async () => { throw new Error('unexpected cache miss'); },
      writeCachedTile: async () => true,
    },
    meshers: { mesh: async () => { throw new Error('unexpected mesh'); } },
  });

  demand.update([-2500, 1, 2000], 800, 0, [0, 0, -1]);
  await setImmediate();
  releaseFirstTwo();
  await settleTicks();
  assert.deepEqual([...resident], [1]);
  assert.deepEqual(boxes.map(b => b.tileId), [2]);

  // Shift camera to tile 2: tile 2 evicts tile 1, so tile 1 now gets its stand-in.
  demand.update([2500, 1, 2000], 800, 200, [0, 0, -1]);
  await settleTicks();
  assert.deepEqual([...resident], [2]);
  assert.equal(boxes.filter(b => b.tileId === 1).length, 1);
  assert.equal(boxes.filter(b => b.tileId === 2).length, 1);
  assert.ok(boxes.some(b => b.tileId === 1 && b.min[0] <= -2499 && b.max[0] >= -2499));

  // Return to tile 1: boxes are reused by residency without duplicating leaves.
  demand.update([-2500, 1, 2000], 800, 400, [0, 0, -1]);
  await settleTicks();
  assert.deepEqual(warnings, []);
  assert.deepEqual([...resident], [1]);
  assert.equal(boxes.filter(b => b.tileId === 1).length, 1);
  assert.equal(boxes.filter(b => b.tileId === 2).length, 1);
});

it('#14618 full-fit city tiles and padded spatial siblings emit no extra stand-in boxes', async t => {
  const controller = new AbortController();
  t.after(() => controller.abort());
  const cityTiles: UnboundedTileMeta[] = [1, 2].map(tileId => ({
    tileId, suppressHlod: true, min: [0, 0, 0], max: [9000, 500, 21000],
    productCount: 2, sampleProductId: tileId * 2, rgba8: WHITE,
  }));
  const resident = new Set<number>(), missing: boolean[] = [];
  let boxes: UnboundedHlodBoxRecord[] = [];
  const cityDemand = new TileDemand(cityTiles, {
    signal: controller.signal, onUpload() {}, onWarning: e => { throw e; },
    onPartsMissing: value => missing.push(value),
    layer: {
      hasTile: id => resident.has(id),
      evictTile: id => { resident.delete(id); },
      uploadTile({ tileId }) { resident.add(tileId); return true; },
      fitsBeside: () => true, isFull: () => false, memoryFreed: async () => false,
      setHlodBoxes(next) { boxes = next; },
    },
    cache: {
      readCachedTile: async id => id === 1 ? flatTile(1, [100, 5000]) : flatTile(2, [500, 8500]),
      readTileProducts: async () => { throw new Error('unexpected cache miss'); },
      writeCachedTile: async () => true,
    },
    meshers: { mesh: async () => { throw new Error('unexpected mesh'); } },
  });
  cityDemand.update([4500, 2000, 25000], 800, 0, [0, -1750, -14500]);
  await settleTicks();
  assert.deepEqual([...resident].sort((a, b) => a - b), [1, 2]);
  assert.deepEqual(missing, [false]);
  assert.deepEqual(boxes, []);

  const siblingTiles: UnboundedTileMeta[] = [1, 2].map(tileId => ({
    tileId, suppressHlod: true, min: [-1.5, 0, 0], max: [512.5, 2, 1],
    productCount: 2, sampleProductId: tileId * 2, rgba8: WHITE,
  }));
  const sibResident = new Set<number>();
  let sibBoxes: UnboundedHlodBoxRecord[] = [];
  const sibDemand = new TileDemand(siblingTiles, {
    signal: controller.signal, onUpload() {}, onWarning: e => { throw e; },
    layer: {
      hasTile: id => sibResident.has(id),
      evictTile: id => { sibResident.delete(id); },
      uploadTile({ tileId }) {
        if (sibResident.size >= 1) return false;
        sibResident.add(tileId);
        return true;
      },
      fitsBeside: () => true, isFull: () => sibResident.size >= 1, memoryFreed: async () => false,
      setHlodBoxes(next) { sibBoxes = next; },
    },
    cache: {
      readCachedTile: async id => flatTile(id, [0, 510]),
      readTileProducts: async () => { throw new Error('unexpected cache miss'); },
      writeCachedTile: async () => true,
    },
    meshers: { mesh: async () => { throw new Error('unexpected mesh'); } },
  });
  sibDemand.update([256, 1, 2000], 800, 0, [0, 0, -1]);
  await settleTicks();
  assert.equal(sibResident.size, 1);
  assert.deepEqual(sibBoxes, []);
});

it('#14618 stand-ins for separated 64-triangle fans preserve metre-wide extents without stride-3 aliasing', async t => {
  const count = 64;
  // Centers at x = -756 + i * 24 (+ ORIGIN[0] = 400): each fan spans [8k + 2, 8k + 6] inside one 8 m cell.
  const xs = Array.from({ length: count }, (_, i) => -756 + i * 24);
  const boxes = await standInsForUnplaced(t, {
    opaquePages: fanPage(xs),
    productIds: Uint32Array.from(xs, (_, i) => 2000 + i),
    productColors: new Uint32Array(count).fill(WHITE),
    flatTriangles: count * 64,
  });
  assert.equal(boxes.length, count);
  for (const box of boxes) {
    assert.ok(box.max[0] - box.min[0] >= 3.5, `fan stand-in collapsed in X: ${JSON.stringify(box)}`);
    assert.ok(box.max[1] - box.min[1] >= 3.5, `fan stand-in collapsed in Y: ${JSON.stringify(box)}`);
    assert.ok(box.max[2] - box.min[2] >= 0.9, `fan stand-in collapsed in Z: ${JSON.stringify(box)}`);
  }
});

it('#14618 full 128-entry proxy sample cache protects pending and target tiles during eviction', async t => {
  const controller = new AbortController();
  t.after(() => controller.abort());
  // 96 resident wide tiles in view 1 plus 64 wide targets in view 2 = 160 sampled tiles (> 128 cache cap).
  const firstBatch = 96, secondBatch = 64, total = firstBatch + secondBatch;
  const tiles: UnboundedTileMeta[] = Array.from({ length: total }, (_, idx) => {
    const tileId = idx + 1, inFirst = tileId <= firstBatch;
    return {
      tileId,
      suppressHlod: true,
      min: [inFirst ? -100500 : 99500, 0, 0],
      max: [inFirst ? -99500 : 100500, 2, 1],
      productCount: 1,
      sampleProductId: tileId,
      rgba8: WHITE,
    };
  });
  const resident = new Set<number>(), warnings: Error[] = [];
  let boxes: UnboundedHlodBoxRecord[] = [];
  const demand = new TileDemand(tiles, {
    signal: controller.signal,
    onUpload() {},
    onWarning: e => warnings.push(e),
    layer: {
      hasTile: id => resident.has(id),
      evictTile: id => { resident.delete(id); },
      uploadTile({ tileId }) {
        if (resident.size >= firstBatch) return false;
        resident.add(tileId);
        return true;
      },
      fitsBeside: () => true,
      isFull: () => resident.size >= firstBatch,
      // Yield a macrotask like GPU work-done polling so concurrent fetches sample while an upload waits.
      memoryFreed: async () => { await setImmediate(); return false; },
      setHlodBoxes(next) { boxes = next; },
    },
    cache: {
      readCachedTile: async id => flatTile(id, [id <= firstBatch ? -100000 : 100000]),
      readTileProducts: async () => { throw new Error('unexpected cache miss'); },
      writeCachedTile: async () => true,
    },
    meshers: { mesh: async () => { throw new Error('unexpected mesh'); } },
  });

  // View 1 loads all 96 tiles into GPU memory and caches their 96 proxy summaries.
  demand.update([-100000, 1, 2000], 800, 0, [0, 0, -1]);
  await settleTicks(40);
  assert.deepEqual(warnings, []);
  assert.equal(resident.size, firstBatch);
  assert.equal(boxes.length, 0);

  // View 2 targets 64 new wide tiles while GPU memory stays full at 96 resident tiles.
  // Past entry 128, eviction must drop stale view-1 entries rather than pending or target view-2 tiles.
  demand.update([100000, 1, 2000], 800, 200, [0, 0, -1]);
  await settleTicks(160);
  assert.deepEqual(warnings, []);
  assert.equal(resident.size, firstBatch);
  const standInTileIds = new Set(boxes.map(b => b.tileId));
  for (let tileId = firstBatch + 1; tileId <= total; tileId++) {
    assert.ok(standInTileIds.has(tileId), `missing stand-in for target tile ${tileId}`);
  }
  assert.equal(boxes.length, secondBatch);
});

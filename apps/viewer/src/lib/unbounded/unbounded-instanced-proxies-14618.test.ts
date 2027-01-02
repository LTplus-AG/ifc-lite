/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { UnboundedHlodBoxRecord, UnboundedTileLayer } from '@ifc-lite/renderer/unbounded';
import { encodeTilePayload, type UnboundedPrototypePayload, type UnboundedTileMeta, type UnboundedTilePayload } from './tile-codec.js';
import { TileDemand } from './unbounded-tile-demand.js';

/** The tile that does not fit is this far from the model origin, so its rows and vertices are relative to it. */
const ORIGIN = [400, 0, 0] as const;
const WHITE = 0xffffffff, RED = 0xff0000ff;
/** Three rows of a 3 x 4 matrix. */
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

/** Each product is one triangle, two metres wide. */
function flatPage(xs: readonly number[]): UnboundedTilePayload['opaquePages'] {
  const vertices = new Uint8Array(xs.length * 60), view = new DataView(vertices.buffer);
  xs.forEach((x, slot) => [0, 2, 1].forEach((dx, i) => {
    const base = (slot * 3 + i) * 20;
    view.setFloat32(base, x + dx, true);
    view.setFloat32(base + 4, i === 2 ? 2 : 0, true);
    view.setUint32(base + 16, slot, true);
  }));
  return [{ vertices, vertexCount: xs.length * 3, indices: Uint16Array.from({ length: xs.length * 3 }, (_, i) => i) }];
}

type Content = Partial<Pick<UnboundedTilePayload, 'opaquePages' | 'productIds' | 'productColors' | 'prototypes' | 'instancedGroups' | 'flatTriangles' | 'instanceCount'>>;

const encoded = (tileId: number, originYup: readonly [number, number, number], content: Content) => encodeTilePayload({
  tileId, originYup, boundsMin: [originYup[0] - 1000, 0, 0], boundsMax: [originYup[0] + 1002, 2, 1],
  productIds: new Uint32Array(), productColors: new Uint32Array(), opaquePages: [], transparentPages: [],
  prototypes: [], instancedGroups: [], flatTriangles: 0, instanceCount: 0, ...content,
});

/** The stand-ins for a second tile with this content when the GPU has room for `room` tiles. */
async function standIns(t: TestContext, content: Content, room = 1): Promise<UnboundedHlodBoxRecord[]> {
  const controller = new AbortController();
  t.after(() => controller.abort());
  const tiles: UnboundedTileMeta[] = [1, 2].map(tileId => ({
    tileId, unplaced: true, suppressHlod: true, min: [-2000, 0, 0], max: [2000, 2, 1],
    productCount: 2, sampleProductId: tileId, rgba8: WHITE,
  }));
  const resident = new Set<number>(), warnings: Error[] = [], uploads: number[] = [];
  let boxes: UnboundedHlodBoxRecord[] = [];
  const layer: Pick<UnboundedTileLayer, 'hasTile' | 'evictTile' | 'uploadTile' | 'fitsBeside' | 'isFull' | 'memoryFreed' | 'setHlodBoxes'> = {
    hasTile: id => resident.has(id),
    evictTile: id => { resident.delete(id); },
    uploadTile({ tileId }) {
      uploads.push(tileId);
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
  await setImmediate();
  assert.deepEqual(warnings, []);
  assert.deepEqual(uploads, [1, 2]);
  assert.deepEqual([...resident], room === 1 ? [1] : [1, 2]);
  assert.ok(boxes.every(box => box.tileId === 2), 'residency of the real tile hides its stand-ins');
  return boxes;
}

const near = (value: number, expected: number) => Math.abs(value - expected) < 0.05;
const spans = (box: UnboundedHlodBoxRecord, min: readonly number[], max: readonly number[]) =>
  min.every((value, axis) => near(box.min[axis]!, value)) && max.every((value, axis) => near(box.max[axis]!, value));

const wedge = shape(7, [[0, 0, 0], [4, 0, 0], [0, 2, 1]]);
const group = (rows: Uint8Array, hashLo = 7) => ({ repMapId: hashLo, protoKey: hashLo, hashLo, hashHi: 1, instances: rows });

const apart: Content = {
  prototypes: [wedge], instanceCount: 2,
  instancedGroups: [group(instances([
    { id: 21, rows: at(-900), color: RED },
    // A quarter turn about y and twice the size: x' = 2z + 900, y' = 2y, z' = -2x.
    { id: 22, rows: [0, 0, 2, 900, 0, 2, 0, 0, -2, 0, 0, 0] },
  ]))],
};

it('#14618 instanced products of a tile without room get stand-ins where they are', async t => {
  const boxes = await standIns(t, apart);
  assert.equal(boxes.length, 2, 'one for each instance, and none over the gap between them');
  const first = boxes.find(box => box.sampleProductId === 21), second = boxes.find(box => box.sampleProductId === 22);
  assert.ok(first && spans(first, [-500, 0, 0], [-496, 2, 1]), JSON.stringify(first));
  assert.equal(first.rgba8, RED);
  assert.ok(second && spans(second, [1300, 0, -8], [1302, 4, 0]), JSON.stringify(second));
  assert.equal(second.rgba8, WHITE);
});

it('#14618 instanced products that fit need no stand-in', async t => {
  assert.deepEqual(await standIns(t, apart, 2), []);
});

it('#14618 flat products do not take every stand-in from the instanced ones', async t => {
  const count = 100, xs = Array.from({ length: count }, (_, i) => -1000 + i * 9);
  const boxes = await standIns(t, {
    ...apart, opaquePages: flatPage(xs), flatTriangles: count,
    productIds: Uint32Array.from(xs, (_, i) => 1000 + i), productColors: new Uint32Array(count).fill(WHITE),
  });
  assert.equal(boxes.length, 64);
  for (const id of [21, 22]) assert.ok(boxes.some(box => box.sampleProductId === id), `no stand-in for instanced product ${id}`);
});

it('#14618 the stand-ins of many instances come from all over the tile', async t => {
  const count = 2000;
  const boxes = await standIns(t, {
    prototypes: [wedge], instanceCount: count,
    instancedGroups: [group(instances(Array.from({ length: count }, (_, i) => ({ id: 100 + i, rows: at(i - 1000) }))))],
  });
  assert.equal(boxes.length, 64);
  for (let from = -600; from < 1400; from += 200) {
    assert.ok(boxes.some(box => box.min[0] >= from - 1 && box.min[0] < from + 200), `no stand-in from x=${from}`);
  }
});

it('#14618 a long instanced shape keeps its own gap clear', async t => {
  const boxes = await standIns(t, {
    prototypes: [shape(8, [[-900, 0, 0], [-896, 0, 0], [-900, 2, 1], [900, 0, 0], [904, 0, 0], [900, 2, 1]])],
    instanceCount: 1, instancedGroups: [group(instances([{ id: 31, rows: at(0) }]), 8)],
  });
  assert.equal(boxes.length, 2);
  assert.ok(boxes.some(box => spans(box, [-500, 0, 0], [-496, 2, 1])), JSON.stringify(boxes));
  assert.ok(boxes.some(box => spans(box, [1300, 0, 0], [1304, 2, 1])), JSON.stringify(boxes));
});

it('#14618 an instance that cannot be drawn gets no stand-in', async t => {
  const boxes = await standIns(t, {
    prototypes: [wedge], instanceCount: 3,
    instancedGroups: [
      group(instances([{ id: 41, rows: at(0) }]), 99),
      group(instances([{ id: 0, rows: at(0) }, { id: 42, rows: at(NaN) }])),
      group(instances([{ id: 43, rows: at(0) }]).subarray(0, 55)),
    ],
  });
  assert.deepEqual(boxes, []);
});

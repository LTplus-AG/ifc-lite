/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { UnboundedHlodBoxRecord, UnboundedTileLayer } from '@ifc-lite/renderer/unbounded';
import { encodeTilePayload, type UnboundedTileMeta } from './tile-codec.js';
import { TileDemand } from './unbounded-tile-demand.js';

// Each file-order tile spans kilometres. Its two products are only two metres wide.
function cached(tileId: number, offset: number, span = 1000) {
  const vertices = new Uint8Array(6 * 20);
  const view = new DataView(vertices.buffer);
  for (const [slot, x] of [offset - span, offset + span].entries()) {
    for (const [i, dx] of [0, 2, 1].entries()) {
      const base = (slot * 3 + i) * 20;
      view.setFloat32(base, x + dx, true);
      view.setFloat32(base + 4, i === 2 ? 2 : 0, true);
      view.setFloat32(base + 8, i === 2 ? 1 : 0, true);
      view.setUint32(base + 16, slot, true);
    }
  }
  return encodeTilePayload({
    tileId, originYup: [0, 0, 0], boundsMin: [offset - span, 0, 0], boundsMax: [offset + span + 2, 2, 1],
    productIds: Uint32Array.of(tileId * 2, tileId * 2 + 1), productColors: Uint32Array.of(0xffffffff, 0xffffffff),
    opaquePages: [{ vertices, vertexCount: 6, indices: Uint16Array.of(0, 1, 2, 3, 4, 5) }],
    transparentPages: [], prototypes: [], instancedGroups: [], flatTriangles: 2, instanceCount: 0,
  });
}

for (const scenario of ['scheduled out', 'full fit', 'upload refused', 'padded spatial sibling']) {
  it(`#14618 file-order proxies: ${scenario}`, async t => {
    const padded = scenario === 'padded spatial sibling', room = scenario === 'full fit' ? 2 : 1;
    const scheduled = scenario === 'scheduled out', reads: number[] = [], uploads: number[] = [];
    const controller = new AbortController();
    t.after(() => controller.abort());
    const tiles: UnboundedTileMeta[] = [1, 2].map(tileId => ({
      tileId, unplaced: !padded, suppressHlod: true,
      min: [padded ? -1.5 : -2000, 0, 0], max: [padded ? 512.5 : 2000, 2, 1],
      productCount: 2, sampleProductId: tileId * 2, rgba8: 0xffffffff,
    }));
    const resident = new Set<number>(), warnings: Error[] = [], missing: boolean[] = [];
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
      fitsBeside: kept => room === 2 || kept === 0 || scenario === 'upload refused' || padded,
      isFull: () => resident.size >= room, memoryFreed: async () => false,
      setHlodBoxes(next) { boxes = next; },
    };
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const demand = new TileDemand(tiles, {
      layer, signal: controller.signal, onUpload() {}, onWarning: e => warnings.push(e),
      onPartsMissing: value => missing.push(value),
      cache: {
        async readCachedTile(id) {
          // Hold the first upload while the second placement learns its size.
          if (scheduled ? id === 1 && reads.includes(1) : id === 2) await gate;
          reads.push(id);
          return padded ? cached(id, 255, 255) : cached(id, id === 1 ? 0 : 400);
        },
        readTileProducts: async () => { throw new Error('unexpected cache miss'); },
        writeCachedTile: async () => true,
      },
      meshers: { mesh: async () => { throw new Error('unexpected mesh'); } },
    });
    demand.update([0, 1, 4000], 800, 0, [0, 0, -1]);
    await setImmediate();
    if (scheduled) assert.deepEqual(reads, [1, 2]);
    assert.equal(missing.includes(true), false);
    assert.equal(boxes.length, 0);
    release();
    await setImmediate();
    assert.deepEqual(warnings, []);
    assert.deepEqual([...resident], room === 1 ? [1] : [1, 2]);
    assert.equal(missing.at(-1), room === 1);
    assert.deepEqual(uploads, scheduled ? [1] : [1, 2]);
    if (scheduled) assert.deepEqual(reads, [1, 2, 1], 'tile 2 needs only its placement read');
    if (room === 2 || padded) {
      assert.deepEqual(boxes, []);
      return;
    }

    for (const x of [-599, 1401]) {
      assert.ok(boxes.some(b => b.tileId === 2 && b.min[0] <= x && x <= b.max[0]
        && b.min[1] <= 1 && b.max[1] >= 1 && b.min[2] <= 0.5 && b.max[2] >= 0.5),
        `missing stand-in at x=${x}`);
    }
    assert.ok(boxes.every(b => b.tileId === 2 && b.max[0] - b.min[0] < 100
      && (b.max[0] < -500 || b.min[0] > 1300)), 'keep the gap clear');
  });
}

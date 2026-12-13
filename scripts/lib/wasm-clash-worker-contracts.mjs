/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';

const INST_BIT = 0x8000_0000;

function unitBox() {
  return {
    pos: new Float32Array([
      0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
      0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
    ]),
    idx: new Uint32Array([
      0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7,
      0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6,
      0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
    ]),
  };
}

export function runClashWorkerContracts({ ClashChunkWorker, test }) {
  test('#13222 ClashChunkWorker: broadInit/broadNextPage paging, dedup, clear, and malformed buffers', () => {
    const worker = new ClashChunkWorker(4 * 1024 * 1024);
    try {
      const aabbs = new Float64Array([
        0, 0, 0, 1, 1, 1,
        0.5, 0, 0, 1.5, 1, 1,
        0.2, 0, 0, 1.2, 1, 1,
      ]);
      // Self-rule over [0, 1, 2] paged 1 pair at a time -> 3 pairs total across pages.
      worker.broadInit(aabbs, new Uint32Array([0, 3, 0, 0, 0xffff_ffff, 0, 1, 2]), 0.002);
      const pairs = [];
      for (let guard = 0; guard < 10; guard++) {
        const page = worker.broadNextPage(1);
        const accepted = page[1];
        for (let i = 0; i < accepted; i++) pairs.push([page[4 + i * 2], page[5 + i * 2]]);
        if (page[3] === 1) break;
      }
      assert.equal(pairs.length, 3);
      // Exhausted cursor returns done sentinel.
      assert.deepEqual([...worker.broadNextPage(4)], [0, 0, 0, 1]);

      // Overlapping cross-group [0, 1] x [1, 0] emits unordered (0, 1) once.
      worker.broadInit(aabbs, new Uint32Array([0, 2, 2, 1, 0xffff_ffff, 0, 1, 1, 0]), 0.002);
      const cross = worker.broadNextPage(8);
      assert.equal(cross[1], 1);
      assert.equal(cross[3], 1);

      // Clear sentinel [0, 0, 0, 0, 0] resets cursor cleanly.
      worker.broadInit(new Float64Array(0), new Uint32Array([0, 0, 0, 0, 0]), 0);
      assert.deepEqual([...worker.broadNextPage(4)], [0, 0, 0, 1]);

      // Malformed headers/bodies and short object_ids throw loudly.
      assert.throws(() => worker.broadInit(aabbs, new Uint32Array([0, 1]), 0));
      assert.throws(() => worker.broadInit(aabbs, new Uint32Array([2, 1, 1, 1, 0xffff_ffff, 7, 7, 0, 1]), 0));
      assert.throws(() => worker.broadInit(new Float64Array(5), new Uint32Array([0, 1, 0, 0, 0xffff_ffff, 0]), 0));
    } finally {
      worker.free();
    }
  });

  test('#13222 ClashChunkWorker: wasm32 proto-id 0x80000000 overflow does not alias proto 0', () => {
    const worker = new ClashChunkWorker(4 * 1024 * 1024);
    try {
      const { pos, idx } = unitBox();
      worker.registerPrototypes(pos, idx, new Uint32Array([1, 0, pos.length, 0, idx.length]));
      const ident = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
      // On wasm32, unchecked `0x8000_0000 * 2` wraps to 0 and aliases prototype 0.
      const meta = worker.runChunk(
        new Float32Array(0),
        new Uint32Array(0),
        new Uint32Array([0, 0, 1, 1, 0, 0, 0x8000_0000, INST_BIT]),
        ident,
        new Float64Array([0, 0, 0]),
        0.002,
        0,
      );
      assert.deepEqual(Array.from(meta.subarray(0, 3)), [0, 1, 0]);
      assert.equal(worker.takeChunkFloats().length, 0);
      assert.throws(() => worker.registerPrototypes(pos, idx, new Uint32Array([1, 0, pos.length + 3, 0, idx.length])));
    } finally {
      worker.free();
    }
  });

  test('#13222 ClashChunkWorker: runChunk/takeChunkFloats single-consumption lifecycle and malformed buffers', () => {
    const worker = new ClashChunkWorker(4 * 1024 * 1024);
    try {
      const { pos, idx } = unitBox();
      worker.registerPrototypes(pos, idx, new Uint32Array([1, 0, pos.length, 0, idx.length]));
      const ident = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
      // Flat element 0 vs instanced element 1 shifted +0.5 X -> 1 hard clash, origIdx = 42.
      const packed = new Uint32Array([
        2, 2, 1, 2, 1, 1,
        0, pos.length,
        0, idx.length,
        0,
        0, INST_BIT,
        0, 1, 42,
      ]);
      const meta = worker.runChunk(pos, idx, packed, ident, new Float64Array([0.5, 0, 0]), 0.002, 0);
      assert.equal(meta[0], 1);
      assert.equal(meta[1], 0);
      assert.equal(meta[2], 1);
      assert.equal(meta[3], 42);
      const floats = worker.takeChunkFloats();
      assert.equal(floats.length, 11);
      // Signed distance: hard penetration is negative (-0.5 for 0.5-unit overlap).
      assert.ok(floats[0] < -0.49 && floats[0] > -0.51, `expected signed distance ~ -0.5, got ${floats[0]}`);
      assert.ok(Number.isFinite(floats[1]), `expected finite depthFloor for hard clash, got ${floats[1]}`);
      // Single-consumption: second read before next runChunk is empty.
      assert.equal(worker.takeChunkFloats().length, 0);

      // Truncated packed header and short instance buffers throw loudly.
      assert.throws(() => worker.runChunk(new Float32Array(0), new Uint32Array(0), new Uint32Array(0), new Float32Array(0), new Float64Array(0), 0.002, 0));
      assert.throws(() => worker.runChunk(new Float32Array(0), new Uint32Array(0), new Uint32Array([0, 0, 1, 0, 0, 0, 0]), new Float32Array(8), new Float64Array(3), 0.002, 0));
    } finally {
      worker.free();
    }
  });
}

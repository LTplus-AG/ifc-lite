/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { MeshData } from '@ifc-lite/geometry';
import { COMPACT_PAGE_DEPS } from './compact-page-deps.js';
import { CompactGeometryStore } from './compact-store.js';
import { RenderPipeline } from './pipeline.js';
import { timingDevice } from './test/frame-timing-device.js';

// One triangle per mesh. Each index range pads to six u16s. Stay inside the
// initial page capacities so this CPU fixture never needs a GPU copy encoder.
function page(ids: number[]) {
  if (typeof GPUBufferUsage === 'undefined') {
    Object.assign(globalThis, { GPUBufferUsage: { COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32 } });
  }
  const { device } = timingDevice();
  const offsets: number[] = [];
  Object.assign(device.queue, { writeBuffer(_buffer: GPUBuffer, offset: number) { offsets.push(offset); } });
  const meshes = ids.map((expressId, modelIndex): MeshData => ({
    expressId, modelIndex, color: [1, 1, 1, 1],
    positions: new Float32Array(), normals: new Float32Array(), indices: new Uint32Array(),
    compact: { row: 0, payload: {
      records: new Uint8Array(36), indices: new Uint16Array([0, 1, 2]),
      table: new Uint32Array([0, 0, 3, 0, 3, 10, 3]), windows: new Float64Array(3),
      bounds: new Float64Array([0, 0, 0, 1, 1, 0]), cells: new Int32Array(3),
    } },
  }));
  // No draw uniforms needed. The injected allocator never calls the pipeline.
  const store = new CompactGeometryStore({ ...COMPACT_PAGE_DEPS, createBatchUniform: () => ({}) });
  store.append(meshes, device, RenderPipeline.prototype, () => 'page', () => 1);
  offsets.length = 0;
  return { store, meshes, device, batch: store.batches[0], offsets };
}

it('retires interleaved meshes with one pass over a compact page’s picking IDs (#15259)', () => {
  const ids = Array.from({ length: 80 }, (_, i) => 101 + i);
  const { store, meshes, device, batch, offsets } = page(ids);
  let reads = 0;
  const observed = new Proxy(batch.expressIds, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  batch.expressIds = observed;
  const models = batch.modelIndices;
  const leaving = meshes.filter((_, i) => i % 2 === 1).reverse();
  store.retire(leaving, device);
  const membershipReads = reads;
  assert.equal(batch.expressIds, observed);
  assert.equal(batch.modelIndices, models);
  assert.deepEqual(batch.expressIds, ids.filter((_, i) => i % 2 === 0));
  assert.deepEqual(batch.modelIndices, Array.from({ length: 40 }, (_, i) => 2 * i));
  assert.deepEqual(offsets, leaving.map(mesh => mesh.modelIndex! * 12));
  assert.equal(batch.entryRevision, 120);
  assert.equal(store.stats.meshes, 40);
  assert.ok(membershipReads <= ids.length, `read ${membershipReads} entries for ${ids.length} IDs`);
});

it('consumes the first matching entries once, even when clearing a range must retry (#15259)', () => {
  const { store, meshes, device, batch } = page([7, 2, 7, 4, 7, 6, 8, 9, 10, 11, 12, 13]);
  const leaving = [4, 4, 2, 3, 5, 6, 7, 8, 9].map(i => meshes[i]);
  const write = device.queue.writeBuffer;
  Object.assign(device.queue, { writeBuffer() { throw new Error('interrupted'); } });
  assert.throws(() => store.retire(leaving, device), /interrupted/);
  assert.deepEqual(batch.expressIds, [2, 7, 12, 13]);
  assert.deepEqual(batch.modelIndices, [1, 4, 10, 11]);
  assert.equal(batch.entryRevision, 20);
  Object.assign(device.queue, { writeBuffer: write });
  store.finishRetirement();
  store.retire(leaving, device);
  assert.equal(batch.entryRevision, 20);
  assert.deepEqual(batch.modelIndices, [1, 4, 10, 11]);
  assert.equal(store.stats.meshes, 4);
  store.retire(meshes, device);
  assert.equal(store.size, 0);
  assert.equal(batch.expressIds.length, 0);
});

it('keeps live iterators incremental and skips IDs that indexOf cannot match (#15259)', () => {
  const { store, meshes, device, batch } = page([1, 2, 3, 4, 5, 6, 7, 8, 9, NaN, 11]);
  function* firstTwo() {
    yield meshes[0];
    assert.equal(batch.expressIds[0], 2);
    yield meshes[1];
  }
  store.retire(firstTwo(), device);
  delete batch.modelIndices;
  store.retire(meshes.slice(2, 10), device);
  assert.deepEqual(batch.expressIds, [NaN, 11]);
  assert.ok(!('modelIndices' in batch));
  assert.equal(batch.entryRevision, 20);
  assert.equal(store.stats.meshes, 1);
});

it('preserves holes, explicit undefined and populated model slots during bulk retirement (#15259)', () => {
  const { store, meshes, device, batch } = page(Array.from({ length: 12 }, (_, i) => i + 1));
  const models = batch.modelIndices;
  assert.ok(models);
  delete models[2];
  delete models[8];
  models[9] = undefined;
  delete models[11];
  store.retire(meshes.slice(0, 8), device);
  assert.equal(batch.modelIndices, models);
  assert.deepEqual(batch.expressIds, [9, 10, 11, 12]);
  assert.equal(models.length, 4);
  assert.ok(!(0 in models));
  assert.ok(1 in models);
  assert.equal(models[1], undefined);
  assert.equal(models[2], 10);
  assert.ok(!(3 in models));
  assert.deepEqual(Object.keys(models), ['1', '2']);
});

it('does not extend a short model array when retiring unscoped entries (#15259)', () => {
  const { store, meshes, device, batch } = page(Array.from({ length: 12 }, (_, i) => i + 1));
  const models = batch.modelIndices;
  assert.ok(models);
  models.length = 2;
  store.retire(meshes.slice(4), device);
  assert.deepEqual(batch.expressIds, [1, 2, 3, 4]);
  assert.deepEqual(batch.modelIndices, [0, 1]);
});

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { MeshUniformArena, type MeshUniformSlot } from './mesh-uniform-arena.js';
import { timingDevice } from './test/frame-timing-device.js';

// The CPU device double fills in missing WebGPU globals on Node.
for (const key of ['GPUBufferUsage', 'GPUMapMode']) {
  if (!(key in globalThis)) after(() => { Reflect.deleteProperty(globalThis, key); });
}

function setup(capacity: number, count: number) {
  if (typeof GPUBufferUsage === 'undefined') {
    Object.defineProperty(globalThis, 'GPUBufferUsage', { configurable: true, value: { COPY_DST: 8, UNIFORM: 64 } });
  }
  const { device, buffers } = timingDevice();
  const writes: GPUBuffer[] = [];
  device.queue.writeBuffer = (buffer: GPUBuffer) => { writes.push(buffer); };
  const arena = new MeshUniformArena(device, 256, capacity);
  const slots = Array.from({ length: count }, () => arena.allocate());
  const flush = () => arena.flush(device.queue);
  const release = (...indices: number[]) => {
    for (const index of indices) slots[index].release();
  };
  return { arena, buffers, slots, writes, flush, release };
}

function sameBlock(actual: MeshUniformSlot, expected: MeshUniformSlot) {
  assert.equal(actual.buffer, expected.buffer);
  assert.equal(actual.offset, expected.offset);
}

describe('mesh uniform recycling (#15259)', () => {
  it('uploads retiring pages, keeps the last to empty and destroys the rest one flush later', () => {
    const { arena, slots, buffers, writes, flush, release } = setup(2, 6);
    const data = new Float32Array(64).fill(1);
    arena.stage(slots[4], data);
    arena.stage(slots[2], data);
    release(4, 5, 0, 2, 3, 1, 1);
    assert.equal(arena.liveSlots, 6);
    assert.equal(flush(), 2);
    assert.deepEqual(writes, [slots[2].buffer, slots[4].buffer]);
    assert.equal(arena.pageCount, 1);
    assert.equal(arena.liveSlots, 0);
    assert.ok(buffers.every(b => !b.destroyed));

    const reused = arena.allocate();
    sameBlock(reused, slots[1]);
    slots[1].release();
    assert.throws(() => arena.stage(slots[1], data), /released/);
    arena.stage(reused, data);
    assert.equal(flush(), 1);
    assert.equal(writes[2], reused.buffer);
    assert.equal(arena.liveSlots, 1);
    assert.deepEqual(buffers.map(b => b.destroyed), [false, true, true]);
    reused.release();
    flush();
    flush();
    assert.equal(arena.pageCount, 1);
    assert.equal(buffers[0].destroyed, false);
    sameBlock(arena.allocate(), reused);
  });

  it('preserves sparse free slots from multiple frames and the unused tail of a partial page', () => {
    const { arena, slots, buffers, writes, flush, release } = setup(3, 10);
    release(1, 4, 7);
    flush();
    release(3, 6, 5, 0); // Only the page containing 3, 4 and 5 is now empty.
    flush();
    assert.equal(arena.pageCount, 3);
    assert.equal(arena.liveSlots, 3);
    for (const i of [0, 6, 7, 1]) sameBlock(arena.allocate(), slots[i]);
    for (const offset of [256, 512]) {
      const unused = arena.allocate();
      assert.equal(unused.buffer, slots[9].buffer);
      assert.equal(unused.offset, offset);
    }
    const data = new Float32Array(64).fill(2);
    for (const i of [9, 8, 2]) arena.stage(slots[i], data);
    assert.equal(flush(), 3);
    assert.deepEqual(writes, [slots[2].buffer, slots[8].buffer, slots[9].buffer]);
    assert.equal(arena.liveSlots, 9);
    assert.deepEqual(buffers.map(b => b.destroyed), [false, true, false, false]);
  });

  it('bounds free-list reads when clearing a whole model in one frame', () => {
    const { arena, slots, flush } = setup(8, 512);
    for (const slot of slots) slot.release();
    // Count actual indexed reads, including native splice shifts, on this
    // arena only. Even the old scans alone read 8 * (64 + ... + 2) slots.
    let reads = 0;
    const free = new Proxy(arena['free'], {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
        return Reflect.get(target, key, receiver);
      },
    });
    Object.defineProperty(arena, 'free', { value: free });
    flush();
    assert.equal(arena.pageCount, 1);
    assert.equal(arena.liveSlots, 0);
    assert.ok(reads >= slots.length && reads <= 2 * slots.length, `read ${reads} free slots`);
    for (let i = 511; i >= 504; i--) sameBlock(arena.allocate(), slots[i]);
  });
});

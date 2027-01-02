/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { MeshData } from '@ifc-lite/geometry';
import { HlodTree, nodeKey, type HlodNode } from './draw-stream-hlod.js';

// #15259: drive the real scheduler through build and worker replies. A reply
// either retains the input triangles or collapses the entire cell to empty.
interface Job {
  job: number;
  positions: Float32Array;
  ids: Uint32Array;
}

class ProxyWorker {
  onmessage?: (event: { data: { job: number; pieces: object[] } }) => void;
  readonly pending: Job[] = [];

  postMessage(job: Job): void {
    this.pending.push(job);
    assert.ok(this.pending.length <= 2, 'at most two jobs in flight');
  }

  reply(index: number, empty = false): void {
    const job = this.pending.splice(index, 1)[0];
    assert.ok(job, 'expected a submitted job');
    const { positions, ids } = job;
    const pieces = empty ? [] : [{ slot: 0, positions, ids, vertices: new Float32Array(ids.length * 7) }];
    assert.ok(this.onmessage);
    this.onmessage({ data: { job: job.job, pieces } });
  }

  terminate(): void { this.pending.length = 0; }
}

function piece(cell: number): MeshData {
  return {
    expressId: cell + 10,
    origin: [cell * 64, 0, 0],
    positions: new Float32Array([0, 0, 0, 4, 0, 0, 0, 4, 0]),
    normals: new Float32Array(9),
    indices: new Uint32Array([0, 1, 2]),
    color: [1, 0, 0, 1],
  };
}

function withTree(cells: readonly number[], run: (tree: HlodTree, worker: ProxyWorker) => void): void {
  let worker: ProxyWorker | undefined;
  const globals = {
    Worker: class extends ProxyWorker {
      constructor() { super(); worker = this; }
    },
    GPUBufferUsage: { COPY_DST: 8, INDEX: 16, VERTEX: 32, STORAGE: 128 },
  };
  const saved = Object.keys(globals).map(key => ({ key, descriptor: Object.getOwnPropertyDescriptor(globalThis, key) }));
  const queue: Partial<GPUQueue> = { writeBuffer() {} };
  const device: Partial<GPUDevice> = {
    queue: queue as GPUQueue,
    createBuffer({ size }) {
      const buffer: Partial<GPUBuffer> = {
        size, destroy() {}, getMappedRange: () => new ArrayBuffer(size), unmap() {},
      };
      return buffer as GPUBuffer;
    },
  };
  const tree = new HlodTree(device as GPUDevice, 32, 24, () => {});
  try {
    for (const [key, value] of Object.entries(globals)) {
      Object.defineProperty(globalThis, key, { configurable: true, value });
    }
    tree.build(visit => cells.forEach(cell => visit(piece(cell))));
    assert.ok(worker);
    run(tree, worker);
  } finally {
    tree.destroy();
    for (const { key, descriptor } of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

it('retries an earlier parent before a later eligible sibling after out-of-order replies', () => {
  withTree([0, 1, 4, 5, 8, 9], (tree, worker) => {
    const ids = () => worker.pending.map(job => Array.from(new Set(job.ids)));
    // Leave cell 0 pending while the second slot works through all other leaves.
    for (const cell of [1, 4, 5, 8, 9]) {
      assert.deepEqual(ids(), [[10], [cell + 10]]);
      worker.reply(1);
    }
    assert.deepEqual(ids(), [[10], [14, 15]]);
    worker.reply(0);
    assert.deepEqual(ids(), [[14, 15], [10, 11]]);
    worker.reply(0);
    assert.deepEqual(ids(), [[10, 11], [18, 19]]);
    worker.reply(1);
    worker.reply(0);
    assert.equal(tree.stats.pending, 0);
    assert.equal(tree.stats.ready, 9);
    assert.deepEqual(tree.roots.map(node => node.tris), [2, 2, 2]);
  });
});

it('settles sparse levels when only the last outstanding leaf contributes geometry', () => {
  const sparse = new Array<number>(12);
  for (const [i, cell] of [-8, -4, 0, 4, 8].entries()) sparse[2 * i] = cell;
  withTree(sparse, (tree, worker) => {
    for (let i = 0; i < 4; i++) worker.reply(1, true);
    // The walk reached its end. Each remaining level has one blocked ancestor.
    for (const level of [1, 2, 3, 4]) {
      assert.equal(worker.pending.length, 1);
      assert.deepEqual(Array.from(worker.pending[0]!.ids), [2, 2, 2]);
      worker.reply(0);
      assert.equal(tree.levels[level]!.get(nodeKey(level, [-8 >> (level - 1), 0, 0]))?.state, 'ready');
    }
    assert.equal(tree.stats.pending, 0);
    assert.deepEqual(tree.roots.map(node => node.state), ['ready', 'empty', 'empty']);
    assert.ok([...tree.nodes()].every(node => node.state === 'empty' || node.state === 'ready'));
  });
});

it('bounds state reads while scheduling a wide level of proxy builds', () => {
  const count = 256;
  withTree(Array.from({ length: count }, (_, i) => i), (tree, worker) => {
    const leaves = [...tree.levels[1]!.values()];
    assert.equal(leaves.length, count);
    let reads = 0;
    for (const leaf of leaves) {
      let state = leaf.state;
      Object.defineProperty(leaf, 'state', {
        get() { reads++; return state; },
        set(next: HlodNode['state']) { state = next; },
      });
    }
    assert.equal(leaves.filter(leaf => leaf.state === 'pending').length, 2);
    assert.equal(reads, count, 'one counted read per leaf in the control pass');
    reads = 0;
    for (let i = 0; i < count; i++) {
      assert.equal(worker.pending[0]?.ids[0], i + 10);
      worker.reply(0, true);
    }
    const work = reads;
    assert.equal(tree.stats.pending, 0);
    assert.equal(tree.stats.ready, count);
    assert.ok([...tree.nodes()].every(node => node.state === 'empty'));
    // Allow the final completion scan and parent readiness checks. Restarting
    // at the first leaf would already cost 3 + 4 + ... + 256 reads.
    assert.ok(work <= 6 * count, `leaf state reads: ${work}`);
  });
});

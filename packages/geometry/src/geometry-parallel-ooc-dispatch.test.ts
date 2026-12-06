/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import {
  createSparseLocalityQueue,
  runWithMaterializedSab,
  unpackShardResultMessage,
} from './geometry-parallel-ooc-dispatch.js';

function makeJobs(count: number, idBase = 1): Uint32Array {
  const out = new Uint32Array(count * 3);
  for (let i = 0; i < count; i++) {
    out[i * 3] = idBase + i;
    out[i * 3 + 1] = i * 32;
    out[i * 3 + 2] = i * 32 + 24;
  }
  return out;
}

describe('createSparseLocalityQueue', () => {
  it('interleaves small first-wave chunks immediately across workers', () => {
    const sent: Array<{ worker: number; ids: number[] }> = [];
    let drained = 0;
    const queue = createSparseLocalityQueue(
      3,
      (worker, sub) => {
        const ids: number[] = [];
        for (let i = 0; i < sub.length; i += 3) ids.push(sub[i]);
        sent.push({ worker, ids });
      },
      () => { drained++; },
    );

    queue.enqueue(makeJobs(7, 10));
    expect(sent).toEqual([
      { worker: 0, ids: [10, 13, 16] },
      { worker: 1, ids: [11, 14] },
      { worker: 2, ids: [12, 15] },
    ]);
    expect(queue.deferStreamEnd()).toBe(false);
    expect(drained).toBe(0);
  });

  it('dispatches contiguous 512-job slices on demand (<=2 in flight per worker) and holds stream-end until drained', () => {
    const sent: Array<{ worker: number; firstId: number; count: number }> = [];
    let drained = 0;
    const queue = createSparseLocalityQueue(
      2,
      (worker, sub) => {
        sent.push({ worker, firstId: sub[0], count: sub.length / 3 });
      },
      () => { drained++; },
    );

    // 2,600 jobs -> 6 contiguous slices: 512, 512, 512, 512, 512, 40.
    // With 2 workers and max 2 in flight per worker, first 4 slices go out immediately.
    queue.enqueue(makeJobs(2600, 1));
    expect(sent).toEqual([
      { worker: 0, firstId: 1, count: 512 },
      { worker: 1, firstId: 513, count: 512 },
      { worker: 0, firstId: 1025, count: 512 },
      { worker: 1, firstId: 1537, count: 512 },
    ]);

    expect(queue.deferStreamEnd()).toBe(true);
    expect(drained).toBe(0);

    // Completing one slice on worker 0 pulls slice 5.
    queue.onSliceDone(0);
    expect(sent.at(-1)).toEqual({ worker: 0, firstId: 2049, count: 512 });
    expect(drained).toBe(0);

    // Completing one slice on worker 1 pulls slice 6 (last) and fires onDrained once.
    queue.onSliceDone(1);
    expect(sent.at(-1)).toEqual({ worker: 1, firstId: 2561, count: 40 });
    expect(drained).toBe(1);

    // Subsequent completions do not double-fire onDrained.
    queue.onSliceDone(0);
    queue.onSliceDone(1);
    expect(drained).toBe(1);
  });

  it('recovers without stalling when hung-job replacement skips a slice and replays 0 slices', () => {
    const sent: Array<{ worker: number; firstId: number; count: number }> = [];
    let drained = 0;
    const queue = createSparseLocalityQueue(
      2,
      (worker, sub) => {
        sent.push({ worker, firstId: sub[0], count: sub.length / 3 });
      },
      () => { drained++; },
    );

    // 2,560 jobs = 5 slices; 4 dispatched immediately, 1 remains pending.
    queue.enqueue(makeJobs(2560, 1));
    expect(sent).toHaveLength(4);
    expect(queue.deferStreamEnd()).toBe(true);

    // Simulate hung worker 0 replaced and its single-job slice skipped (0 slices replayed).
    queue.resetWorkerInFlight(0);
    queue.pump();

    expect(sent).toHaveLength(5);
    expect(sent[4]).toEqual({ worker: 0, firstId: 2049, count: 512 });
    expect(drained).toBe(1);
  });

  it('respects noteExternalDispatch when hung-job recovery replays slices onto a replacement worker', () => {
    const sent: Array<{ worker: number; firstId: number }> = [];
    const queue = createSparseLocalityQueue(
      2,
      (worker, sub) => { sent.push({ worker, firstId: sub[0] }); },
      () => {},
    );

    queue.enqueue(makeJobs(2560, 1));
    expect(sent).toHaveLength(4);

    // Worker 0 replaced and replayed 2 slices externally -> worker 0 is already at cap (2).
    queue.resetWorkerInFlight(0);
    queue.noteExternalDispatch(0);
    queue.noteExternalDispatch(0);
    queue.pump();
    expect(sent).toHaveLength(4);

    // Once one replayed slice finishes, the 5th pending slice dispatches to worker 0.
    queue.onSliceDone(0);
    expect(sent).toHaveLength(5);
    expect(sent[4]).toEqual({ worker: 0, firstId: 2049 });
  });
});

describe('unpackShardResultMessage and runWithMaterializedSab', () => {
  it('unpacks refused window, SAB shard, and compressed File shard messages', () => {
    expect(unpackShardResultMessage({ windowRefused: true })).toEqual({ columns: null, blockPiece: null });

    const sabMsg = {
      ids: Uint32Array.of(1, 2),
      starts: Uint32Array.of(0, 20),
      lengths: Uint32Array.of(18, 22),
      classes: Uint8Array.of(1, 4),
      handoff: 42,
      typeIndices: Uint16Array.of(0, 1),
      typeStrings: ['IFCPROJECT', 'IFCSTYLEDITEM'],
    };
    const sabOut = unpackShardResultMessage(sabMsg);
    expect(sabOut.blockPiece).toBeNull();
    expect(sabOut.columns?.ids).toEqual(Uint32Array.of(1, 2));
    expect(sabOut.columns?.typeStrings).toEqual(['IFCPROJECT', 'IFCSTYLEDITEM']);

    const fileOut = unpackShardResultMessage({
      ...sabMsg,
      compressedBlocks: Uint8Array.of(9, 8, 7),
      blockSizes: Uint32Array.of(3),
      storedMask: Uint8Array.of(1),
      sha256ChunkHexes: ['abc'],
    });
    expect(fileOut.blockPiece).toEqual({
      compressedBlocks: Uint8Array.of(9, 8, 7),
      blockSizes: Uint32Array.of(3),
      storedMask: Uint8Array.of(1),
      sha256ChunkHexes: ['abc'],
    });
  });

  it('runWithMaterializedSab uses an existing SAB synchronously and materialises a File asynchronously', async () => {
    const existing = new SharedArrayBuffer(4);
    let gotSync: SharedArrayBuffer | null = null;
    runWithMaterializedSab(undefined, existing, (sab) => { gotSync = sab; }, (e) => { throw e; });
    expect(gotSync).toBe(existing);

    const payload = new Uint8Array([10, 20, 30, 40]);
    const file = new File([payload], 'model.ifc');
    const gotAsync = await new Promise<SharedArrayBuffer>((resolve, reject) => {
      runWithMaterializedSab(file, null, resolve, reject);
    });
    expect(new Uint8Array(gotAsync)).toEqual(payload);
  });
});

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CompactDecodeArena } from '@ifc-lite/geometry/compact-shell';
import {
  ChunkBufferPool,
  MAX_POOLED_BUFFER_BYTES,
  packChunkBuffers,
  type ChunkSpec,
} from './clash-chunk-pack';
import { CompactStepExclusions } from './clash-compact-exclusions';
import type { ClashCatalog } from './clash-catalog-geom';

describe('ChunkBufferPool — worker-to-main ArrayBuffer ping-pong', () => {
  it('reuses the smallest fitting pooled ArrayBuffer and caps pool entries', () => {
    const pool = new ChunkBufferPool(2);
    const zeroPool = new ChunkBufferPool(0);
    zeroPool.release(new ArrayBuffer(1024));
    assert.equal(zeroPool.size, 0);
    const small = pool.acquire(1024);
    const large = pool.acquire(512 * 1024);
    pool.release(large);
    pool.release(large); // duplicate release must not alias two slots
    pool.release(small);
    assert.equal(pool.size, 2);

    // Best-fit must hand back `small` for <= 1024 B and `large` for 300 KiB.
    const gotSmall = pool.acquire(512);
    assert.equal(gotSmall, small);
    const gotLarge = pool.acquire(300 * 1024);
    assert.equal(gotLarge, large);
    assert.equal(pool.size, 0);

    // Pool cap drops oversized (> 32 MiB) and keeps largest up to maxEntries.
    pool.release(new ArrayBuffer(MAX_POOLED_BUFFER_BYTES + 4));
    assert.equal(pool.size, 0);
    const a = new ArrayBuffer(1024);
    const b = new ArrayBuffer(4096);
    const c = new ArrayBuffer(8192);
    pool.release(a);
    pool.release(b);
    pool.release(c);
    assert.equal(pool.size, 2);
    assert.equal(pool.acquire(4096), b);
    assert.equal(pool.acquire(4096), c);

    pool.release(b);
    pool.clear();
    assert.equal(pool.size, 0);
  });

  it('reuses ping-ponged ArrayBuffers across consecutive packChunkBuffers calls', async () => {
    const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const idx = new Uint32Array([0, 1, 2]);
    const catalog: ClashCatalog = {
      count: 2,
      modelIds: ['m0'],
      modelNames: ['m0'],
      modelIdx: new Uint16Array([0, 0]),
      keys: ['k0', 'k1'],
      refs: new Int32Array([1, 2]),
      localRefs: new Int32Array([1, 2]),
      tags: ['IfcWall', 'IfcWall'],
      names: ['w0', 'w1'],
      objectIds: new Uint32Array([0, 1]),
      aabbs: new Float64Array(12),
      aabbIsExact: new Uint8Array([1, 1]),
      approxTris: new Uint32Array([1, 1]),
      kind: new Uint8Array([0, 0]),
      flatParts: [
        [{ mesh: { expressId: 1, positions: pos, normals: new Float32Array(9), indices: idx, color: [1, 1, 1, 1] }, placedOrigin: [0, 0, 0] as const }],
        [{ mesh: { expressId: 2, positions: pos, normals: new Float32Array(9), indices: idx, color: [1, 1, 1, 1] }, placedOrigin: [1, 0, 0] as const }],
      ],
      instSlotOfElem: new Int32Array([-1, -1]),
      instProtoIds: new Uint32Array(0),
      instMat3: new Float32Array(0),
      instOrigins: new Float64Array(0),
      prototypes: [],
      exclusions: new CompactStepExclusions(),
      federationIdentity: new Map(),
      ambiguousModelKeys: new Set(),
    };
    const chunk: ChunkSpec = { pairsA: [0], pairsB: [1], origIdxs: [0], estimatedBytes: 1024, oversized: false };
    const arena: CompactDecodeArena = { positions: new Float32Array(0), posLen: 0, indices: new Uint32Array(0), idxLen: 0 };
    const pools = { pos: new ChunkBufferPool(4), idx: new ChunkBufferPool(4) };

    const first = await packChunkBuffers(catalog, chunk, arena, undefined, pools);
    const firstPosBuf = first.flatPositions.buffer;
    const firstIdxBuf = first.flatIndices.buffer;
    pools.pos.release(firstPosBuf);
    pools.idx.release(firstIdxBuf);

    const second = await packChunkBuffers(catalog, chunk, arena, undefined, pools);
    assert.equal(second.flatPositions.buffer, firstPosBuf);
    assert.equal(second.flatIndices.buffer, firstIdxBuf);
    assert.equal(second.flatPositions.length, 18);
    assert.equal(second.flatIndices.length, 6);

    const ac = new AbortController();
    ac.abort();
    await assert.rejects(() => packChunkBuffers(catalog, chunk, arena, ac.signal, pools), { name: 'AbortError' });
  });
});

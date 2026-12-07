/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { encodeSceneSnapshot, type SceneSnapshot } from '@ifc-lite/renderer';
import {
  computeHeadHash,
  GPU_MAGIC,
  META_MAGIC,
  OPFS_SNAPSHOT_FORMAT_VERSION,
  PayloadPacker,
  packFramedSection,
  selectOpfsEvictionVictims,
  SRC_MAGIC,
  unpackFramedSection,
  verifyFramedBuffer,
  type OpfsManifestEntry,
} from './opfs-format.js';
import { decodeOpfsSource, encodeOpfsSource } from './opfs-source-codec.js';
import { decodeOpfsGpuSnapshot, encodeOpfsGpuSnapshot } from './opfs-gpu-codec.js';

function makeManifestEntry(key: string, totalBytes: number, lastAccessedAt: number): OpfsManifestEntry {
  return {
    key,
    optionsKey: 'v1|m0|s1|tmedium|c0',
    dirName: `e_${key}`,
    fileName: `${key}.ifc`,
    fileSize: totalBytes,
    lastModified: 1700000000000,
    headHash: '0123456789abcdef',
    sampledFingerprint: 'deadbeef',
    sceneSnapshotKey: '5|28|q|lod500|32~all-meshes',
    totalBytes,
    createdAt: lastAccessedAt,
    lastAccessedAt,
  };
}

describe('OPFS binary framing, integrity & version checks', () => {
  it('validates CRC-32 + payload checksum and rejects corruption or version mismatch', () => {
    const packer = new PayloadPacker();
    const ref = packer.place(new Uint32Array([11, 22, 33, 44]));
    const buf = packFramedSection(META_MAGIC, OPFS_SNAPSHOT_FORMAT_VERSION, { ref }, packer);

    assert.equal(verifyFramedBuffer(buf), true);
    assert.equal(verifyFramedBuffer(buf, OPFS_SNAPSHOT_FORMAT_VERSION + 1), false);

    const decoded = unpackFramedSection<{ ref: [number, number]; payloadBytes: number }>(
      buf,
      META_MAGIC,
      OPFS_SNAPSHOT_FORMAT_VERSION,
      true,
    );
    assert.ok(decoded);
    assert.deepEqual([...new Uint32Array(decoded.buffer, decoded.payloadStart + decoded.table.ref[0], 4)], [11, 22, 33, 44]);

    // Wrong magic
    assert.equal(unpackFramedSection(buf, GPU_MAGIC, OPFS_SNAPSHOT_FORMAT_VERSION, true), null);

    // Flipped version byte -> invalidates old cache on format bump
    const bumped = buf.slice(0);
    new DataView(bumped).setUint32(4, OPFS_SNAPSHOT_FORMAT_VERSION + 1, true);
    assert.equal(verifyFramedBuffer(bumped), false);
    assert.equal(unpackFramedSection(bumped, META_MAGIC, OPFS_SNAPSHOT_FORMAT_VERSION, true), null);

    // Flipped payload byte -> detected by payload checksum
    const badPayload = buf.slice(0);
    new Uint8Array(badPayload)[badPayload.byteLength - 2] ^= 0x55;
    assert.equal(verifyFramedBuffer(badPayload), false);
    assert.equal(unpackFramedSection(badPayload, META_MAGIC, OPFS_SNAPSHOT_FORMAT_VERSION, true), null);

    // Flipped JSON table byte -> detected by table CRC-32
    const badTable = buf.slice(0);
    new Uint8Array(badTable)[26] ^= 0xff;
    assert.equal(verifyFramedBuffer(badTable), false);
    assert.equal(unpackFramedSection(badTable, META_MAGIC, OPFS_SNAPSHOT_FORMAT_VERSION, true), null);

    // Truncated buffer
    assert.equal(verifyFramedBuffer(buf.slice(0, buf.byteLength - 4)), false);
  });

  it('computes deterministic head hashes sensitive to any header byte change', () => {
    const a = new TextEncoder().encode('ISO-10303-21;\nHEADER;\nFILE_NAME("a.ifc");').buffer;
    const b = new TextEncoder().encode('ISO-10303-21;\nHEADER;\nFILE_NAME("b.ifc");').buffer;
    assert.equal(computeHeadHash(a), computeHeadHash(a.slice(0)));
    assert.notEqual(computeHeadHash(a), computeHeadHash(b));
  });
});

describe('OPFS source.bin and gpu.bin codecs', () => {
  it('round-trips contiguous source.bin and rejects corrupted bytes', () => {
    const raw = new TextEncoder().encode('ISO-10303-21;DATA;#1=IFCWALL();ENDSEC;');
    const buf = encodeOpfsSource({ kind: 'contiguous', bytes: raw, contentKey: 'k-1' });
    assert.equal(verifyFramedBuffer(buf), true);
    const decoded = decodeOpfsSource(buf, true);
    assert.ok(decoded);
    assert.equal(decoded.length, raw.byteLength);
    assert.equal(decoded.contentKey, 'k-1');
    assert.deepEqual(decoded.slice(0, raw.byteLength), raw);

    const corrupt = buf.slice(0);
    new Uint8Array(corrupt)[corrupt.byteLength - 1] ^= 0x01;
    assert.equal(decodeOpfsSource(corrupt, true), null);
    assert.equal(unpackFramedSection(corrupt, SRC_MAGIC, OPFS_SNAPSHOT_FORMAT_VERSION, true), null);
  });

  it('round-trips gpu.bin with compact pages, LOD1, and instanced shards zero-copy', async () => {
    const snap: SceneSnapshot = {
      policy: '5|28|q|lod500|32',
      pieceCount: 1,
      paged: new Uint32Array([100, 3, 3]),
      nextSplitId: 2,
      sharedFrameOrigins: [[0, [10, 20, 30]]],
      activeBuckets: [],
      batches: [{
        key: 'b0',
        color: [0.8, 0.2, 0.1, 1],
        origin: [0, 0, 0],
        vertexBytes: 84,
        expressIds: new Uint32Array([100]),
        ordinals: new Uint32Array([0]),
        pieceIndexCounts: new Uint32Array([3]),
        vertexData: new Uint8Array(84).fill(9),
        indices: new Uint32Array([0, 1, 2]),
      }],
      compactPages: [{
        key: 'p0',
        colorKey: 'p0#0',
        color: [0.5, 0.5, 0.5, 1],
        origin: [0, 0, 0],
        bounds: { min: [0, 0, 0], max: [2, 2, 2] },
        quantized: { min: [0, 0, 0], step: 2 ** -10 },
        expressIds: new Uint32Array([100]),
        vertexData: new Uint8Array(36).fill(4),
        indices: new Uint16Array([0, 1, 2, 0]),
        lodParts: [{ bounds: { min: [0, 0, 0], max: [2, 2, 2] }, lod0Start: 0, lod0Count: 3, lod1: true, lod1Start: 0, lod1Count: 3 }],
        lod1Indices: new Uint16Array([0, 1, 2, 0]),
        lod1VertexData: new Uint8Array(36).fill(2),
      }],
      hostData: { fitBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } } },
    };
    const snapBytes = new Uint8Array(await encodeSceneSnapshot(snap).arrayBuffer());
    const shard = new Uint8Array([0x49, 0x46, 0x4e, 0x53, 1, 2, 3, 4]).buffer;
    const gpuBuf = encodeOpfsGpuSnapshot('5|28|q|lod500|32~all-meshes', snapBytes, [shard]);

    const decoded = decodeOpfsGpuSnapshot(gpuBuf, true);
    assert.ok(decoded);
    assert.equal(decoded.sceneSnapshotKey, '5|28|q|lod500|32~all-meshes');
    assert.equal(decoded.snapshot.batches.length, 1);
    assert.equal(decoded.snapshot.compactPages?.length, 1);
    assert.equal(decoded.snapshot.compactPages![0].vertexData.buffer, gpuBuf);
    assert.deepEqual(decoded.snapshot.compactPages![0].lod1Indices, new Uint16Array([0, 1, 2, 0]));
    assert.equal(decoded.instancedShards.length, 1);
    assert.deepEqual(new Uint8Array(decoded.instancedShards[0]), new Uint8Array(shard));

    const corrupt = gpuBuf.slice(0);
    new Uint8Array(corrupt)[corrupt.byteLength - 3] ^= 0xff;
    assert.equal(decodeOpfsGpuSnapshot(corrupt, true), null);
  });
});

describe('OPFS non-destructive LRU eviction', () => {
  it('evicts oldest entries first, skips keepKey, and deletes nothing if quota still cannot fit', () => {
    const entries = [
      makeManifestEntry('newest', 100, 3000),
      makeManifestEntry('oldest', 100, 1000),
      makeManifestEntry('middle', 100, 2000),
      makeManifestEntry('current', 500, 500),
    ];
    const victims = selectOpfsEvictionVictims(entries, 150, 'current');
    assert.ok(victims);
    assert.deepEqual(victims.map((v) => v.key), ['oldest', 'middle']);

    // Impossible request (needs more than all non-keep entries combined): non-destructive null
    assert.equal(selectOpfsEvictionVictims(entries, 400, 'current'), null);
    assert.deepEqual(selectOpfsEvictionVictims(entries, 0, 'current'), []);
  });
});

describe('OPFS worker deleteDir commit ordering', () => {
  it('commits manifest before deleting the entry directory and preserves the dir on manifest failure', async () => {
    const ops: string[] = [];
    let failManifest = true;
    const fakeRoot = {
      async getFileHandle(name: string) {
        if (name === 'manifest.tmp' && failManifest) throw new Error('QuotaExceededError');
        return {
          async createWritable() {
            return { async write() { ops.push(`write:${name}`); }, async close() {}, async abort() {} };
          },
          async move(target: string) { ops.push(`move:${name}->${target}`); },
          async getFile() { return { async arrayBuffer() { return new ArrayBuffer(0); } }; },
        };
      },
      async removeEntry(name: string) { ops.push(`remove:${name}`); },
    };
    const fakeStorage = { async getDirectory() { return { async getDirectoryHandle() { return fakeRoot; } }; } };
    const listeners: Array<(ev: MessageEvent) => void> = [];
    const replies: Array<{ id: number; ok: boolean }> = [];
    const prevSelf = Reflect.get(globalThis, 'self');
    const prevPost = Reflect.get(globalThis, 'postMessage');
    const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'self', {
      configurable: true, value: { addEventListener: (_t: string, fn: (ev: MessageEvent) => void) => { listeners.push(fn); } },
    });
    Object.defineProperty(globalThis, 'postMessage', { configurable: true, value: (msg: { id: number; ok: boolean }) => { replies.push(msg); } });
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { storage: fakeStorage } });
    try {
      await import('./opfs-io.worker.js');
      const onMessage = listeners[0];
      assert.ok(onMessage);
      const send = async (id: number, dirName: string) => {
        const before = replies.length;
        onMessage({ data: { id, kind: 'deleteDir', dirName, manifest: { version: OPFS_SNAPSHOT_FORMAT_VERSION, entries: {} } } } as MessageEvent);
        while (replies.length === before) await new Promise((r) => setTimeout(r, 1));
        const reply = replies[replies.length - 1];
        assert.ok(reply);
        return reply;
      };
      // 1. Manifest write fails -> entry directory must NOT be deleted
      assert.equal((await send(1, 'e_victim')).ok, false);
      assert.deepEqual(ops, []);
      // 2. Manifest write succeeds -> manifest move commits BEFORE directory removal
      failManifest = false;
      assert.equal((await send(2, 'e_victim')).ok, true);
      assert.ok(ops.indexOf('move:manifest.tmp->manifest.json') >= 0);
      assert.ok(ops.indexOf('remove:e_victim') > ops.indexOf('move:manifest.tmp->manifest.json'));
    } finally {
      if (prevSelf === undefined) Reflect.deleteProperty(globalThis, 'self');
      else Object.defineProperty(globalThis, 'self', { configurable: true, value: prevSelf });
      if (prevPost === undefined) Reflect.deleteProperty(globalThis, 'postMessage');
      else Object.defineProperty(globalThis, 'postMessage', { configurable: true, value: prevPost });
      if (prevNavDesc) Object.defineProperty(globalThis, 'navigator', prevNavDesc);
    }
  });
});

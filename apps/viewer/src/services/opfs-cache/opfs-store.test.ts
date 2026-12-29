/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { encodeInstancedShard } from '@ifc-lite/geometry';
import { compressSource } from '@ifc-lite/parser';
import { encodeSceneSnapshot, type SceneSnapshot } from '@ifc-lite/renderer';
import { QUOTA_HEADROOM_BYTES } from '../ifc-cache.js';
import { isOutOfMemory } from './out-of-memory.js';
import type { OpfsWorkerCall, OpfsWorkerRequest, OpfsWorkerResponse } from './opfs-io.worker.js';
import {
  computeHeadHash,
  GPU_MAGIC,
  META_MAGIC,
  OPFS_GENERATION_LOCK_PREFIX,
  OPFS_SNAPSHOT_FORMAT_VERSION,
  PayloadPacker,
  packFramedSection,
  selectOpfsEvictionVictims,
  SRC_MAGIC,
  unpackFramedSection,
  verifyFramedBuffer,
  type OpfsManifestEntry,
} from './opfs-format.js';
import { readOpfsSnapshotFiles } from './opfs-store.js';
import * as sourceCodec from './opfs-source-codec.js';
import { decodeOpfsGpuSnapshot, encodeOpfsGpuSnapshot } from './opfs-gpu-codec.js';

const { decodeOpfsSource, encodeOpfsSource } = sourceCodec;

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

  it('#12980 stores the blocks a reopen reads first verbatim and leaves the source unchanged', () => {
    const raw = new TextEncoder().encode(Array.from({ length: 400 }, (_, i) => `#${i}=IFCWALL('wall ${i}');`).join('\n'));
    const { contentKey, ...compressed } = compressSource(raw, 1024);
    const transfer = { kind: 'blocked' as const, contentKey, ...compressed };
    const stored = sourceCodec.storeReadableAtReopen(transfer, [{ byteOffset: 1000, byteLength: 100 }, { byteOffset: raw.length - 5, byteLength: 5 }, { byteOffset: raw.length, byteLength: 9 }],
      (start, end) => raw.subarray(start, end));
    assert.deepEqual([...stored.storedMask].flatMap((mode, i) => mode === 1 ? [i] : []), [0, 1, stored.storedMask.length - 1]);
    assert.ok(!transfer.storedMask.includes(1), 'the live transfer is not modified');
    const decoded = decodeOpfsSource(encodeOpfsSource(stored));
    assert.ok(decoded);
    assert.deepEqual(decoded.materialize(), raw);
    assert.equal(decoded.contentKey, contentKey);
    assert.equal(sourceCodec.storeReadableAtReopen(stored, [{ byteOffset: 0, byteLength: 1 }], () => assert.fail('already verbatim')), stored);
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
    const shard = encodeInstancedShard([], []);
    const gpuBuf = encodeOpfsGpuSnapshot('5|28|q|lod500|32~all-meshes', snapBytes, [shard]);

    const decoded = decodeOpfsGpuSnapshot(gpuBuf, true);
    assert.ok(decoded);
    assert.equal(decoded.sceneSnapshotKey, '5|28|q|lod500|32~all-meshes');
    assert.equal(decoded.snapshot.batches.length, 1);
    assert.equal(decoded.snapshot.compactPages?.length, 1);
    assert.equal(decoded.snapshot.compactPages![0].vertexData.buffer, gpuBuf);
    assert.deepEqual(decoded.snapshot.compactPages![0].lod1Indices, new Uint16Array([0, 1, 2, 0]));
    assert.equal(decoded.instancedShards.length, 1);
    assert.equal(decoded.decodedShards.length, 1);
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

// #12976 review: separate worker instances share one OPFS directory and lock manager.
describe('OPFS worker manifest transactions', () => {
  it('recovers corrupt manifests, preserves cross-tab mutations, and checks actual freed quota', async (t) => {
    const manifestFiles = new Map<string, ArrayBuffer>();
    const directories = new Map<string, Map<string, ArrayBuffer>>();
    const ops: string[] = [];
    let failManifest = false;
    let failEviction = false;
    let quota = Infinity;

    function openFile(files: Map<string, ArrayBuffer>, name: string, create = false) {
      if (!files.has(name) && !create) throw new DOMException(name, 'NotFoundError');
      return {
        async getFile() { return { async arrayBuffer() { if (outOfMemory) throw new RangeError('Array buffer allocation failed'); return files.get(name)?.slice(0) ?? new ArrayBuffer(0); } }; },
        async createWritable() {
          let bytes = new ArrayBuffer(0);
          return {
            async write(buffer: ArrayBuffer) { bytes = buffer.slice(0); },
            async close() { files.set(name, bytes); ops.push(`write:${name}`); },
            async abort() { /* fake staged write has no disk effect */ },
          };
        },
        async move(target: string) {
          const bytes = files.get(name);
          assert.ok(bytes);
          files.set(target, bytes);
          files.delete(name);
          ops.push(`move:${name}->${target}`);
        },
      };
    }

    const root = {
      async getFileHandle(name: string, options?: { create?: boolean }) {
        if (failManifest && name === 'manifest.tmp') throw new Error('QuotaExceededError');
        return openFile(manifestFiles, name, options?.create);
      },
      async getDirectoryHandle(name: string, options?: { create?: boolean }) {
        if (options?.create && !directories.has(name)) directories.set(name, new Map());
        const files = directories.get(name);
        if (!files) throw new DOMException(name, 'NotFoundError');
        return { async getFileHandle(fileName: string, opts?: { create?: boolean }) { return openFile(files, fileName, opts?.create); } };
      },
      async *values() {
        for (const name of directories.keys()) yield { kind: 'directory', name };
        for (const name of manifestFiles.keys()) yield { kind: 'file', name };
      },
      async removeEntry(name: string) {
        if (failEviction && directories.has(name)) throw new Error('disk entry is still in use');
        directories.delete(name);
        manifestFiles.delete(name);
        ops.push(`remove:${name}`);
      },
    };

    let outOfMemory = false;
    const locks = new Map<string, Promise<unknown>>();
    const held = new Set<string>();
    const readers = new Map<string, number>();
    const listeners: Array<(event: MessageEvent<OpfsWorkerRequest>) => void> = [];
    const pending = new Map<number, (reply: OpfsWorkerResponse) => void>();
    const globals = {
      self: { addEventListener: (_type: string, listener: (event: MessageEvent<OpfsWorkerRequest>) => void) => listeners.push(listener) },
      postMessage: (reply: OpfsWorkerResponse) => { if ('id' in reply) pending.get(reply.id)?.(reply); },
      navigator: {
        locks: {
          async query() { return { held: [...held, ...readers.keys()].map(name => ({ name, mode: 'shared' })) }; },
          request<T>(name: string, fn: (() => Promise<T>) | { mode: string }, shared?: () => Promise<T>): Promise<T> {
            if (typeof fn !== 'function') {
              assert.equal(fn.mode, 'shared');
              assert.ok(shared);
              readers.set(name, (readers.get(name) ?? 0) + 1);
              return Promise.resolve().then(shared).finally(() => {
                const remaining = readers.get(name)! - 1;
                if (remaining === 0) readers.delete(name);
                else readers.set(name, remaining);
              });
            }
            const next = (locks.get(name) ?? Promise.resolve()).then(fn, fn);
            locks.set(name, next);
            return next;
          },
        },
        storage: {
          async getDirectory() {
            return {
              async getDirectoryHandle() { return root; },
              async removeEntry() { directories.clear(); manifestFiles.clear(); },
            };
          },
          async estimate() {
            const usage = [...directories.values()].flatMap(files => [...files.values()])
              .reduce((bytes, buffer) => bytes + buffer.byteLength, 0);
            return { quota, usage };
          },
        },
      },
    };
    const saved = Object.entries(globals).map(([key, value]) => {
      const old = Object.getOwnPropertyDescriptor(globalThis, key);
      Object.defineProperty(globalThis, key, { configurable: true, value });
      return { key, old };
    });

    try {
      for (const tab of ['a', 'b']) {
        const moduleUrl = new URL(`./opfs-io.worker.ts?tab=${tab}`, import.meta.url);
        await import(moduleUrl.href);
      }
      assert.equal(listeners.length, 2);
      let nextId = 0;
      const send = (tab: number, req: OpfsWorkerCall) => {
        const id = ++nextId;
        return new Promise<OpfsWorkerResponse>((resolve) => {
          pending.set(id, (reply) => { pending.delete(id); resolve(reply); });
          listeners[tab]({ data: { ...req, id } } as MessageEvent<OpfsWorkerRequest>);
        });
      };
      const read = async (tab: number) => {
        const reply = await send(tab, { kind: 'init' });
        assert.equal(reply.kind, 'manifest');
        return reply.manifest.entries;
      };
      const manifestBytes = (entries: unknown) => new TextEncoder()
        .encode(JSON.stringify({ version: OPFS_SNAPSHOT_FORMAT_VERSION, entries })).buffer;
      const write = (tab: number, key: string) => send(tab, {
        kind: 'writeEntry',
        entry: makeManifestEntry(key, 8, 1),
        files: [{ name: 'gpu.bin', buffer: new ArrayBuffer(8) }],
      });

      await t.test('rejects malformed entries before selecting a primary over its backup', async () => {
        const valid = { backup: { ...makeManifestEntry('backup', 8, 1), lastModified: -1 } };
        for (const malformed of [
          { broken: null },
          [makeManifestEntry('0', 8, 1)],
          { backup: { ...valid.backup, totalBytes: '8' } },
          { backup: { ...valid.backup, dirName: '../foreign' } },
          { other: valid.backup },
          { backup: valid.backup, other: { ...valid.backup, key: 'other' } },
        ]) {
          manifestFiles.set('manifest.json', manifestBytes(malformed));
          manifestFiles.set('manifest.bak', manifestBytes(valid));
          assert.deepEqual(await read(0), valid);
        }
        await send(0, { kind: 'clearAll' });
      });

      await t.test('#14787 tells memory that ran out apart from a missing file, for which the entry would be deleted', async () => {
        const written = await write(0, 'large');
        assert.ok(written.kind === 'manifest' && written.written);
        const readFiles = () => send(0, { kind: 'readFiles', dirName: written.manifest.entries.large.dirName, files: ['gpu.bin'] });
        outOfMemory = true;
        let reply: OpfsWorkerResponse;
        try { reply = await readFiles(); } finally { outOfMemory = false; }
        assert.ok(reply.kind === 'error', reply.kind);
        assert.equal(isOutOfMemory(new Error(reply.message)), true, 'the page can tell it by the message');
        assert.equal((await readFiles()).kind, 'fileReady');
        await send(0, { kind: 'clearAll' });
      });

      await t.test('serializes independently warmed tabs and retains both committed entries', async () => {
        assert.deepEqual(await read(0), {});
        assert.deepEqual(await read(1), {});
        const results = await Promise.all([write(0, 'a'), write(1, 'b')]);
        assert.ok(results.every(reply => reply.kind === 'manifest' && reply.written));
        assert.deepEqual(Object.keys(await read(0)).sort(), ['a', 'b']);
        await Promise.all([send(0, { kind: 'deleteEntry', key: 'a' }), send(1, { kind: 'touchEntry', key: 'b' })]);
        const entries = await read(0);
        assert.deepEqual(Object.keys(entries), ['b']);
        assert.ok(entries.b.lastAccessedAt > 1);
        assert.equal(directories.has('e_a'), false);
        await send(1, { kind: 'clearAll' });
        assert.deepEqual(await read(0), {});
      });

      await t.test('#12980 a lazy read cannot discard a newer snapshot for the same key', async () => {
        await write(0, 'a');
        await send(1, {
          kind: 'writeEntry',
          entry: { ...makeManifestEntry('a', 8, 1), dirName: 'e_new_a' },
          files: [{ name: 'cpu.bin', buffer: new ArrayBuffer(8) }],
        });
        await send(0, { kind: 'deleteEntry', key: 'a', expectedDirName: 'e_a' });
        assert.equal((await read(1)).a.dirName, 'e_new_a');
        await send(1, { kind: 'deleteEntry', key: 'a', expectedDirName: 'e_new_a' });
        assert.deepEqual(await read(0), {});
      });

      await t.test('verifies quota after eviction, while holding the same lock as the write', async () => {
        quota = QUOTA_HEADROOM_BYTES + 12;
        failEviction = true;
        const [first, second] = await Promise.all([write(0, 'a'), write(1, 'b')]);
        assert.equal(first.kind, 'manifest');
        assert.equal(first.written, true);
        assert.equal(second.kind, 'manifest');
        assert.equal(second.written, false);
        assert.deepEqual([...directories.keys()], ['e_a']);
        failEviction = false;
        directories.set('foreign', new Map());
        const retry = await write(1, 'b');
        assert.equal(retry.kind, 'manifest');
        assert.equal(retry.written, true);
        assert.deepEqual(Object.keys(await read(0)), ['b']);
        assert.deepEqual([...directories.keys()], ['foreign', 'e_b']);
        quota = Infinity;
        await send(0, { kind: 'clearAll' });
      });

      await t.test('reclaims abandoned snapshots before evicting a committed entry', async () => {
        assert.equal((await write(0, 'a')).kind, 'manifest');
        directories.set('e_abandoned', new Map([['gpu.bin', new ArrayBuffer(8)]]));
        quota = QUOTA_HEADROOM_BYTES + 16;
        const reply = await write(1, 'b');
        assert.equal(reply.kind, 'manifest');
        assert.equal(reply.written, true);
        assert.deepEqual(Object.keys(await read(0)).sort(), ['a', 'b']);
        assert.equal(directories.has('e_abandoned'), false);
        quota = Infinity;
        await send(0, { kind: 'clearAll' });
      });

      await t.test('#12980 quota and same-key replacement preserve a generation held by another tab', async () => {
        await write(0, 'a');
        await write(1, 'b');
        const lease = OPFS_GENERATION_LOCK_PREFIX + 'e_a';
        held.add(lease);
        quota = QUOTA_HEADROOM_BYTES + 16;
        const next = await write(1, 'c');
        assert.equal(next.kind, 'manifest');
        assert.equal(next.written, true);
        assert.deepEqual(Object.keys(await read(0)).sort(), ['a', 'c'], 'quota evicts the idle generation');
        assert.ok(directories.has('e_a'));

        const replaced = await send(1, {
          kind: 'writeEntry', entry: { ...makeManifestEntry('a', 8, 2), dirName: 'e_new_a' },
          files: [{ name: 'gpu.bin', buffer: new ArrayBuffer(8) }],
        });
        assert.equal(replaced.kind, 'manifest');
        assert.equal(replaced.written, true);
        assert.equal((await read(0)).a.dirName, 'e_new_a');
        assert.ok(directories.has('e_a'), 'the old generation remains readable');

        held.delete(lease);
        const reclaimed = await write(1, 'd');
        assert.equal(reclaimed.kind, 'manifest');
        assert.equal(reclaimed.written, true);
        assert.equal(directories.has('e_a'), false, 'quota reclaims the old directory after release');
        assert.ok(directories.has('e_new_a'));
        quota = Infinity;
        await send(0, { kind: 'clearAll' });
      });

      await t.test('#12980 releases a cleared OPFS generation after its last reader closes', { timeout: 5_000 }, async t => {
        let resolveReclaim: ((reply: OpfsWorkerResponse) => void) | undefined;
        const nextReclaim = () => new Promise<OpfsWorkerResponse>(resolve => { resolveReclaim = resolve; });
        class ReaderWorker {
          onmessage?: (event: { data: OpfsWorkerResponse }) => void;
          postMessage(req: OpfsWorkerRequest): void {
            const id = ++nextId;
            pending.set(id, reply => {
              if (!('id' in reply)) return;
              this.onmessage?.({ data: { ...reply, id: req.id } });
              if (reply.kind === 'fileReady') return;
              pending.delete(id);
              if (req.kind === 'reclaimGeneration') resolveReclaim?.(reply);
            });
            listeners[0]({ data: { ...req, id } } as MessageEvent<OpfsWorkerRequest>);
          }
        }
        const workerBefore = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
        Object.defineProperty(globalThis, 'Worker', { configurable: true, value: ReaderWorker });
        t.after(() => {
          if (workerBefore) Object.defineProperty(globalThis, 'Worker', workerBefore);
          else Reflect.deleteProperty(globalThis, 'Worker');
        });

        await write(0, 'retained');
        const entry = (await read(0)).retained;
        const cached = readOpfsSnapshotFiles(entry);
        t.after(() => cached.release());
        await cached.gpu;
        const stillReferenced = nextReclaim();
        cached.release();
        assert.equal((await stillReferenced).kind, 'done');
        assert.ok(directories.has(entry.dirName), 'the live manifest retains the generation');

        const first = readOpfsSnapshotFiles(entry);
        const second = readOpfsSnapshotFiles(entry);
        t.after(() => { first.release(); second.release(); });
        await Promise.all([first.gpu, second.gpu]);
        await send(1, { kind: 'clearAll' });
        assert.deepEqual(await read(1), {});
        assert.ok(directories.has(entry.dirName), 'clearing the cache keeps the open model’s generation');

        const shared = nextReclaim();
        first.release();
        assert.equal((await shared).kind, 'done');
        assert.ok(directories.has(entry.dirName), 'another reader still owns the cleared generation');

        const last = nextReclaim();
        second.release();
        assert.equal((await last).kind, 'done');
        assert.equal(directories.has(entry.dirName), false);
      });

      await t.test('commits deletion to the manifest before removing its directory', async () => {
        await write(0, 'victim');
        ops.length = 0;
        failManifest = true;
        assert.equal((await send(1, { kind: 'deleteEntry', key: 'victim' })).kind, 'error');
        assert.equal(ops.length, 0);
        assert.ok(directories.has('e_victim'));
        failManifest = false;
        assert.equal((await send(1, { kind: 'deleteEntry', key: 'victim' })).kind, 'manifest');
        const committed = ops.indexOf('move:manifest.tmp->manifest.json');
        assert.ok(committed >= 0 && ops.indexOf('remove:e_victim') > committed);
      });
    } finally {
      for (const { key, old } of saved) {
        if (old) Object.defineProperty(globalThis, key, old);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  });
});

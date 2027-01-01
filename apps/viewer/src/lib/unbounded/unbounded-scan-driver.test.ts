/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MemoryOpfs } from '../../test/memory-opfs.js';
import { writeShadowedRecords } from './duplicate-records.js';
import { EntityBlockIndex, deserializeBlocksFromBuffer } from './entity-block-index.js';
import { UnusableLengthUnitError } from './length-unit-refusal.js';
import { OpfsStorageClient } from './opfs-storage-client.js';
import {
  createBrowserOpfsHost, SHORT_LIMIT_MS, signsOfLife, STEP_LIMIT_MS, UNBOUNDED_OPFS_ROOT_DIR, wrapBrowserDir,
  type FinalizeColdPayload,
} from './opfs-storage-host.js';
import { OpfsStorageController } from './opfs-storage-session.js';
import { createSerializedOpfsDispatcher, type OpfsWorkerRequest } from './opfs-worker-dispatch.js';
import { OpfsRequestError, storageFailure } from './opfs-storage-error.js';
import { DUPLICATE_BITMAP_NAME, SHADOWED_RECORDS_NAME, ShadowedRecordMask } from './shadowed-record-file.js';
import { scanStepRecordsBytes } from './step-record-decode.js';
import { UnboundedDataStore } from './unbounded-data-store.js';
import { scanWithDuplicateReplay } from './unbounded-duplicate-replay.js';
import { driveFullBackgroundScan } from './unbounded-scan-driver.js';
import { SCAN_CREDITS, type ScanCompletePayload, type ScanReply } from './unbounded-scan-protocol.js';
import { deserializeSpatialTree } from './unbounded-spatial-tree.js';
import { deserializeTilesMeta } from './tile-codec.js';
import { decodeWarmIndex } from './unbounded-warm-index.js';

type Options = Parameters<typeof driveFullBackgroundScan>[0];

// Supply events independently of OPFS acknowledgements so the two completion
// orders and the failure after scanComplete are deterministic.
async function startScan(cleanupError?: Error, lengthUnitPending?: true) {
  const controller = new AbortController();
  const index = new EntityBlockIndex();
  index.appendBatch(Uint32Array.of(1), Uint32Array.of(7), Uint32Array.of(0), Uint32Array.of(0), Uint32Array.of(4));
  const blocks = index.finalize();
  const calls: string[] = [];
  const writes: Array<{ ack: () => void; reject: (err: Error) => void }> = [];
  const commits: FinalizeColdPayload[] = [];
  let ready!: (pending: true | undefined) => void;
  const started = new Promise<true | undefined>(resolve => { ready = resolve; });
  const worker: Options['worker'] = {
    onmessage: null, onmessageerror: null, onerror: null,
    postMessage(msg) {
      calls.push(msg.kind);
      if (msg.kind === 'scanFull') ready(msg.frame.lengthUnitPending);
    },
    terminate() { calls.push('terminate'); },
  };
  const opfs: Options['opfs'] = {
    deferAbortForRollback() { return undefined; },
    async beginCold(key) { calls.push('begin ' + key); return { folder: `m_${key}` }; },
    appendScan(batch, transfer) {
      structuredClone(batch, { transfer });
      return new Promise<void>((ack, reject) => { writes.push({ ack, reject }); });
    },
    async writeCachedTile(id) { calls.push('tile ' + id); return true; },
    async finalizeCold(payload, transfer) {
      commits.push(structuredClone(payload, { transfer }));
      calls.push('commit');
    },
    async invalidate(key) {
      calls.push('invalidate ' + key);
      if (cleanupError) throw cleanupError;
    },
  };
  const empty = new Uint32Array();
  const promise = driveFullBackgroundScan({
    worker, opfs, signal: controller.signal, fingerprint: 'test', file: new File(['STEP'], 'site.ifc'),
    scout: {
      lengthUnitPending,
      schema: 'IFC4', lengthScale: 1, planeAngleToRadians: 1, unitReports: ['units: BANANA'], rtcZup: [0, 0, 0], needsShift: false,
      blocks, preamble: new TextEncoder().encode('DATA;'), firstProductIds: empty, repMapIds: empty,
      voidKeys: empty, voidVals: empty, styleKeys: empty, styleVals: empty, matKeys: empty, matVals: empty,
      typeKeys: empty, typeVals: empty,
      window0BoundsMin: [0, 0, 0], window0BoundsMax: [0, 0, 0],
    },
    takeWindow0Blob: () => new ArrayBuffer(1),
  });
  assert.equal(await started, lengthUnitPending);
  function send(data: ScanReply) {
    worker.onmessage?.(new MessageEvent('message', { data }));
  }
  function batch(bytesScanned = 4, product = false) {
    const keys = Uint32Array.of(31);
    const tile = product ? { tileKeys: Uint32Array.of(19), tileProductIds: Uint32Array.of(4) } : {};
    send({ kind: 'scanBatch', batch: { propKeys: keys, propVals: Uint32Array.of(52), ...tile }, bytesScanned, totalEntities: 7 });
    return keys.byteLength;
  }
  function complete(overrides?: Partial<ScanCompletePayload>) {
    send({ kind: 'scanComplete', result: {
      totalEntities: 7, totalProducts: 0, truncatedRecordCount: 2, oversizedIdCount: 1,
      stripeHashes: ['0000000000000000'], knownRepMapIds: Uint32Array.of(500),
      blocks, tiles: [], boundsMinYup: [0, 0, 0], boundsMaxYup: [0, 0, 0],
      spatialTree: { nodes: [], truncated: true },
      ...overrides,
    } });
  }
  return { promise, writes, calls, commits, batch, complete, controller, worker, send };
}

describe('cold scan publication (#13165)', () => {
  for (const scratchFile of [SHADOWED_RECORDS_NAME, DUPLICATE_BITMAP_NAME]) {
    it(`reports storage loss and rolls back when closing ${scratchFile} stalls (#14979)`, async t => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const h = await startScan();
      h.batch();
      h.writes[0]!.ack();
      const opfs = new MemoryOpfs();
      const owner = {};
      let stuck = false;
      let lastLimit: number | undefined;
      opfs.onChange = name => { if (name === scratchFile) opfs.dropped = 'normal'; };
      // The in-memory close signals the stall without blocking the test thread.
      // The viewer receives no further messages from that scanner.
      opfs.onStuck = caller => { if (caller === owner) stuck = true; };
      const dir = wrapBrowserDir(opfs.folder(owner), signsOfLife(limitMs => {
        if (stuck) return;
        lastLimit = limitMs;
        h.send({ kind: 'scanAlive', limitMs });
      }));

      const blocks = new EntityBlockIndex();
      blocks.appendBatch(Uint32Array.of(1, 1), Uint32Array.of(1, 1), Uint32Array.of(0, 2),
        Uint32Array.of(0, 0), Uint32Array.of(2, 2));
      // Any error raised after the simulated stall stays on the scanner side.
      await writeShadowedRecords(dir, blocks.finalize(), async () => assert.fail('singleton bodies need no read'))
        .catch(error => { if (!stuck) throw error; });
      assert.equal(stuck, true);
      assert.equal(lastLimit, SHORT_LIMIT_MS);
      let settled = false;
      const rejected = assert.rejects(h.promise, (error: unknown) => {
        settled = true;
        assert.deepEqual(storageFailure(error), {
          key: 'unboundedStreaming.error.storageLost', code: 'unbounded_storage_lost',
        });
        return true;
      });
      for (let tick = 1; tick < SHORT_LIMIT_MS / 5_000; tick++) t.mock.timers.tick(5_000);
      assert.equal(typeof h.worker.onmessage, 'function', 'worker listener still active after 5 ticks (25 s < 30 s)');
      await Promise.resolve();
      assert.equal(settled, false, 'still alive after 5 ticks (25 s < 30 s)');
      assert.ok(!h.calls.includes('terminate'), 'not terminated before the 6th tick');
      t.mock.timers.tick(5_000);
      await rejected;
      assert.equal(h.commits.length, 0);
      assert.deepEqual(h.calls.slice(-2), ['terminate', 'invalidate test']);
    });
  }

  it('drains tentative writes before replay and rejects cancellation before commit (#14979)', async () => {
    const h = await startScan();
    h.batch();
    h.send({ kind: 'scanReplay' });
    assert.equal(h.writes.length, 2, 'the reset is queued behind the first scan’s batch');
    h.writes[0]!.ack();
    await Promise.resolve();
    assert.equal(h.calls.includes('replayReady'), false);
    h.writes[1]!.ack();
    await Promise.resolve();
    assert.equal(h.calls.at(-1), 'replayReady');
    h.batch(1);
    h.controller.abort();
    await assert.rejects(h.promise, { name: 'AbortError' });
    assert.equal(h.commits.length, 0);
    assert.deepEqual(h.calls.slice(-2), ['terminate', 'invalidate test']);
    h.writes[2]!.ack();
  });

  it('returns credit only on ACK and drains final writes before transferring the v2 payload', async () => {
    const h = await startScan();
    assert.equal(h.batch(4, true), 0);
    assert.deepEqual(h.calls, ['begin test', 'scanFull']);
    h.writes[0]!.ack();
    await Promise.resolve();
    assert.equal(h.calls.at(-1), 'credit');
    h.batch();
    h.batch();
    const tile: ScanCompletePayload['tiles'][number] = {
      tileId: 19, productCount: 1, sampleProductId: 4, rgba8: 0x123456ff,
      min: [-3, 1, 0.5], max: [4, 7, 8],
    };
    h.complete({ totalProducts: 1, tiles: [tile], boundsMinYup: tile.min, boundsMaxYup: tile.max });
    h.writes[2]!.ack();
    await Promise.resolve();
    assert.equal(h.commits.length, 0);
    h.writes[1]!.ack();
    const result = await h.promise;
    assert.deepEqual(h.calls, ['begin test', 'scanFull', 'credit', 'terminate', 'tile 0', 'commit']);
    const saved = h.commits[0]!;
    assert.equal(saved.manifestBase.truncatedRecordCount, 2);
    assert.equal(saved.manifestBase.oversizedIdCount, 1);
    assert.equal(saved.manifestBase.preambleBase64, btoa('DATA;'));
    assert.deepEqual(saved.manifestBase.unitReports, ['units: BANANA']);
    assert.deepEqual(saved.manifestBase.knownRepMapIds, [500]);
    assert.deepEqual(deserializeBlocksFromBuffer(saved.blocksBuf), result.blocks);
    assert.equal(saved.manifestBase.totalProducts, 1);
    assert.equal(saved.manifestBase.tileCount, 1);
    assert.deepEqual(deserializeTilesMeta(saved.tilesMetaBuf), [tile]);
    assert.deepEqual(deserializeSpatialTree(saved.spatialTreeBuf!), result.spatialTree);
  });

  it('saves final unit scales and reports in the warm manifest after replay (#14979, #14664)', async () => {
    const h = await startScan();
    h.batch();
    h.send({ kind: 'scanReplay' });
    h.writes[0]!.ack();
    h.writes[1]!.ack();
    await Promise.resolve();
    assert.equal(h.calls.at(-1), 'replayReady');

    h.batch();
    const replayUnits = { lengthScale: 0.006, planeAngleToRadians: Math.PI / 180, unitReports: [] };
    h.complete({ shadowedRecords: new File([new Uint8Array(16)], 'shadowed.bin'), replayUnits });
    h.writes[2]!.ack();
    await h.promise;
    const { lengthScale, planeAngleToRadians, unitReports } = h.commits[0]!.manifestBase;
    assert.deepEqual({ lengthScale, planeAngleToRadians, unitReports }, replayUnits);
  });

  it('publishes only the indexed length scale when a scout gap needs replay without a mask (#15458)', async () => {
    const incomplete = await startScan(undefined, true);
    incomplete.batch();
    incomplete.writes[0]!.ack();
    incomplete.complete();
    await assert.rejects(incomplete.promise, /Incomplete IFC scan/);
    assert.equal(incomplete.commits.length, 0);

    const h = await startScan(undefined, true);
    h.batch();
    h.send({ kind: 'scanReplay' });
    h.writes[0]!.ack();
    h.writes[1]!.ack();
    await Promise.resolve();
    h.batch();
    h.complete({ replayUnits: { lengthScale: 0.002, planeAngleToRadians: 1, unitReports: [] } });
    h.writes[2]!.ack();
    await h.promise;
    assert.equal(h.commits[0]!.manifestBase.lengthScale, 0.002);
    assert.ok(!h.calls.includes('tile 0'));
  });

  it('rejects missing or partial input before any warm publication (#13165 r4906046522)', async () => {
    for (const bytes of [0, 3]) {
      const h = await startScan();
      if (bytes) {
        h.batch(bytes);
        h.writes[0]!.ack();
      }
      h.complete(bytes ? {} : { totalEntities: 0, blocks: new EntityBlockIndex().finalize() });
      await assert.rejects(h.promise, /Incomplete IFC scan/);
      assert.equal(h.commits.length, 0);
      assert.deepEqual(h.calls, ['begin test', 'scanFull', 'terminate', 'invalidate test']);
    }
  });

  it('requires terminal totals and indexes to agree with accepted batches (#13165)', async () => {
    for (const mismatch of [{ totalEntities: 6 }, { totalProducts: 1 },
      { blocks: new EntityBlockIndex().finalize() }, { stripeHashes: [] }]) {
      const h = await startScan();
      h.batch();
      h.writes[0]!.ack();
      h.complete(mismatch);
      await assert.rejects(h.promise, /Incomplete IFC scan/);
      assert.equal(h.commits.length, 0);
    }
    for (const bytes of [1, 5, NaN]) {
      const h = await startScan();
      h.batch(2);
      h.batch(bytes);
      await assert.rejects(h.promise, /Invalid IFC scan progress/);
      assert.equal(h.writes.length, 1);
      h.writes[0]!.ack();
    }
  });

  it('surfaces rollback failure together with cancellation (#13165 r4906046461)', async () => {
    const locked = new Error('manifest locked');
    const h = await startScan(locked);
    h.controller.abort();
    await assert.rejects(h.promise, (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.deepEqual(error.errors, [h.controller.signal.reason, locked]);
      return true;
    });
    assert.deepEqual(h.calls, ['begin test', 'scanFull', 'terminate', 'invalidate test']);
  });

  it('invalidates on a late rejected append even after receiving scanComplete', async () => {
    const h = await startScan();
    h.batch();
    h.complete();
    h.writes[0]!.reject(new Error('quota exhausted'));
    await assert.rejects(h.promise, /quota exhausted/);
    assert.deepEqual(h.calls, ['begin test', 'scanFull', 'terminate', 'invalidate test']);
  });

  it('passes the loss of the storage on after the rollback (#14704)', async () => {
    const h = await startScan();
    h.batch();
    const lost = new OpfsRequestError('not found', 'finalizeCold', 'NotFoundError');
    h.writes[0]!.reject(lost);
    await assert.rejects(h.promise, error => error === lost);
    // Not every such error means that all files are gone, so the unfinished index goes.
    assert.deepEqual(h.calls, ['begin test', 'scanFull', 'terminate', 'invalidate test']);
  });

  it('refuses excess batches without sending a credit after failure', async () => {
    const h = await startScan();
    for (let i = 0; i <= SCAN_CREDITS; i++) h.batch();
    await assert.rejects(h.promise, /Unexpected IFC scan batch/);
    assert.equal(h.writes.length, SCAN_CREDITS);
    for (const write of h.writes) write.ack();
    await Promise.resolve();
    assert.deepEqual(h.calls, ['begin test', 'scanFull', 'terminate', 'invalidate test']);
  });

  it('releases the worker on cancellation or deserialization errors with no warm publication', async () => {
    for (const abort of [true, false]) {
      const h = await startScan();
      h.batch();
      if (abort) h.controller.abort();
      else h.worker.onmessageerror?.(new MessageEvent('messageerror'));
      await assert.rejects(h.promise, abort ? /AbortError/ : /deserialize/);
      h.writes[0]!.ack();
      await Promise.resolve();
      assert.equal(h.worker.onmessage, null);
      assert.deepEqual(h.calls, ['begin test', 'scanFull', 'terminate', 'invalidate test']);
    }
  });
});

/** Simulate Safari (WebKit bug 256712): posting any FileSystemHandle across workers throws DataCloneError. */
function safariPostClone<T>(value: T, transfer?: Transferable[]): T {
  const seen = new WeakSet<object>();
  const inspect = (node: unknown): void => {
    if (typeof node !== 'object' || node === null || seen.has(node)) return;
    seen.add(node);
    const rec = node as Record<string, unknown>;
    if (typeof rec.getFileHandle === 'function' || typeof rec.getDirectoryHandle === 'function'
      || typeof rec.createSyncAccessHandle === 'function') {
      throw new DOMException('FileSystemHandle cannot be cloned across workers', 'DataCloneError');
    }
    if (Array.isArray(node)) { for (const item of node) inspect(item); return; }
    if (ArrayBuffer.isView(node) || node instanceof ArrayBuffer || node instanceof Blob) return;
    for (const child of Object.values(rec)) inspect(child);
  };
  inspect(value);
  return structuredClone(value, transfer ? { transfer } : undefined);
}

/** Multi-folder OPFS tree under `ifc-lite-unbounded-v1/<folder>/` with per-folder lock control. */
function createNestedOpfsEnv(blockedLock?: string) {
  const folders = new Map<string, MemoryOpfs>();
  let rootCalls = 0, lockRequests = 0;
  const openFolder = (name: string, create: boolean, owner: object): FileSystemDirectoryHandle => {
    let mem = folders.get(name);
    if (!mem) {
      if (!create) throw Object.assign(new Error(`Missing folder ${name}`), { name: 'NotFoundError' });
      mem = new MemoryOpfs();
      folders.set(name, mem);
    }
    return mem.folder(owner);
  };
  const makeRoot = (owner: object): FileSystemDirectoryHandle => ({
    async getDirectoryHandle(name: string, _options?: { create?: boolean }) {
      if (name !== UNBOUNDED_OPFS_ROOT_DIR) throw Object.assign(new Error(`Unexpected root ${name}`), { name: 'NotFoundError' });
      return {
        async getDirectoryHandle(folder: string, inner?: { create?: boolean }) {
          return openFolder(folder, Boolean(inner?.create), owner);
        },
        async *values() {
          for (const folder of folders.keys()) yield { kind: 'directory', name: folder };
        },
      } as unknown as FileSystemDirectoryHandle;
    },
  } as unknown as FileSystemDirectoryHandle);
  const locks = {
    async request(
      name: string,
      optionsOrCb: LockOptions | ((lock: Lock | null) => Promise<unknown>),
      maybeCb?: (lock: Lock | null) => Promise<unknown>,
    ) {
      lockRequests++;
      const options = typeof optionsOrCb === 'function' ? {} : optionsOrCb;
      const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb!;
      if (name === blockedLock) {
        if (options.ifAvailable) return cb(null);
        throw new DOMException('Lock request aborted', 'AbortError');
      }
      return cb({ name, mode: options.mode ?? 'exclusive' });
    },
    async query() { return { held: [], pending: [] }; },
  } as unknown as LockManager;
  const storageFor = (owner: object, onGetDir?: () => void) => ({
    async getDirectory() {
      rootCalls++;
      onGetDir?.();
      return makeRoot(owner);
    },
    async estimate() { return { quota: 1024 ** 3, usage: 0 }; },
    async persist() { return true; },
  }) as unknown as StorageManager;
  return {
    folders,
    storageFor,
    locks,
    counts: () => ({ rootCalls, lockRequests }),
    resetCounts: () => { rootCalls = 0; lockRequests = 0; },
  };
}

/** Pure-JS STEP pass building real EntityBlockIndex spans (up to `recordsPerBlock` records per block) for WASM-free replay tests. */
function jsScanFile(file: File, mask?: ShadowedRecordMask, recordsPerBlock = 2): Promise<ScanCompletePayload> {
  return (async () => {
    const raw = new Uint8Array(await file.arrayBuffer());
    const bytes = mask ? await mask.apply(raw.slice(), 0) : raw;
    const index = new EntityBlockIndex(1);
    let totalEntities = 0;
    const spans: Array<{ id: number; start: number; end: number }> = [];
    scanStepRecordsBytes(bytes, {
      onSpan(id, start, end) {
        totalEntities++;
        spans.push({ id, start, end });
        return false;
      },
    });
    for (let i = 0; i < spans.length; i += recordsPerBlock) {
      const group = spans.slice(i, i + recordsPerBlock);
      const min = Math.min(...group.map(s => s.id)), max = Math.max(...group.map(s => s.id));
      const start = group[0]!.start, end = group.at(-1)!.end;
      index.appendBatch(Uint32Array.of(min), Uint32Array.of(max), Uint32Array.of(start >>> 0),
        Uint32Array.of(Math.floor(start / 2 ** 32)), Uint32Array.of(end - start));
    }
    return {
      totalEntities, oversizedIdCount: 0, truncatedRecordCount: 0, totalProducts: 0,
      stripeHashes: ['0000000000000000'], knownRepMapIds: new Uint32Array(),
      blocks: index.finalize(), tiles: [],
      boundsMinYup: [0, 0, 0], boundsMaxYup: [1, 1, 1],
      spatialTree: { nodes: [], truncated: false },
    };
  })();
}

describe('Safari handle-free duplicate replay (#14979)', () => {
  const preambleText = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;";
  const header = `${preambleText}\n`;

  function makeSafariStorageClient(env: ReturnType<typeof createNestedOpfsEnv>) {
    const owner = {};
    const host = createBrowserOpfsHost(undefined, { storage: env.storageFor(owner), locks: env.locks });
    const controller = new OpfsStorageController(host);
    let workerPort!: NonNullable<ConstructorParameters<typeof OpfsStorageClient>[1]>;
    const dispatch = createSerializedOpfsDispatcher(controller, (reply, transfer) => {
      const cloned = safariPostClone(reply, transfer);
      queueMicrotask(() => workerPort.onmessage?.(new MessageEvent('message', { data: cloned })));
    });
    workerPort = {
      onmessage: null, onerror: null, onmessageerror: null,
      postMessage(msg: OpfsWorkerRequest, transfer: Transferable[]) {
        void dispatch(safariPostClone(msg, transfer));
      },
      terminate() { controller.close(); },
    };
    return { client: new OpfsStorageClient(undefined, workerPort), host };
  }

  function makeScout(file: File, blocks: ReturnType<EntityBlockIndex['finalize']>) {
    const empty = new Uint32Array();
    return {
      schema: 'IFC4', lengthScale: 1, planeAngleToRadians: 1, rtcZup: [0, 0, 0] as [number, number, number], needsShift: false,
      blocks, preamble: new TextEncoder().encode(preambleText), firstProductIds: empty, repMapIds: empty,
      voidKeys: empty, voidVals: empty, styleKeys: empty, styleVals: empty, matKeys: empty, matVals: empty,
      typeKeys: empty, typeVals: empty,
      window0BoundsMin: [0, 0, 0] as [number, number, number], window0BoundsMax: [1, 1, 1] as [number, number, number],
    };
  }

  async function callOpenHeldFolder(folder: string, storage?: Pick<StorageManager, 'getDirectory'>) {
    const mod = await import('./opfs-storage-host.js') as {
      openHeldFolder?: (folder: string, alive?: () => void, storage?: Pick<StorageManager, 'getDirectory'>) => Promise<ReturnType<typeof wrapBrowserDir>>;
    };
    assert.equal(typeof mod.openHeldFolder, 'function', 'opfs-storage-host must export openHeldFolder');
    return mod.openHeldFolder!(folder, undefined, storage);
  }

  async function runDriverWithSafariScanner(
    file: File,
    env: ReturnType<typeof createNestedOpfsEnv>,
    opfs: OpfsStorageClient,
    key: string,
    openScannerDir: (folder: string) => Promise<ReturnType<typeof wrapBrowserDir>>,
    scoutOverrides?: Partial<Options['scout']>,
  ) {
    const firstBlocks = (await jsScanFile(file)).blocks;
    let onReplayReady: (() => void) | undefined;
    const worker: Options['worker'] = {
      onmessage: null, onmessageerror: null, onerror: null,
      postMessage(raw) {
        const msg = safariPostClone(raw);
        if (msg.kind === 'replayReady') { onReplayReady?.(); onReplayReady = undefined; return; }
        if (msg.kind !== 'scanFull') return;
        const emit = (data: ScanReply) => queueMicrotask(() => worker.onmessage?.(new MessageEvent('message', { data: safariPostClone(data) })));
        let pass = 0;
        let heldDir: ReturnType<typeof wrapBrowserDir> | undefined;
        void scanWithDuplicateReplay(
          msg.file,
          msg.frame,
          async () => {
            heldDir = await openScannerDir(msg.folder ?? '');
            return heldDir;
          },
          async () => {
            const maskFile = pass++ > 0 ? await heldDir?.readFile?.(SHADOWED_RECORDS_NAME) : null;
            const mask = maskFile ? new ShadowedRecordMask(maskFile, msg.file.size) : undefined;
            const res = await jsScanFile(msg.file, mask);
            emit({ kind: 'scanBatch', batch: {}, bytesScanned: msg.file.size, totalEntities: res.totalEntities });
            return res;
          },
          async () => {
            await new Promise<void>(resolve => {
              onReplayReady = resolve;
              emit({ kind: 'scanReplay' });
            });
          },
        ).then(
          result => emit({ kind: 'scanComplete', result }),
          error => emit({
            kind: 'error',
            error: error instanceof Error ? error.message : String(error),
            ...(error instanceof UnusableLengthUnitError ? { lengthUnitRefused: true } : {}),
          }),
        );
      },
      terminate() {},
    };
    return driveFullBackgroundScan({
      worker, opfs, signal: new AbortController().signal, fingerprint: key, file,
      scout: { ...makeScout(file, firstBlocks), ...scoutOverrides },
    });
  }

  it('opens a normal large file when posting a FileSystemDirectoryHandle throws DataCloneError', async t => {
    const env = createNestedOpfsEnv();
    const { client } = makeSafariStorageClient(env);
    t.after(() => client.dispose());
    const file = new File([header, "#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCWALL('1',$,'Wall',$,$,$,$,$,$);\nENDSEC;END-ISO-10303-21;"], 'normal.ifc');
    let scannerOpened = 0;
    const result = await runDriverWithSafariScanner(file, env, client, 'normal-key', async folder => {
      scannerOpened++;
      return callOpenHeldFolder(folder, env.storageFor({}));
    });
    assert.equal(scannerOpened, 0, 'normal disjoint files never open OPFS in the scanner');
    assert.equal(result.totalEntities, 2);
    assert.equal(result.shadowedRecords, undefined);
    assert.equal(result.unresolvedDuplicates, undefined);
  });

  it('resolves repeated records through the held spare folder without posting handles or calling getKeyDir', async t => {
    const key = 'a'.repeat(64);
    const env = createNestedOpfsEnv(`ifc-lite:unbounded:m_${key}`);
    const { client, host } = makeSafariStorageClient(env);
    t.after(() => client.dispose());
    const file = new File([
      header,
      "#100=IFCWALL('1',$,'First wall',$,$,$,$,$,$);\n",
      "#101=IFCCARTESIANPOINT((0.,0.,0.));\n",
      "#100=IFCWALL('2',$,'Final wall',$,$,$,$,$,$);\n",
      'ENDSEC;END-ISO-10303-21;',
    ], 'dup.ifc');
    let scannerLocks = 0;
    let openedFolder = '';
    const result = await runDriverWithSafariScanner(file, env, client, key, async folder => {
      openedFolder = folder;
      const before = env.counts().lockRequests;
      const dir = await callOpenHeldFolder(folder, env.storageFor({}));
      scannerLocks += env.counts().lockRequests - before;
      return dir;
    });
    assert.match(openedFolder, /^x_[0-9a-f]{64}$/, 'scanner opens the exact spare folder held by storage');
    assert.equal(openedFolder, host.folderFor(key));
    assert.equal(scannerLocks, 0, 'scanner must open the held folder without taking Web Locks');
    assert.ok(result.shadowedRecords, 'repeated records produce a shadowed mask');
    assert.equal(result.unresolvedDuplicates, undefined);
    const store = new UnboundedDataStore(file, EntityBlockIndex.fromSerialized(result.blocks), {
      lookupGuid: async () => [], lookupEntityRels: async () => ({ psetIds: [], typeIds: [] }),
    }, 'IFC4', 1, result.shadowedRecords);
    assert.match((await store.fetchStepRecord(100))?.body ?? '', /'Final wall'/);
  });

  it('still opens files when the scanner cannot open the folder, retries on the next open, and warns only while unresolved', async t => {
    // 1. Out-of-order file with unique IDs: scanner fails to open folder, but no duplicates exist -> no warning.
    {
      const env = createNestedOpfsEnv();
      const { client } = makeSafariStorageClient(env);
      t.after(() => client.dispose());
      const key = 'unopenable-unique';
      const body = "#10=IFCWALL('1',$,'A',$,$,$,$,$,$);\n#30=IFCWALL('3',$,'C',$,$,$,$,$,$);\n#20=IFCWALL('2',$,'B',$,$,$,$,$,$);\n#40=IFCWALL('4',$,'D',$,$,$,$,$,$);\n";
      const file = new File([header, body, 'ENDSEC;END-ISO-10303-21;'], 'unique.ifc', { lastModified: 42 });
      let openAttempts = 0;
      const failingStorage = {
        async getDirectory(): Promise<FileSystemDirectoryHandle> {
          openAttempts++;
          throw Object.assign(new Error('OPFS unavailable in scanner'), { name: 'SecurityError' });
        },
      };
      const result = await runDriverWithSafariScanner(file, env, client, key, folder => callOpenHeldFolder(folder, failingStorage));
      assert.equal(openAttempts, 1);
      assert.equal(result.totalEntities, 4);
      assert.equal(result.shadowedRecords, undefined);
      assert.equal(result.unresolvedDuplicates, undefined);
    }

    // 2. Repeated records: Open 1 fails (warns) -> Open 2a still failing (misses cache, rescans, warns again)
    //    -> Open 2b storage recovered (misses cache, rescans, resolves last definition, no warning) -> Open 3 warm hit.
    const env = createNestedOpfsEnv();
    const key = 'unopenable-repeated';
    const body = "#100=IFCWALL('1',$,'First wall',$,$,$,$,$,$);\n#101=IFCCARTESIANPOINT((0.,0.,0.));\n#100=IFCWALL('2',$,'Final wall',$,$,$,$,$,$);\n";
    const file = new File([header, body, 'ENDSEC;END-ISO-10303-21;'], 'repeated.ifc', { lastModified: 42 });
    const failingStorage = {
      async getDirectory(): Promise<FileSystemDirectoryHandle> {
        throw Object.assign(new Error('OPFS unavailable in scanner'), { name: 'SecurityError' });
      },
    };

    // First open: scanner cannot open folder -> opens with warning, manifest marks unresolvedDuplicates.
    const firstTab = makeSafariStorageClient(env);
    t.after(() => firstTab.client.dispose());
    assert.equal((await firstTab.client.checkWarm(key, file.size, file.lastModified)).hit, false);
    const first = await runDriverWithSafariScanner(file, env, firstTab.client, key, folder => callOpenHeldFolder(folder, failingStorage));
    assert.equal(first.totalEntities, 3);
    assert.equal(first.shadowedRecords, undefined);
    assert.equal(first.unresolvedDuplicates, true);
    firstTab.client.dispose();

    // Second open (still failing): checkWarm MUST miss so the unresolved index is not kept for good; rescans & warns again.
    const stillFailingTab = makeSafariStorageClient(env);
    t.after(() => stillFailingTab.client.dispose());
    assert.equal((await stillFailingTab.client.checkWarm(key, file.size, file.lastModified)).hit, false,
      'unresolved duplicate index must not be served as a warm hit on a new open');
    const secondFail = await runDriverWithSafariScanner(file, env, stillFailingTab.client, key, folder => callOpenHeldFolder(folder, failingStorage));
    assert.equal(secondFail.shadowedRecords, undefined);
    assert.equal(secondFail.unresolvedDuplicates, true);
    stillFailingTab.client.dispose();

    // Second open (storage working again): checkWarm misses, rescans, resolves final definition, no warning.
    const recoveredTab = makeSafariStorageClient(env);
    t.after(() => recoveredTab.client.dispose());
    assert.equal((await recoveredTab.client.checkWarm(key, file.size, file.lastModified)).hit, false);
    const recovered = await runDriverWithSafariScanner(file, env, recoveredTab.client, key, folder => callOpenHeldFolder(folder, env.storageFor({})));
    assert.ok(recovered.shadowedRecords, 'recovered open writes shadowed.bin and replays');
    assert.equal(recovered.unresolvedDuplicates, undefined, 'no warning once duplicates are resolved');
    const store = new UnboundedDataStore(file, EntityBlockIndex.fromSerialized(recovered.blocks), {
      lookupGuid: async () => [], lookupEntityRels: async () => ({ psetIds: [], typeIds: [] }),
    }, 'IFC4', 1, recovered.shadowedRecords);
    assert.match((await store.fetchStepRecord(100))?.body ?? '', /'Final wall'/);
    recoveredTab.client.dispose();

    // Third open: now a warm hit with shadowedRecords and no warning.
    const warmTab = makeSafariStorageClient(env);
    t.after(() => warmTab.client.dispose());
    const warmReply = await warmTab.client.checkWarm(key, file.size, file.lastModified);
    assert.equal(warmReply.hit, true);
    const warm = decodeWarmIndex(warmReply, key);
    assert.ok(warm?.result.shadowedRecords);
    assert.equal(warm.result.unresolvedDuplicates, undefined);
  });

  it('reopens a spare folder in a replacement storage worker even with unresolvedDuplicates (#14979)', async t => {
    t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
    const key = 'b'.repeat(64);
    const env = createNestedOpfsEnv(`ifc-lite:unbounded:m_${key}`);
    const file = new File([
      header,
      "#100=IFCWALL('1',$,'First wall',$,$,$,$,$,$);\n",
      "#101=IFCCARTESIANPOINT((0.,0.,0.));\n",
      "#100=IFCWALL('2',$,'Final wall',$,$,$,$,$,$);\n",
      'ENDSEC;END-ISO-10303-21;',
    ], 'spare.ifc', { lastModified: 7 });
    const failingStorage = {
      async getDirectory(): Promise<FileSystemDirectoryHandle> {
        throw Object.assign(new Error('OPFS unavailable in scanner'), { name: 'SecurityError' });
      },
    };
    const seenFolders: Array<string | undefined> = [];
    let workerCount = 0;
    let silenceFirst = false;
    const spawn = () => {
      const idx = ++workerCount;
      const owner = {};
      const host = createBrowserOpfsHost(undefined, { storage: env.storageFor(owner), locks: env.locks });
      const controller = new OpfsStorageController(host);
      let port!: NonNullable<ConstructorParameters<typeof OpfsStorageClient>[1]>;
      const dispatch = createSerializedOpfsDispatcher(controller, (reply, transfer) => {
        if (idx === 1 && silenceFirst) return;
        const cloned = safariPostClone(reply, transfer);
        queueMicrotask(() => port.onmessage?.(new MessageEvent('message', { data: cloned })));
      });
      port = {
        onmessage: null, onerror: null, onmessageerror: null,
        postMessage(msg: OpfsWorkerRequest, transfer: Transferable[]) {
          if (msg.kind === 'checkWarm') seenFolders.push(msg.folder);
          if (idx === 1 && silenceFirst) return;
          void dispatch(safariPostClone(msg, transfer));
        },
        terminate() { controller.close(); },
      };
      return port;
    };
    const client = new OpfsStorageClient(undefined, spawn(), spawn);
    t.after(() => client.dispose());
    assert.equal((await client.checkWarm(key, file.size, file.lastModified)).hit, false);
    const scan = await runDriverWithSafariScanner(file, env, client, key, folder => callOpenHeldFolder(folder, failingStorage));
    assert.equal(scan.unresolvedDuplicates, true);
    const payload = new Uint8Array([1, 2, 3, 4]).buffer;
    assert.equal(await client.writeCachedTile(1, payload, true), true);

    // Silence worker 1 for exactly IN_USE_LIMIT_MS (2 x 5 s); setTimeout is real so worker 2 answers.
    silenceFirst = true;
    const read = client.readCachedTile(1);
    t.mock.timers.tick(5_000);
    t.mock.timers.tick(5_000);
    const reopenedTile = await read;
    assert.equal(workerCount, 2, 'replacement worker started');
    assert.match(seenFolders[1] ?? '', /^x_[0-9a-f]{64}$/, 'replacement worker reopened the spare folder');
    assert.deepEqual(new Uint8Array(reopenedTile!), new Uint8Array([1, 2, 3, 4]));
  });

  it('opens with scout units and unresolvedDuplicates warning when replay unit lookup hits read budget (#14979)', async t => {
    const key = 'c'.repeat(64);
    const bigLiteral = 'A'.repeat(4 * 1024 * 1024 + 1024);
    // An unrelated >4 MiB block that merely spans #20/#21/#22 is now skipped cleanly by the improved unit search.
    const skippedOversized = new File([
      header,
      "#20=IFCPROJECT('0000000000000000000020',$,'MM',$,$,$,$,$,#21);\n",
      '#21=IFCUNITASSIGNMENT((#22));\n',
      '#22=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n',
      '#30=IFCCARTESIANPOINT((0.,0.,0.));\n',
      `#10=IFCTEXTLITERAL('${bigLiteral}',$,$);\n`,
      '#30=IFCCARTESIANPOINT((1.,1.,1.));\n',
      'ENDSEC;END-ISO-10303-21;',
    ], 'budget-skip.ifc', { lastModified: 10 });
    const skipEnv = createNestedOpfsEnv();
    const skipOpen = makeSafariStorageClient(skipEnv);
    t.after(() => skipOpen.client.dispose());
    const skipRes = await runDriverWithSafariScanner(
      skippedOversized, skipEnv, skipOpen.client, 'e'.repeat(64),
      folder => callOpenHeldFolder(folder, skipEnv.storageFor({})),
      { lengthScale: 0.001 },
    );
    assert.equal(skipRes.unresolvedDuplicates, undefined);
    assert.ok(skipRes.shadowedRecords);
    assert.equal(skipRes.replayUnits?.lengthScale, 0.001);
    skipOpen.client.dispose();

    // When the unit assignment record itself sits inside a >4 MiB block (genuinely unreadable), fall back cleanly.
    const file = new File([
      header,
      "#20=IFCPROJECT('0000000000000000000020',$,'MM',$,$,$,$,$,#21);\n",
      '#30=IFCCARTESIANPOINT((0.,0.,0.));\n',
      '#22=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n',
      '#30=IFCCARTESIANPOINT((1.,1.,1.));\n',
      `#10=IFCTEXTLITERAL('${bigLiteral}',$,$);\n`,
      '#21=IFCUNITASSIGNMENT((#22));\n',
      'ENDSEC;END-ISO-10303-21;',
    ], 'budget-fallback.ifc', { lastModified: 11 });

    const env = createNestedOpfsEnv();
    const open = makeSafariStorageClient(env);
    t.after(() => open.client.dispose());
    const result = await runDriverWithSafariScanner(
      file, env, open.client, key,
      folder => callOpenHeldFolder(folder, env.storageFor({})),
      { lengthScale: 0.001 },
    );
    assert.equal(result.unresolvedDuplicates, true);
    assert.equal(result.shadowedRecords, undefined);
    assert.equal(result.replayUnits, undefined);
    const heldDir = await callOpenHeldFolder(`m_${key}`, env.storageFor({}));
    assert.equal(await heldDir.readFile?.(SHADOWED_RECORDS_NAME), null, 'unused shadowed.bin is cleaned up');
    open.client.dispose();

    // Fresh open misses so a later version with the improved search rescans cleanly.
    const nextOpen = makeSafariStorageClient(env);
    t.after(() => nextOpen.client.dispose());
    assert.equal((await nextOpen.client.checkWarm(key, file.size, file.lastModified)).hit, false);

    // An unusable length unit from the scout is still refused even when replay unit lookup hits budget.
    const refusedEnv = createNestedOpfsEnv();
    const refused = makeSafariStorageClient(refusedEnv);
    t.after(() => refused.client.dispose());
    await assert.rejects(
      runDriverWithSafariScanner(
        file, refusedEnv, refused.client, 'd'.repeat(64),
        folder => callOpenHeldFolder(folder, refusedEnv.storageFor({})),
        { lengthScale: 1, lengthUnitRefused: true },
      ),
      { name: 'UnusableLengthUnitError' },
    );
  });

  it('falls back to initial scan with warning when writing duplicate mask fails on storage, but still rejects source read errors (#14979)', async t => {
    const env = createNestedOpfsEnv();
    const file = new File([
      header,
      "#1=IFCPROJECT('1',$,'P',$,$,$,$,$,#2);\n",
      '#2=IFCUNITASSIGNMENT((#3));\n',
      '#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n',
      "#20=IFCWALL('20',$,'Old',$,$,$,$,$,$);\n",
      "#20=IFCWALL('20',$,'New',$,$,$,$,$,$);\n",
      'ENDSEC;END-ISO-10303-21;',
    ], 'write-fail.ifc');
    const key = 'e'.repeat(64);
    const open = makeSafariStorageClient(env);
    t.after(() => open.client.dispose());
    const result = await runDriverWithSafariScanner(file, env, open.client, key, async folder => {
      const realDir = await callOpenHeldFolder(folder, env.storageFor({}));
      return {
        ...realDir,
        async openSync(name: string) {
          if (name === SHADOWED_RECORDS_NAME) {
            const handle = await realDir.openSync(name);
            return {
              ...handle,
              write() { throw new DOMException('Quota exceeded', 'QuotaExceededError'); },
            };
          }
          return realDir.openSync(name);
        },
      };
    });
    assert.equal(result.unresolvedDuplicates, true, 'storage write failure surfaces unresolvedDuplicates warning');
    assert.equal(result.shadowedRecords, undefined);
    const heldDir = await callOpenHeldFolder(`m_${key}`, env.storageFor({}));
    assert.equal(await heldDir.readFile?.(SHADOWED_RECORDS_NAME), null, 'partial shadowed.bin is removed on write failure');
    open.client.dispose();

    // Next fresh open misses cache so a recovered storage session resolves duplicates cleanly.
    const nextOpen = makeSafariStorageClient(env);
    t.after(() => nextOpen.client.dispose());
    assert.equal((await nextOpen.client.checkWarm(key, file.size, file.lastModified)).hit, false);
    const recovered = await runDriverWithSafariScanner(
      file, env, nextOpen.client, key,
      folder => callOpenHeldFolder(folder, env.storageFor({})),
    );
    assert.equal(recovered.unresolvedDuplicates, undefined);
    assert.ok(recovered.shadowedRecords, 'recovered open writes shadowed.bin and replays');

    // A transient source-file read error during writeShadowedRecords (even when bitmap cleanup also throws in finally)
    // must rethrow the original source read error without falling back to a reread in keepInitialScan.
    const badFile = new File([await file.arrayBuffer()], 'vanished.ifc');
    const origSlice = badFile.slice.bind(badFile);
    let readAttempts = 0;
    t.mock.method(badFile, 'slice', (...args: Parameters<File['slice']>) => {
      if (++readAttempts === 1) {
        const failed = origSlice(0, 0);
        t.mock.method(failed, 'arrayBuffer', () => Promise.reject(new DOMException('File vanished', 'NotReadableError')));
        return failed;
      }
      return origSlice(...args);
    });
    const baseReadErrDir = await callOpenHeldFolder(`m_${key}`, env.storageFor({}));
    const failingCleanupDir = {
      ...baseReadErrDir,
      async removeEntry(name: string) {
        if (name === DUPLICATE_BITMAP_NAME) throw new DOMException('Bitmap cleanup failed', 'NotReadableError');
        return baseReadErrDir.removeEntry(name);
      },
    };
    await assert.rejects(
      scanWithDuplicateReplay(
        badFile,
        { rtcZup: [0, 0, 0], needsShift: false, lengthScale: 0.001 },
        async () => failingCleanupDir,
        async () => jsScanFile(file),
        async () => {},
      ),
      /File vanished/,
    );
    assert.equal(readAttempts, 1, 'original read error rethrown with no fallback reread');
  });

  it('survives a single overdue >600 s page stall when a heartbeat follows, and still fails on sustained silence (#14979)', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const h = await startScan();
    h.send({ kind: 'scanAlive', limitMs: STEP_LIMIT_MS });
    // One overdue >600 s jump (laptop sleep / main-thread freeze) counts as a single tick, not 600 s of worker silence.
    t.mock.timers.tick(STEP_LIMIT_MS + 60_000);
    h.send({ kind: 'scanAlive', limitMs: STEP_LIMIT_MS });
    h.batch();
    h.writes[0]!.ack();
    h.complete();
    const res = await h.promise;
    assert.equal(res.totalEntities, 7);

    // Sustained silence across real ticks stays alive after 119 ticks (595 s) and fails on tick 120 (600 s).
    const stalled = await startScan();
    stalled.send({ kind: 'scanAlive', limitMs: STEP_LIMIT_MS });
    let stalledSettled = false;
    const rejected = assert.rejects(stalled.promise, (error: unknown) => {
      stalledSettled = true;
      assert.deepEqual(storageFailure(error), {
        key: 'unboundedStreaming.error.storageLost', code: 'unbounded_storage_lost',
      });
      return true;
    });
    for (let tick = 1; tick < STEP_LIMIT_MS / 5_000; tick++) t.mock.timers.tick(5_000);
    assert.equal(typeof stalled.worker.onmessage, 'function', 'worker listener still active after 119 ticks (595 s < 600 s)');
    await Promise.resolve();
    assert.equal(stalledSettled, false, 'still alive after 119 ticks (595 s < 600 s)');
    assert.ok(!stalled.calls.includes('terminate'), 'not terminated before tick 120');
    t.mock.timers.tick(5_000);
    await rejected;
  });

  it('gives a second scan its time, also while the storage gets ready for it, and still notices a silent one (#14634)', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const almost = () => { for (let tick = 1; tick < STEP_LIMIT_MS / 5_000; tick++) t.mock.timers.tick(5_000); };
    const replay = async () => {
      const h = await startScan();
      h.batch();
      h.writes[0]!.ack();
      h.send({ kind: 'scanAlive', limitMs: STEP_LIMIT_MS });
      h.send({ kind: 'scanReplay', projectUnits: true });
      almost();
      almost();
      assert.equal(typeof h.worker.onmessage, 'function', 'the worker is not silent: it waits for the storage');
      h.writes[1]!.ack();
      for (let i = 0; i < 5; i++) await Promise.resolve();
      assert.ok(h.calls.includes('replayReady'));
      return h;
    };
    const h = await replay();
    almost();
    h.batch(2);
    almost();
    h.batch(4);
    almost();
    for (const write of h.writes.slice(2)) write.ack();
    h.complete({ replayUnits: { lengthScale: 1, planeAngleToRadians: 1 } });
    assert.equal((await h.promise).totalEntities, 7);

    const silent = await replay();
    const rejected = assert.rejects(silent.promise, (error: unknown) => storageFailure(error)?.code === 'unbounded_storage_lost');
    almost();
    t.mock.timers.tick(5_000);
    await rejected;
  });

  it('opens with unresolvedDuplicates warning when duplicate check hits >8 MiB block or saturated byte span (#14979)', async t => {
    const file = new File([header, "#10=IFCWALL('10',$,'W',$,$,$,$,$,$);\nENDSEC;END-ISO-10303-21;"], 'oversized-dup.ifc');
    const over8MiB = new EntityBlockIndex();
    over8MiB.appendBatch(
      Uint32Array.of(15, 10), Uint32Array.of(25, 20),
      Uint32Array.of(0, file.size), Uint32Array.of(0, 0),
      Uint32Array.of(file.size, 9 * 1024 * 1024),
    );
    const saturated = new EntityBlockIndex();
    saturated.appendBatch(
      Uint32Array.of(10, 10), Uint32Array.of(10, 10),
      Uint32Array.of(0, 0), Uint32Array.of(0, 1),
      Uint32Array.of(0xffff_ffff, 64),
    );
    for (const [label, blocks] of [['>8 MiB overlap', over8MiB.finalize()], ['saturated span', saturated.finalize()]] as const) {
      const env = createNestedOpfsEnv();
      const key = (label === '>8 MiB overlap' ? '1' : '2').repeat(64);
      const open = makeSafariStorageClient(env);
      t.after(() => open.client.dispose());
      let onReplayReady: (() => void) | undefined;
      const worker: Options['worker'] = {
        onmessage: null, onmessageerror: null, onerror: null,
        postMessage(raw) {
          const msg = safariPostClone(raw);
          if (msg.kind === 'replayReady') { onReplayReady?.(); onReplayReady = undefined; return; }
          if (msg.kind !== 'scanFull') return;
          const emit = (data: ScanReply) => queueMicrotask(() => worker.onmessage?.(new MessageEvent('message', { data: safariPostClone(data) })));
          void scanWithDuplicateReplay(
            msg.file,
            msg.frame,
            () => callOpenHeldFolder(msg.folder ?? '', env.storageFor({})),
            async () => {
              emit({ kind: 'scanBatch', batch: {}, bytesScanned: msg.file.size, totalEntities: 2 });
              return {
                totalEntities: 2, totalProducts: 0, truncatedRecordCount: 0, oversizedIdCount: 0,
                stripeHashes: ['0000000000000000'], knownRepMapIds: new Uint32Array(),
                blocks, tiles: [], boundsMinYup: [0, 0, 0], boundsMaxYup: [0, 0, 0],
                spatialTree: { nodes: [], truncated: false },
              };
            },
            async () => { await new Promise<void>(resolve => { onReplayReady = resolve; emit({ kind: 'scanReplay' }); }); },
          ).then(
            result => emit({ kind: 'scanComplete', result }),
            error => emit({
              kind: 'error',
              error: error instanceof Error ? error.message : String(error),
              ...(error instanceof UnusableLengthUnitError ? { lengthUnitRefused: true } : {}),
            }),
          );
        },
        terminate() {},
      };
      const result = await driveFullBackgroundScan({
        worker, opfs: open.client, signal: new AbortController().signal, fingerprint: key, file,
        scout: makeScout(file, blocks),
      });
      assert.equal(result.unresolvedDuplicates, true, `${label} opens with unresolvedDuplicates warning`);
      assert.equal(result.shadowedRecords, undefined, `${label} writes no shadowed.bin`);
      const heldDir = await callOpenHeldFolder(`m_${key}`, env.storageFor({}));
      assert.equal(await heldDir.readFile?.(SHADOWED_RECORDS_NAME), null, `${label} leaves no shadowed.bin in folder`);
      open.client.dispose();
      const nextOpen = makeSafariStorageClient(env);
      t.after(() => nextOpen.client.dispose());
      assert.equal((await nextOpen.client.checkWarm(key, file.size, file.lastModified)).hit, false, `${label} misses warm cache on fresh open`);
    }
  });

});

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MemoryOpfs } from '../../test/memory-opfs.js';
import { writeShadowedRecords } from './duplicate-records.js';
import { EntityBlockIndex, deserializeBlocksFromBuffer } from './entity-block-index.js';
import { SHORT_LIMIT_MS, signsOfLife, wrapBrowserDir, type FinalizeColdPayload } from './opfs-storage-host.js';
import { OpfsRequestError, storageFailure } from './opfs-storage-error.js';
import { DUPLICATE_BITMAP_NAME, SHADOWED_RECORDS_NAME } from './shadowed-record-file.js';
import { driveFullBackgroundScan } from './unbounded-scan-driver.js';
import { SCAN_CREDITS, type ScanCompletePayload, type ScanReply } from './unbounded-scan-protocol.js';
import { deserializeSpatialTree } from './unbounded-spatial-tree.js';
import { deserializeTilesMeta } from './tile-codec.js';

type Options = Parameters<typeof driveFullBackgroundScan>[0];

// Supply events independently of OPFS acknowledgements so the two completion
// orders and the failure after scanComplete are deterministic.
async function startScan(cleanupError?: Error) {
  const controller = new AbortController();
  const index = new EntityBlockIndex();
  index.appendBatch(Uint32Array.of(1), Uint32Array.of(7), Uint32Array.of(0), Uint32Array.of(0), Uint32Array.of(4));
  const blocks = index.finalize();
  const calls: string[] = [];
  const writes: Array<{ ack: () => void; reject: (err: Error) => void }> = [];
  const commits: FinalizeColdPayload[] = [];
  let ready!: () => void;
  const started = new Promise<void>(resolve => { ready = resolve; });
  const worker: Options['worker'] = {
    onmessage: null, onmessageerror: null, onerror: null,
    postMessage(msg) { calls.push(msg.kind); if (msg.kind === 'scanFull') ready(); },
    terminate() { calls.push('terminate'); },
  };
  const opfs: Options['opfs'] = {
    deferAbortForRollback() { return undefined; },
    async beginCold(key) { calls.push('begin ' + key); return {}; },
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
      schema: 'IFC4', lengthScale: 1, planeAngleToRadians: 1, unitReports: ['units: BANANA'], rtcZup: [0, 0, 0], needsShift: false,
      blocks, preamble: new TextEncoder().encode('DATA;'), firstProductIds: empty, repMapIds: empty,
      voidKeys: empty, voidVals: empty, styleKeys: empty, styleVals: empty, matKeys: empty, matVals: empty,
      typeKeys: empty, typeVals: empty,
      window0BoundsMin: [0, 0, 0], window0BoundsMax: [0, 0, 0],
    },
    takeWindow0Blob: () => new ArrayBuffer(1),
  });
  await started;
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
      const rejected = assert.rejects(h.promise, (error: unknown) => {
        assert.deepEqual(storageFailure(error), {
          key: 'unboundedStreaming.error.storageLost', code: 'unbounded_storage_lost',
        });
        return true;
      });
      t.mock.timers.tick(SHORT_LIMIT_MS);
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

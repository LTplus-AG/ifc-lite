/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14978: every worker spawned by the viewer routes a missing worker script
 * (plain Event without `message`) through `isMissingWorkerScript` and
 * `recoverMissingFile`, while real crashes (ErrorEvent) stay crashes.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { openGaussianCaptureRows } from '@/hooks/ingest/gaussianWorker';
import { resolve as translate } from '@/i18n/registry';
import { AlignmentClient } from '@/lib/section/alignment-client';
import { getDeploymentNotice, __resetStaleDeploymentForTests } from '@/lib/stale-deployment';
import { EntityBlockIndex } from '@/lib/unbounded/entity-block-index';
import { OpfsStorageClient } from '@/lib/unbounded/opfs-storage-client';
import { isStorageLost } from '@/lib/unbounded/opfs-storage-error';
import { RecyclingMesherPool } from '@/lib/unbounded/unbounded-mesher-pool';
import { runHeadTailScout } from '@/lib/unbounded/unbounded-scan-driver';
import type { TileTask } from '@/lib/unbounded/unbounded-sparse-tile';
import { indexStreamed, MemoryOpfs, MemoryStorageWorker } from '@/test/memory-opfs';
import { settle } from '@/test/render.js';

const savedWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');

afterEach(async () => {
  await settle();
  if (savedWorker) Object.defineProperty(globalThis, 'Worker', savedWorker);
  else Reflect.deleteProperty(globalThis, 'Worker');
  __resetStaleDeploymentForTests();
});

class StubWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  terminated = 0;
  postMessage(): void {}
  terminate(): void { this.terminated++; }
}

function captureWorkers(): StubWorker[] {
  const workers: StubWorker[] = [];
  class CapturedWorker extends StubWorker {
    constructor() { super(); workers.push(this); }
  }
  Object.defineProperty(globalThis, 'Worker', { configurable: true, writable: true, value: CapturedWorker });
  return workers;
}

const MISSING = translate('viewerShell.missingFile.message');

describe('#14978 missing worker scripts across viewer workers', () => {
  it('streamed mesher pool: a missing worker script reports a missing file and checks for a newer version', async (t) => {
    const site = t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }));
    const workers = captureWorkers();
    const empty = new Uint32Array();
    const pool = new RecyclingMesherPool({
      file: new File(['DATA;'], 'site.ifc'),
      blocks: new EntityBlockIndex().finalize(),
      frame: {
        lengthScale: 1, planeAngleToRadians: 1, rtcZup: [0, 0, 0], needsShift: false,
        preamble: new Uint8Array(), repMapIds: empty,
      },
      wasmModule: null,
      scout: {
        voidKeys: empty, voidVals: empty, styleKeys: empty, styleVals: empty,
        matKeys: empty, matVals: empty, typeKeys: empty, typeVals: empty,
      },
    });
    const controller = new AbortController();
    const task: TileTask = { tileId: 1, productIds: Uint32Array.of(1), originYup: [0, 0, 0] };

    const missing = pool.mesh(task, controller.signal);
    workers[0]!.onerror?.(new Event('error') as ErrorEvent);
    await assert.rejects(missing, { message: MISSING });
    await settle();
    assert.equal(site.mock.callCount(), 1);
    assert.equal(getDeploymentNotice(), null);

    const crashed = pool.mesh(task, controller.signal);
    workers[1]!.onerror?.(new ErrorEvent('error'));
    await assert.rejects(crashed, { message: 'IFC mesher failed' });
    assert.equal(site.mock.callCount(), 1);
    pool.dispose();
  });

  it('streamed storage client: a missing script reports a missing file (not storage loss), while a real crash stays storage-lost and is not replaced', async (t) => {
    const site = t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }));
    const initial = new MemoryStorageWorker(new MemoryOpfs());
    const initialClient = new OpfsStorageClient(undefined, initial);
    const initialFailures: Error[] = [];
    initialClient.onFailure = err => { initialFailures.push(err); };
    const begun = initialClient.beginCold('streamed');
    initial.onerror?.(new Event('error') as ErrorEvent);
    await assert.rejects(begun, { message: MISSING });
    await settle();
    assert.equal(site.mock.callCount(), 1);
    assert.equal(getDeploymentNotice(), null);
    assert.equal(isStorageLost(initialFailures[0]), false);
    assert.equal(initialFailures[0]?.message, MISSING);

    // An index in use: a missing script must still report a missing file, not lost storage.
    const inUseMissingOpfs = new MemoryOpfs();
    const inUseMissingSpawned: MemoryStorageWorker[] = [];
    const spawnMissing = () => { const w = new MemoryStorageWorker(inUseMissingOpfs); inUseMissingSpawned.push(w); return w; };
    const inUseMissingClient = new OpfsStorageClient(undefined, spawnMissing(), spawnMissing);
    const inUseMissingFailures: Error[] = [];
    inUseMissingClient.onFailure = err => { inUseMissingFailures.push(err); };
    await indexStreamed(inUseMissingClient, 2);
    const missingRead = inUseMissingClient.readTileProducts(1);
    inUseMissingSpawned[0]!.onerror?.(new Event('error') as ErrorEvent);
    await assert.rejects(missingRead, err => err instanceof Error && !isStorageLost(err) && err.message === MISSING);
    await settle();
    assert.equal(inUseMissingSpawned.length, 1);
    assert.equal(site.mock.callCount(), 2);
    assert.equal(isStorageLost(inUseMissingFailures[0]), false);

    // An index in use: a real crash without a message must keep storage-lost semantics and never spawn a replacement.
    const opfs = new MemoryOpfs();
    const spawned: MemoryStorageWorker[] = [];
    const spawn = () => { const w = new MemoryStorageWorker(opfs); spawned.push(w); return w; };
    const inUseClient = new OpfsStorageClient(undefined, spawn(), spawn);
    const inUseFailures: Error[] = [];
    inUseClient.onFailure = err => { inUseFailures.push(err); };
    await indexStreamed(inUseClient, 2);
    const read = inUseClient.readTileProducts(1);
    spawned[0]!.onerror?.(new ErrorEvent('error'));
    await assert.rejects(read, err => err instanceof Error && isStorageLost(err) && err.message === 'OPFS worker failed');
    await settle();
    assert.equal(spawned.length, 1);
    assert.equal(site.mock.callCount(), 2);
    assert.equal(isStorageLost(inUseFailures[0]), true);
  });

  it('streamed scanner driver: a missing worker script reports a missing file and checks for a newer version', async (t) => {
    const site = t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }));
    const workers = captureWorkers();
    const file = new File(['DATA;'], 'site.ifc');
    const controller = new AbortController();

    const missing = runHeadTailScout(file, null, controller.signal);
    workers[0]!.onerror?.(new Event('error') as ErrorEvent);
    await assert.rejects(missing.promise, { message: MISSING });
    await settle();
    assert.equal(site.mock.callCount(), 1);
    assert.equal(getDeploymentNotice(), null);

    const crashed = runHeadTailScout(file, null, controller.signal);
    workers[1]!.onerror?.(new ErrorEvent('error'));
    await assert.rejects(crashed.promise, { message: 'IFC scanner worker failed' });
    assert.equal(site.mock.callCount(), 1);
  });

  it('gaussian stream worker: a missing worker script reports a missing file and checks for a newer version', async (t) => {
    const site = t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }));
    const workers = captureWorkers();
    const file = new File([new Uint8Array(32)], 'capture.splat');
    const controller = new AbortController();

    const missing = openGaussianCaptureRows(file, controller.signal);
    workers[0]!.onerror?.(new Event('error') as ErrorEvent);
    await assert.rejects(missing, { message: MISSING });
    await settle();
    assert.equal(site.mock.callCount(), 1);
    assert.equal(getDeploymentNotice(), null);

    const crashed = openGaussianCaptureRows(file, controller.signal);
    workers[1]!.onerror?.(new ErrorEvent('error'));
    await assert.rejects(crashed, { message: 'Gaussian decoder worker failed.' });
    assert.equal(site.mock.callCount(), 1);
  });

  it('alignment client: a missing worker script reports a missing file and checks for a newer version', async (t) => {
    const site = t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }));
    const missingWorker = new StubWorker();
    const missingClient = new AlignmentClient(() => missingWorker);
    const missingReq = missingClient.request({ kind: 'evaluate', distance: 1 });
    missingWorker.onerror?.(new Event('error') as ErrorEvent);
    await assert.rejects(missingReq, { message: MISSING });
    await settle();
    assert.equal(site.mock.callCount(), 1);
    assert.equal(getDeploymentNotice(), null);

    const crashWorker = new StubWorker();
    const crashClient = new AlignmentClient(() => crashWorker);
    const crashReq = crashClient.request({ kind: 'evaluate', distance: 1 });
    crashWorker.onerror?.(new ErrorEvent('error'));
    await assert.rejects(crashReq, { message: 'Alignment worker failed' });
    assert.equal(site.mock.callCount(), 1);
  });
});

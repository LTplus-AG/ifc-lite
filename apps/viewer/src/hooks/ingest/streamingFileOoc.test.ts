/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { BlockedSourceTransfer } from '@ifc-lite/geometry';
import { deferred } from '../../test/race.js';
import { GEOM_WORKERS_STORAGE_KEY } from '../../store/constants.js';
import type { GeometryKernelLoad } from './geometryEventSource.js';
import { canStreamFileOutOfCore, createStreamingFileOocSession, STREAMING_FILE_OOC_MIN_BYTES } from './streamingFileOoc.js';

const IFC_HEAD = new TextEncoder().encode('ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n').buffer;
const ZIP_HEAD = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]).buffer;
const JSON_HEAD = new TextEncoder().encode('{"header":{"version":"ifcx"}}').buffer;

function makeKernel(kind: 'exact' | 'fast' = 'exact', shouldCache = false): GeometryKernelLoad {
  return {
    kind,
    serverEnabled: false,
    cachePlan: () => ({ shouldCache, tier: shouldCache ? 'full' : 'none', reason: '' }),
  } as unknown as GeometryKernelLoad;
}

function makeBlockedTransfer(text: string): BlockedSourceTransfer {
  const bytes = new TextEncoder().encode(text);
  const sab = new SharedArrayBuffer(bytes.byteLength);
  new Uint8Array(sab).set(bytes);
  const idxSab = new SharedArrayBuffer(8);
  new Uint32Array(idxSab).set([0, bytes.byteLength]);
  const maskSab = new SharedArrayBuffer(1);
  new Uint8Array(maskSab).set([1]);
  return {
    kind: 'blocked',
    blocks: new Uint8Array(sab),
    index: new Uint32Array(idxSab),
    storedMask: new Uint8Array(maskSab),
    blockSize: 65536,
    totalLength: bytes.byteLength,
    contentKey: 'hash-abc',
  };
}

const g = globalThis as Record<string, unknown>;
const savedWorker = g.Worker;
const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const savedLocalStorage = g.localStorage;
const savedWindow = g.window;

function stubBrowserEnv({ cores = 8, memory = 8, hasWorker = true } = {}) {
  if (hasWorker) g.Worker = function FakeWorker() {};
  else delete g.Worker;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { hardwareConcurrency: cores, deviceMemory: memory },
  });
}

afterEach(() => {
  if (savedWorker !== undefined) g.Worker = savedWorker;
  else delete g.Worker;
  if (savedNavigator) Object.defineProperty(globalThis, 'navigator', savedNavigator);
  else delete g.navigator;
  if (savedLocalStorage !== undefined) g.localStorage = savedLocalStorage;
  else delete g.localStorage;
  if (savedWindow !== undefined) g.window = savedWindow;
  else delete g.window;
  delete g.__IFC_LITE_OOC;
  delete g.__IFC_LITE_GLOBAL_INSTANCING;
  delete g.__IFC_LITE_OOC_BUDGET_MB;
});

describe('canStreamFileOutOfCore', () => {
  const oocOnRamp = (key: string) => (key === 'perf-ooc' ? true : undefined);
  // A primary first attempt with the `perf-ooc` ramp on: the one way the ramp arms out-of-core ingest.
  const base = () => ({
    fileSize: 500 * 1024 * 1024,
    headBuf: IFC_HEAD,
    pointCloudFormat: null,
    mergeLayers: false,
    kernel: makeKernel('exact', false),
    readFeatureFlag: oocOnRamp,
    allowStreaming: true,
  });

  it('requires explicit File streaming opt-in before reading the out-of-core ramp (#13141)', () => {
    stubBrowserEnv({ cores: 8, memory: 8, hasWorker: true }); // an environment that streams once opted in
    let rampReads = 0;
    const ramp = (key: string) => { rampReads++; return oocOnRamp(key); };
    assert.equal(canStreamFileOutOfCore({ ...base(), allowStreaming: undefined, readFeatureFlag: ramp }), false);
    assert.equal(canStreamFileOutOfCore({ ...base(), allowStreaming: false, readFeatureFlag: ramp }), false);
    assert.equal(rampReads, 0, 'the opt-in is checked before the ramp is read');
    assert.equal(canStreamFileOutOfCore({ ...base(), readFeatureFlag: ramp }), true, 'the same load streams with the opt-in');
    assert.ok(rampReads > 0);
  });

  it('returns true for >= 200 MiB uncached plain IFC when out-of-core is armed, >= 2 workers are planned and global instancing is off', () => {
    stubBrowserEnv({ cores: 8, memory: 8, hasWorker: true });
    assert.equal(canStreamFileOutOfCore(base()), true);
  });

  it('requires shared memory even when private geometry workers fit (#13916)', () => {
    stubBrowserEnv({ cores: 8, memory: 8, hasWorker: true });
    const saved = g.SharedArrayBuffer;
    try {
      g.SharedArrayBuffer = undefined;
      assert.equal(canStreamFileOutOfCore(base()), false);
    } finally {
      g.SharedArrayBuffer = saved;
    }
  });

  it('never streams while out-of-core ingest is not armed, at any size', () => {
    stubBrowserEnv({ cores: 8, memory: 8, hasWorker: true });
    for (const fileSize of [STREAMING_FILE_OOC_MIN_BYTES, 500 * 1024 * 1024, 2 * 1024 * 1024 * 1024]) {
      assert.equal(canStreamFileOutOfCore({ ...base(), fileSize, readFeatureFlag: () => undefined }), false);
    }
  });

  it('rejects point clouds, ZIP archives, non-IFC formats, small files, non-exact kernels, mergeLayers, cacheable files, and explicit OOC off', () => {
    stubBrowserEnv({ cores: 8, memory: 8, hasWorker: true });
    assert.equal(canStreamFileOutOfCore({ ...base(), pointCloudFormat: 'las' }), false);
    assert.equal(canStreamFileOutOfCore({ ...base(), headBuf: ZIP_HEAD }), false);
    assert.equal(canStreamFileOutOfCore({ ...base(), headBuf: JSON_HEAD }), false);
    assert.equal(canStreamFileOutOfCore({ ...base(), fileSize: STREAMING_FILE_OOC_MIN_BYTES - 1 }), false);
    assert.equal(canStreamFileOutOfCore({ ...base(), kernel: makeKernel('fast', false) }), false);
    assert.equal(canStreamFileOutOfCore({ ...base(), mergeLayers: true }), false);
    assert.equal(canStreamFileOutOfCore({ ...base(), kernel: makeKernel('exact', true) }), false);
    g.__IFC_LITE_OOC = 0;
    assert.equal(canStreamFileOutOfCore(base()), false);
  });

  it('matches configureOutOfCore on PostHog perf-ooc=false rollback and resource/tier retries', () => {
    stubBrowserEnv({ cores: 8, memory: 8, hasWorker: true });
    const oocOffRamp = (key: string) => (key === 'perf-ooc' ? false : undefined);
    assert.equal(
      canStreamFileOutOfCore({ ...base(), primary: true, retry: false, readFeatureFlag: oocOffRamp }),
      false,
      'primary first-attempt load must honor PostHog perf-ooc=false rollback',
    );
    assert.equal(
      canStreamFileOutOfCore({ ...base(), primary: false, retry: false, readFeatureFlag: oocOffRamp }),
      false,
      'federated add must honor PostHog perf-ooc=false rollback to match configureOutOfCore',
    );
    assert.equal(
      canStreamFileOutOfCore({ ...base(), primary: false, retry: false, readFeatureFlag: oocOnRamp }),
      false,
      'federated add ignores the perf-ooc ramp, as configureOutOfCore does',
    );
    assert.equal(
      canStreamFileOutOfCore({ ...base(), primary: true, retry: true }),
      false,
      'resource/tier retry with no explicit override must disable streamingFileOoc to match configureOutOfCore',
    );
    g.__IFC_LITE_OOC = 1;
    assert.equal(
      canStreamFileOutOfCore({ ...base(), primary: true, retry: true }),
      true,
      'explicit __IFC_LITE_OOC=1 still enables streamingFileOoc on retry',
    );
    assert.equal(
      canStreamFileOutOfCore({ ...base(), primary: false, retry: false }),
      false,
      'a federated add never streams, even with out-of-core explicitly on',
    );
  });

  it('never streams (or reads a ramp) when the server is tried first', () => {
    stubBrowserEnv({ cores: 8, memory: 8, hasWorker: true });
    const reads: string[] = [];
    const ramp = (key: string) => { reads.push(key); return oocOnRamp(key); };
    assert.equal(canStreamFileOutOfCore({ ...base(), serverFirst: true, readFeatureFlag: ramp }), false);
    assert.deepEqual(reads, [], 'no PostHog exposure before the server answers');
    assert.equal(canStreamFileOutOfCore({ ...base(), serverFirst: false, readFeatureFlag: ramp }), true);
  });

  it('reads no ramp for a load the local checks rule out (a cache reopen, a one-worker pool), as main does', () => {
    stubBrowserEnv({ cores: 8, memory: 8, hasWorker: true });
    const reads: string[] = [];
    const ramp = (key: string) => { reads.push(key); return oocOnRamp(key); };
    assert.equal(canStreamFileOutOfCore({ ...base(), kernel: makeKernel('exact', true), readFeatureFlag: ramp }), false);
    assert.equal(canStreamFileOutOfCore({ ...base(), workerCountOverride: 1, readFeatureFlag: ramp }), false);
    assert.deepEqual(reads, []);
  });

  it('rejects when PostHog globalInstancing ramp is on or when the worker pool would run a single worker', () => {
    stubBrowserEnv({ cores: 8, memory: 8, hasWorker: true });
    assert.equal(
      canStreamFileOutOfCore({ ...base(), readFeatureFlag: (key) => (key === 'perf-global-instancing' ? true : oocOnRamp(key)) }),
      false,
      'PostHog perf-global-instancing ramp must disable streamingFileOoc to match configureGlobalInstancing',
    );
    assert.equal(
      canStreamFileOutOfCore({ ...base(), workerCountOverride: 1 }),
      false,
      'single-worker override must disable streamingFileOoc because shard scanning requires >= 2 workers',
    );
    // 2-core host plans 1 worker -> shardActive is false in geometry-parallel.ts.
    stubBrowserEnv({ cores: 2, memory: 8, hasWorker: true });
    assert.equal(canStreamFileOutOfCore(base()), false);
    // Stored geomWorkers=1 override also disables it.
    stubBrowserEnv({ cores: 8, memory: 8, hasWorker: true });
    g.window = { location: { search: '' } };
    g.localStorage = { getItem: (k: string) => (k === GEOM_WORKERS_STORAGE_KEY ? '1' : null) };
    assert.equal(canStreamFileOutOfCore(base()), false);
  });
});

describe('createStreamingFileOocSession', () => {
  it('stays inactive when active=false', async () => {
    const session = createStreamingFileOocSession(false);
    assert.equal(session.active, false);
    assert.equal(session.isParserPending(), false);
    assert.equal(session.bindPlacementIdentity(() => {}, () => false), null);
  });

  it('resolves placement identity, starts parser once on blocked handoff, clears parserLaunchPending automatically, and wraps blocked source', async () => {
    const session = createStreamingFileOocSession(true);
    const published: string[] = [];
    const identityPromise = session.bindPlacementIdentity((id) => published.push(id), () => false);
    assert.notEqual(identityPromise, null);
    assert.equal(session.isParserPending(), true);

    let starts = 0;
    const blocked = makeBlockedTransfer('ISO-10303-21;');
    // startParser does not clear the pending launch itself: the session does.
    session.onBlockedSource(blocked, 'sha256:123', async () => 'fallback', () => { starts++; });

    assert.equal(starts, 1);
    assert.equal(session.isParserPending(), false);
    assert.equal(session.getBlockedSource(), blocked);
    assert.equal(await identityPromise, 'sha256:123');
    assert.deepEqual(published, ['sha256:123']);

    // Subsequent fallback or duplicate blocked handoff is a no-op.
    session.onFallbackToDirectFile(async () => 'unused', () => { starts++; });
    session.onBlockedSource(blocked, 'sha256:999', async () => 'unused', () => { starts++; });
    assert.equal(starts, 1);

    const src = await session.resolveMainThreadSource(new File([], 'a.ifc'));
    assert.equal(src instanceof ArrayBuffer, false);

    // The load's end drops the source so a surviving closure cannot pin it (#2183).
    session.cleanup(() => { starts++; }, true);
    assert.equal(session.getBlockedSource(), null);
    assert.equal(starts, 1);
  });

  it('hands the parser the SAB a geometry fallback read, and copies it for a main-thread parse', async () => {
    const session = createStreamingFileOocSession(true);
    const sab = new SharedArrayBuffer(3);
    new Uint8Array(sab).set([1, 2, 3]);
    let starts = 0;
    session.onBlockedSource(sab, undefined, async () => 'fallback', () => { starts++; });
    assert.equal(starts, 1);
    assert.equal(session.getBlockedSource(), sab, 'the parser worker reads the SAB, never the file again');
    const src = await session.resolveMainThreadSource(new File([new Uint8Array([9])], 'a.ifc'));
    assert.ok(src instanceof ArrayBuffer);
    assert.deepEqual([...new Uint8Array(src as ArrayBuffer)], [1, 2, 3]);
  });

  it('reads the file on the main thread only when geometry handed over no source', async () => {
    const session = createStreamingFileOocSession(true);
    const identity = session.bindPlacementIdentity(() => {}, () => false);
    session.onFallbackToDirectFile(async () => 'fallback', () => {});
    const src = await session.resolveMainThreadSource(new File([new Uint8Array([7, 8])], 'a.ifc'));
    assert.deepEqual([...new Uint8Array(src as ArrayBuffer)], [7, 8]);
    assert.equal(await identity, 'fallback');
  });

  for (const cancelWith of ['cleanup', 'abort signal'] as const) {
    it(`settles a pending direct-file identity on ${cancelWith} (#13015)`, async () => {
      const abort = new AbortController();
      const session = createStreamingFileOocSession(true, abort.signal);
      const published: string[] = [];
      const identity = session.bindPlacementIdentity((value) => published.push(value), () => false);
      const { promise: fallback, resolve: finishFallback } = deferred<string>();
      session.onFallbackToDirectFile(() => fallback, () => {});

      if (cancelWith === 'cleanup') session.cleanup(() => assert.fail('the parser already launched'));
      else abort.abort();

      const stillPending = new Promise<string>((resolve) => setImmediate(resolve, 'still pending'));
      assert.equal(await Promise.race([identity, stillPending]), undefined);
      finishFallback('late-hash');
      await stillPending;
      assert.deepEqual(published, []);
    });
  }

  it('falls back to fallbackIdentity when blocked handoff passes identity=undefined, and degrades rejected/throwing fallbacks safely', async () => {
    const s1 = createStreamingFileOocSession(true);
    const id1 = s1.bindPlacementIdentity(() => {}, () => false);
    s1.onBlockedSource(makeBlockedTransfer('ISO-10303-21;'), undefined, async () => 'computed-hash', () => {});
    assert.equal(await id1, 'computed-hash');

    const s2 = createStreamingFileOocSession(true);
    const id2 = s2.bindPlacementIdentity(() => {}, () => false);
    s2.onFallbackToDirectFile(() => Promise.reject(new Error('worker boom')), () => {});
    assert.equal(await id2, undefined);

    const s3 = createStreamingFileOocSession(true);
    const id3 = s3.bindPlacementIdentity(() => {}, () => false);
    s3.onFallbackToDirectFile(() => { throw new Error('sync worker boom'); }, () => {});
    assert.equal(await id3, undefined);
  });

  it('resolves placement identity on server-served loads without launching local parser or deadlocking finalizeModel', async () => {
    const session = createStreamingFileOocSession(true);
    const published: string[] = [];
    const identityPromise = session.bindPlacementIdentity((id) => published.push(id), () => false);

    let serverIdentityCalls = 0;
    session.resolveServerIdentity(async () => { serverIdentityCalls++; return 'server-file-sha'; });
    assert.equal(session.isParserPending(), false);
    assert.equal(await identityPromise, 'server-file-sha');
    assert.deepEqual(published, ['server-file-sha']);
    // Duplicate resolveServerIdentity is a no-op and does not re-hash the File.
    session.resolveServerIdentity(async () => { serverIdentityCalls++; return 'duplicate'; });
    assert.equal(serverIdentityCalls, 1);

    // Cleanup after server resolution must not call onUnlaunchedParser.
    let unlaunched = 0;
    session.cleanup(() => { unlaunched++; });
    assert.equal(unlaunched, 0);
  });

  it('ignores late onBlockedSource after cleanup() without invoking fallbackIdentity or retaining blocked source', async () => {
    const session = createStreamingFileOocSession(true);
    const identityPromise = session.bindPlacementIdentity(() => {}, () => false);

    let settled = 0;
    session.cleanup(() => { settled++; });
    assert.equal(settled, 1);
    assert.equal(session.isParserPending(), false);
    assert.equal(await identityPromise, undefined);

    let fallbackCalls = 0, parserStarts = 0;
    session.onBlockedSource(
      makeBlockedTransfer('ISO-10303-21;'),
      undefined,
      async () => { fallbackCalls++; return 'late'; },
      () => { parserStarts++; },
    );
    session.resolveServerIdentity(async () => { fallbackCalls++; return 'late-server'; });
    assert.equal(fallbackCalls, 0);
    assert.equal(parserStarts, 0);
    assert.equal(session.getBlockedSource(), null);

    // Repeated cleanup does not double-settle.
    session.cleanup(() => { settled++; });
    assert.equal(settled, 1);
  });
});

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { act } from 'react';
import { IfcCreator } from '@ifc-lite/create';
import { GeometryProcessor, type StreamingGeometryEvent } from '@ifc-lite/geometry';
import { IfcParser } from '@ifc-lite/parser';
import { WorkerParser } from '@ifc-lite/parser/browser';
import { useViewerStore } from '@/store';
import { selectLoadCanceller } from '@/store/slices/loadingSlice';
import { blankFile, hook, secondHook, skip } from '@/test/blank-ifc-loader-harness.js';
import { withFileSizedSharedArrayBuffer } from '@/test/file-sized-shared-array-buffer.js';
import { deferred, installFakeWorker } from '@/test/race.js';
import { STREAM_SAB_THRESHOLD } from '@/utils/ifcConfig.js';

function wallFile(id: string): File {
  const creator = new IfcCreator({ Name: id });
  const level = creator.addIfcBuildingStorey({ Name: 'Level', Elevation: 0 });
  creator.addIfcWall(level, { Start: [0, 0, 0], End: [3, 0, 0], Thickness: 0.2, Height: 3 });
  // Real STEP bytes over the adaptive fallback cutoff, below the cache tier.
  return new File([creator.toIfc().content, '\n'.repeat(2 * 1024 * 1024)], `${id}.ifc`);
}

it('#13141: file-backed out-of-core avoids whole-file SAB, shares blocked source with parser, and cancellation skips the fallback parser', { skip, timeout: 10_000 }, async (t) => {
  assert.ok(hook);
  const loader = hook;
  t.mock.getter(window.location, 'search', () => '?perf.ooc=1&perf.globalInstancing=0&meshCache=0');
  t.mock.getter(navigator, 'hardwareConcurrency', () => 8);
  const worker = installFakeWorker();
  t.after(() => worker.restore());

  const file = blankFile('METRE');
  const fixtureSize = file.size;
  Object.defineProperty(file, 'size', { value: STREAM_SAB_THRESHOLD + 1 });
  const fileArrayBuffer = t.mock.method(file, 'arrayBuffer', async () => {
    throw new Error('cancelled fallback must not call file.arrayBuffer()');
  });
  const allocations: number[] = [];
  const workerParse = t.mock.method(WorkerParser.prototype, 'parseColumnar', async (
    ..._args: Parameters<WorkerParser['parseColumnar']>
  ) => {
    throw new Error('parser worker unavailable');
  });
  const initStarted = deferred();
  const init = deferred();
  t.mock.method(GeometryProcessor.prototype, 'init', () => {
    initStarted.resolve();
    return init.promise;
  });

  const parser = t.mock.method(IfcParser.prototype, 'parseColumnar', async () => {
    throw new Error('cancelled source reached the parser');
  });
  const disposed = deferred();
  const blockedSab = new SharedArrayBuffer(fixtureSize);
  const idxSab = new SharedArrayBuffer(8);
  new Uint32Array(idxSab).set([0, fixtureSize]);
  const maskSab = new SharedArrayBuffer(1);
  new Uint8Array(maskSab).set([1]);
  const blockedTransfer = {
    kind: 'blocked' as const,
    blocks: new Uint8Array(blockedSab),
    index: new Uint32Array(idxSab),
    storedMask: new Uint8Array(maskSab),
    blockSize: 65536,
    totalLength: fixtureSize,
    contentKey: 'sha256:test',
  };
  const geometryStarted = deferred<typeof blockedTransfer>();
  const dispose = GeometryProcessor.prototype.dispose;
  let processor: GeometryProcessor | undefined;
  t.mock.method(GeometryProcessor.prototype, 'dispose', function (this: GeometryProcessor) {
    dispose.call(this);
    if (this === processor) disposed.resolve();
  });
  t.mock.method(GeometryProcessor.prototype, 'processAdaptive', async function* (
    this: GeometryProcessor, ...[source, options]: Parameters<GeometryProcessor['processAdaptive']>
  ): AsyncGenerator<StreamingGeometryEvent> {
    try {
      assert.equal(this.outOfCore, true);
      assert.equal(options?.file, file);
      assert.equal(source.byteLength, 0);
      assert.equal(options?.existingSab, undefined);
    } catch (err) {
      geometryStarted.reject(err);
      throw err;
    }
    processor = this;
    options?.onBlockedSource?.(blockedTransfer, 'sha256:test');
    geometryStarted.resolve(blockedTransfer);
    const origin = { x: 0, y: 0, z: 0 };
    const bounds = { min: origin, max: origin };
    yield { type: 'complete', totalMeshes: 0, coordinateInfo: {
      originalBounds: bounds, shiftedBounds: bounds, originShift: origin, hasLargeCoordinates: false,
    } };
  });

  await withFileSizedSharedArrayBuffer(allocations, fixtureSize, async () => {
    let pending: Promise<void> | undefined;
    try {
      await act(async () => {
        pending = loader.loadFile(file, { kind: 'primary' });
        const [source] = await Promise.race([
          Promise.all([geometryStarted.promise, initStarted.promise]),
          pending.then(() => assert.fail('load ended before geometry and fallback started')),
        ]);
        assert.equal(workerParse.mock.callCount(), 1);
        assert.equal(workerParse.mock.calls[0].arguments[0], source);
        assert.deepEqual(allocations, [], 'zero whole-file SAB allocations on file-backed OOC');
      });
      await act(async () => {
        const cancel = selectLoadCanceller(useViewerStore.getState());
        assert.ok(cancel);
        cancel();
        await pending;
        init.resolve();
        await disposed.promise;
      });
      assert.equal(fileArrayBuffer.mock.callCount(), 0, 'cancelled load must not read file.arrayBuffer() after init');
      assert.equal(parser.mock.callCount(), 0);
    } finally {
      await act(async () => {
        selectLoadCanceller(useViewerStore.getState())?.();
        init.resolve();
        await pending;
      });
    }
  });
});

it('main-thread fallback on File-backed OOC forwards preScannedEntityIndex without materializing the blocked source', { skip, timeout: 10_000 }, async (t) => {
  assert.ok(hook);
  const loader = hook;
  t.mock.getter(window.location, 'search', () => '?perf.ooc=1&perf.globalInstancing=0&meshCache=0');
  t.mock.getter(navigator, 'hardwareConcurrency', () => 8);
  const worker = installFakeWorker();
  t.after(() => worker.restore());

  const file = blankFile('METRE');
  const rawBytes = new Uint8Array(await file.arrayBuffer());
  const fixtureSize = rawBytes.byteLength;
  Object.defineProperty(file, 'size', { value: STREAM_SAB_THRESHOLD + 1 });
  const fileArrayBuffer = t.mock.method(file, 'arrayBuffer', async () => {
    throw new Error('blocked fallback must not re-read file.arrayBuffer()');
  });
  t.mock.method(WorkerParser.prototype, 'parseColumnar', async () => {
    throw new Error('parser worker unavailable');
  });
  t.mock.method(GeometryProcessor.prototype, 'init', async () => {});

  const blockedSab = new SharedArrayBuffer(fixtureSize);
  new Uint8Array(blockedSab).set(rawBytes);
  const idxSab = new SharedArrayBuffer(8);
  new Uint32Array(idxSab).set([0, fixtureSize]);
  const maskSab = new SharedArrayBuffer(1);
  new Uint8Array(maskSab).set([1]);
  const blockedTransfer = {
    kind: 'blocked' as const,
    blocks: new Uint8Array(blockedSab),
    index: new Uint32Array(idxSab),
    storedMask: new Uint8Array(maskSab),
    blockSize: 65536,
    totalLength: fixtureSize,
    contentKey: 'sha256:test-fallback',
  };
  const preScanned = {
    ids: Uint32Array.of(1),
    starts: Uint32Array.of(0),
    lengths: Uint32Array.of(Math.min(16, fixtureSize)),
    oversizedIdCount: 2,
    malformedRecordCount: 1,
    typeIndices: Uint16Array.of(0),
    typeStrings: ['IFCPROJECT'],
  };
  let observedPreScanned: unknown = undefined;
  let observedBlockedSource = false;
  let materializedCalls = 0;
  const origParse = IfcParser.prototype.parseColumnar;
  t.mock.method(IfcParser.prototype, 'parseColumnar', async function (
    this: IfcParser, ...[source, opts]: Parameters<IfcParser['parseColumnar']>
  ) {
    observedPreScanned = opts?.preScannedEntityIndex;
    if (source && typeof source === 'object' && 'materialize' in source) {
      observedBlockedSource = true;
      const origMat = (source as { materialize: () => Uint8Array }).materialize;
      (source as { materialize: () => Uint8Array }).materialize = () => {
        materializedCalls++;
        return origMat.call(source);
      };
    }
    return origParse.call(this, source, opts);
  });
  t.mock.method(GeometryProcessor.prototype, 'processAdaptive', async function* (
    this: GeometryProcessor, ...[_source, options]: Parameters<GeometryProcessor['processAdaptive']>
  ): AsyncGenerator<StreamingGeometryEvent> {
    options?.onEntityIndex?.(
      preScanned.ids, preScanned.starts, preScanned.lengths,
      preScanned.oversizedIdCount, preScanned.malformedRecordCount,
      preScanned.typeIndices, preScanned.typeStrings,
    );
    options?.onBlockedSource?.(blockedTransfer, 'sha256:test-fallback');
    const origin = { x: 0, y: 0, z: 0 };
    const bounds = { min: origin, max: origin };
    yield { type: 'complete', totalMeshes: 0, coordinateInfo: {
      originalBounds: bounds, shiftedBounds: bounds, originShift: origin, hasLargeCoordinates: false,
    } };
  });

  await act(async () => {
    await loader.loadFile(file, { kind: 'primary' });
  });
  assert.equal(fileArrayBuffer.mock.callCount(), 0);
  assert.equal(observedBlockedSource, true, 'main-thread fallback must receive the blocked byte source');
  assert.equal(materializedCalls, 0, 'blocked main-thread fallback must not call materialize()');
  assert.deepEqual(observedPreScanned, preScanned, 'main-thread fallback must receive geometry preScannedEntityIndex');
});

for (const scenario of ['concurrent federation', 'cancel and replace', 'cancel while waiting'] as const) {
  it(`#12502: ${scenario} with the worker pool unavailable`, { skip, timeout: 10_000 }, async (t) => {
    assert.ok(hook && secondHook);
    const firstLoader = hook;
    const nextLoader = scenario === 'cancel and replace' ? hook : secondHook;
    const worker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
    Object.defineProperty(globalThis, 'Worker', { value: undefined, configurable: true });
    t.after(() => {
      if (worker) Object.defineProperty(globalThis, 'Worker', worker);
      else Reflect.deleteProperty(globalThis, 'Worker');
    });

    const firstStarted = deferred();
    const releaseFirst = deferred();
    const nextInitialized = deferred();
    const originalStream = GeometryProcessor.prototype.processStreaming;
    const originalHashes = GeometryProcessor.prototype.enableGeometryHashes;
    let initialized = 0;
    let streamCalls = 0;
    let closed = 0;
    t.mock.method(GeometryProcessor.prototype, 'enableGeometryHashes', function (this: GeometryProcessor) {
      const result = originalHashes.call(this);
      if (++initialized === 2) nextInitialized.resolve();
      return result;
    });
    t.mock.method(GeometryProcessor.prototype, 'processStreaming', async function* (
      this: GeometryProcessor, ...args: Parameters<typeof originalStream>
    ) {
      const first = ++streamCalls === 1;
      const stream = originalStream.apply(this, args);
      try {
        for await (const event of stream) {
          // Its offset is out by then: until it is, an added load waits for that and sets up no engine (#14647).
          if (first && event.type === 'rtcOffset') {
            firstStarted.resolve();
            yield event;
            await releaseFirst.promise;
          } else {
            yield event;
          }
        }
      } finally {
        await stream.return(undefined);
        closed++;
      }
    });

    const kind = scenario === 'cancel and replace' ? 'primary' : 'federated';
    let firstLoad: Promise<void> | undefined;
    let nextLoad: Promise<void> | undefined;
    try {
      await act(async () => {
        firstLoad = firstLoader.loadFile(wallFile('first'), { kind, modelId: 'first' });
        await Promise.race([firstStarted.promise, firstLoad.then(() => assert.fail('first load ended before streaming'))]);
      });
      await act(async () => {
        if (kind === 'primary') {
          const cancel = selectLoadCanceller(useViewerStore.getState());
          assert.ok(cancel);
          cancel();
        }
        nextLoad = nextLoader.loadFile(wallFile('next'), { kind, modelId: 'next' });
        await Promise.race([nextInitialized.promise, nextLoad.then(() => assert.fail('next load ended before geometry init'))]);
        await setImmediate();
      });

      if (scenario === 'cancel while waiting') {
        await act(async () => {
          const cancel = selectLoadCanceller(useViewerStore.getState());
          assert.ok(cancel);
          cancel();
          await nextLoad;
        });
        assert.equal(closed, 0, 'cancelling a waiter settles before the active stream closes');
      }
      assert.equal(streamCalls, 1, 'only the active load may enter the WASM stream');
    } finally {
      releaseFirst.resolve();
      await act(async () => { await Promise.all([firstLoad, nextLoad]); });
    }

    const models = useViewerStore.getState().models;
    if (kind === 'federated') assert.ok(models.get('first')?.geometryResult?.meshes.length);
    else assert.equal(models.has('first'), false);
    if (scenario === 'cancel while waiting') {
      assert.equal(models.has('next'), false);
      await act(async () => { await nextLoader.loadFile(wallFile('after'), { kind, modelId: 'after' }); });
      assert.ok(useViewerStore.getState().models.get('after')?.geometryResult?.meshes.length);
    } else {
      assert.ok(models.get('next')?.geometryResult?.meshes.length, models.get('next')?.loadError ?? 'the next load must publish geometry');
      assert.equal(models.get('next')?.loadPath, 'wasm');
    }
    assert.equal(closed, 2, 'both streams that started were closed');
    assert.equal(selectLoadCanceller(useViewerStore.getState()), null);
  });
}

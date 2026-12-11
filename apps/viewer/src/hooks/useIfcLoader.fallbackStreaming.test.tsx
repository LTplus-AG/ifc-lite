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
import { useViewerStore } from '@/store';
import { selectLoadCanceller } from '@/store/slices/loadingSlice';
import { blankFile, hook, secondHook, skip } from '@/test/blank-ifc-loader-harness.js';
import { deferred, installFakeWorker } from '@/test/race.js';

function wallFile(id: string): File {
  const creator = new IfcCreator({ Name: id });
  const level = creator.addIfcBuildingStorey({ Name: 'Level', Elevation: 0 });
  creator.addIfcWall(level, { Start: [0, 0, 0], End: [3, 0, 0], Thickness: 0.2, Height: 3 });
  // Real STEP bytes over the adaptive fallback cutoff, below the cache tier.
  return new File([creator.toIfc().content, '\n'.repeat(2 * 1024 * 1024)], `${id}.ifc`);
}

it('#13015: cancelling a streamed IFC read skips the main-thread fallback parser', { skip, timeout: 10_000 }, async (t) => {
  assert.ok(hook);
  const loader = hook;
  t.mock.getter(window.location, 'search', () => '?perf.ooc=1&perf.globalInstancing=0&meshCache=0');
  t.mock.getter(navigator, 'hardwareConcurrency', () => 8);
  const worker = installFakeWorker();
  t.after(() => worker.restore());

  const file = blankFile('METRE');
  const bytes = await file.arrayBuffer();
  Object.defineProperty(file, 'size', { value: 200 * 1024 * 1024 });
  const readStarted = deferred();
  const read = deferred<ArrayBuffer>();
  t.mock.method(file, 'arrayBuffer', () => {
    readStarted.resolve();
    return read.promise;
  });

  const parser = t.mock.method(IfcParser.prototype, 'parseColumnar', async () => {
    throw new Error('cancelled source reached the parser');
  });
  const disposed = deferred();
  const dispose = GeometryProcessor.prototype.dispose;
  let processor: GeometryProcessor | undefined;
  t.mock.method(GeometryProcessor.prototype, 'dispose', function (this: GeometryProcessor) {
    dispose.call(this);
    if (this === processor) disposed.resolve();
  });
  t.mock.method(GeometryProcessor.prototype, 'processAdaptive', async function* (
    this: GeometryProcessor, ...[source, options]: Parameters<GeometryProcessor['processAdaptive']>
  ): AsyncGenerator<StreamingGeometryEvent> {
    assert.equal(options?.file, file, 'geometry must receive the File directly');
    assert.equal(source.byteLength, 0);
    processor = this;
    const origin = { x: 0, y: 0, z: 0 };
    const bounds = { min: origin, max: origin };
    yield { type: 'complete', totalMeshes: 0, coordinateInfo: {
      originalBounds: bounds, shiftedBounds: bounds, originShift: origin, hasLargeCoordinates: false,
    } };
  });

  let pending: Promise<void> | undefined;
  try {
    await act(async () => {
      pending = loader.loadFile(file, { kind: 'primary' });
      await Promise.race([readStarted.promise, pending.then(() => assert.fail('fallback never started reading'))]);
      assert.ok(processor, 'the read must start after File-backed geometry');
    });
    await act(async () => {
      const cancel = selectLoadCanceller(useViewerStore.getState());
      assert.ok(cancel);
      cancel();
      await pending;
      read.resolve(bytes);
      await disposed.promise;
    });
    assert.equal(parser.mock.callCount(), 0);
  } finally {
    await act(async () => {
      selectLoadCanceller(useViewerStore.getState())?.();
      read.resolve(bytes);
      await pending;
    });
  }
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
          if (first && event.type === 'start') {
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

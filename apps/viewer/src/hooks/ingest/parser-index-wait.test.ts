/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { act } from 'react';
import * as parserBrowser from '@ifc-lite/parser/browser';
import { startStepDataModelParse } from './stepDataModelParse.js';
import { createGeometryProcessorDisposer } from './geometryHandleDisposal.js';
import { createStreamingFileOocSession } from './streamingFileOoc.js';
import { createStepScanOutcome } from './stepScanOutcome.js';
import { toast } from '@/components/ui/toast';
import { blankFile, hook, skip } from '@/test/blank-ifc-loader-harness.js';
import { deferred } from '@/test/race.js';
import { GeometryProcessor, type StreamingGeometryEvent } from '@ifc-lite/geometry';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import { beginGeometryKernel } from './geometryEventSource.js';
import { setUpGeometryEngine } from './geometryEngineSetup.js';

const kernel = () => beginGeometryKernel(undefined, { kind: 'primary' }, () => {}, { hasSourceBytes: true });

it('uses the unwrapped STEP size for the parser worker promise (#16104)', async t => {
  for (const [name, value] of Object.entries({ Worker: class {}, navigator: { hardwareConcurrency: 4 } })) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (saved) Object.defineProperty(globalThis, name, saved);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  t.mock.method(GeometryProcessor.prototype, 'init', async () => {});
  const engine = await setUpGeometryEngine({
    targetKind: 'primary', fileSizeMB: 3, loadedBufferByteLength: 512,
    trace: NOOP_LOAD_TRACE, isStale: () => false, isCurrent: () => true, geometryKernel: kernel(),
    streamingFileOoc: false, loadTessellationTier: undefined, skipSmallCutsAtLoad: false, mergeLayersAtLoad: false,
    compactSizeForLoad: async () => undefined, onDisposer: handle => t.after(() => handle.release()), setStage: () => {},
  });
  assert.equal(engine?.willUseWorkerPool, false);
});

it('#16104 terminal handoff stops the parser waiting for a missing index', { timeout: 1500 }, async t => {
  const source = new SharedArrayBuffer(2 * 1024 * 1024);
  const metadataAbort = new AbortController();
  const geometryProcessor = new GeometryProcessor();
  const geometryHandle = createGeometryProcessorDisposer(() => geometryProcessor.dispose());
  const started = deferred<boolean | undefined>();
  const waiting = deferred<never>();
  const { WorkerParser } = parserBrowser;
  t.mock.method(WorkerParser.prototype, 'parseColumnar', (...[, options]: Parameters<InstanceType<typeof WorkerParser>['parseColumnar']>) => {
    started.resolve(options?.waitForEntityIndex);
    return waiting.promise;
  });
  const terminate = t.mock.method(WorkerParser.prototype, 'terminate', () => waiting.reject(new Error('stopped')));
  try {
    const { parserEntityIndexHandoff } = startStepDataModelParse({
      file: new File([], 'waiting.ifc'), target: { kind: 'primary' }, fileSizeMB: 2, trace: NOOP_LOAD_TRACE,
      isStale: () => false, metadataAbort, streamingFileOoc: false, oocSession: createStreamingFileOocSession(false),
      geometryKernel: kernel(), geometryProcessor, geometryHandle, parserBrowser, useParserWorker: true,
      loadedBufferByteLength: source.byteLength, willUseWorkerPool: true, sourceBuffer: () => source, sharedSource: () => source,
      scanOutcome: createStepScanOutcome('waiting.ifc'), modelCompletion: undefined, setIfcDataStore: () => {},
    });
    assert.equal(await started.promise, true);
    parserEntityIndexHandoff.release();
    assert.equal(terminate.mock.callCount(), 0);
    parserEntityIndexHandoff.release(true);
    assert.equal(terminate.mock.callCount(), 1);
  } finally {
    metadataAbort.abort();
    waiting.reject(metadataAbort.signal.reason);
    geometryHandle.release();
  }
});

it('#16104 aborts active metadata parsing after a stream failure', { skip, timeout: 5000 }, async t => {
  assert.ok(hook);
  const { WorkerParser } = parserBrowser;
  t.mock.method(WorkerParser, 'isSupported', () => true);
  const started = deferred<AbortSignal | undefined>();
  const waiting = deferred<never>();
  t.mock.method(WorkerParser.prototype, 'parseColumnar', (...[, options]: Parameters<InstanceType<typeof WorkerParser>['parseColumnar']>) => {
    started.resolve(options?.signal);
    options?.signal?.addEventListener('abort', () => waiting.reject(options.signal?.reason), { once: true });
    return waiting.promise;
  });
  const notices: string[] = [];
  t.mock.method(toast, 'error', (message: string) => { notices.push(message); });
  let cancelledAtStreamClose: boolean | undefined;
  t.mock.method(GeometryProcessor.prototype, 'processAdaptive', async function* (
    ...[, options]: Parameters<GeometryProcessor['processAdaptive']>
  ): AsyncGenerator<StreamingGeometryEvent> {
    const parserSignal = await started.promise;
    // Later teardown can also abort metadata. It must already be stopped
    // when the failed geometry iterator is closed, before parser fallback.
    options?.signal?.addEventListener('abort', () => { cancelledAtStreamClose = parserSignal?.aborted; }, { once: true });
    yield { type: 'unitRefused', partial: true };
    throw new Error('interrupted geometry');
  });
  try {
    await act(async () => hook?.loadFile(blankFile('METRE'), { kind: 'primary' }));
    assert.equal(cancelledAtStreamClose, true);
    assert.equal(notices.filter(line => line.includes('Other projects can still be displayed')).length, 1);
  } finally {
    waiting.reject(new Error('test ended'));
  }
});

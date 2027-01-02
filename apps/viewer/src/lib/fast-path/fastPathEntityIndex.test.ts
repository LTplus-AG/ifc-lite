/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The small-file fast path has built the file's entity index before the load
 * starts its parse, so the parser must get it instead of scanning again. When
 * there is no usable index the parse must start at once, without waiting.
 *
 * Runs the real runtime, claim, parse start and `WorkerParser`; only the two
 * worker threads and the timers are stand-ins.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GeometryProcessor } from '@ifc-lite/geometry';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import * as parserBrowser from '@ifc-lite/parser/browser';
import { setFastGeometryClaimer } from '@/hooks/ingest/fastPath';
import { createGeometryProcessorDisposer } from '@/hooks/ingest/geometryHandleDisposal';
import { beginGeometryKernel } from '@/hooks/ingest/geometryEventSource';
import type { PickStarter } from '@/hooks/ingest/pickStart';
import { startStepDataModelParse } from '@/hooks/ingest/stepDataModelParse';
import { createStepScanOutcome } from '@/hooks/ingest/stepScanOutcome';
import { createStreamingFileOocSession } from '@/hooks/ingest/streamingFileOoc';
import { createFastPathRuntime, FAST_RUN_FIRST_EVENT_MS, type FastPathDeps, type FastPathRuntime } from './fastPathRuntime.js';

interface Posted { type?: string; waitForEntityIndex?: boolean; [key: string]: unknown }

class WorkerStub {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  readonly posted: Posted[] = [];
  terminated = false;
  postMessage(message: Posted): void { this.posted.push(message); }
  terminate(): void { this.terminated = true; }
  emit(data: unknown): void { this.onmessage?.({ data } as MessageEvent); }
}

const TEXT = 'ISO-10303-21;';
const INDEX = {
  ids: Uint32Array.from([1, 7]), starts: Uint32Array.from([10, 40]), lengths: Uint32Array.from([20, 30]),
  oversizedIdCount: 3, malformedRecordCount: 1, typeIndices: Uint16Array.from([0, 1]), typeStrings: ['IFCWALL', 'IFCSLAB'],
};
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('entity index of a fast-path run', () => {
  let parserWorkers: WorkerStub[] = [];
  let savedWorker: unknown;
  let runtime: FastPathRuntime | null = null;
  let load = new AbortController();

  beforeEach(() => {
    parserWorkers = [];
    load = new AbortController();
    savedWorker = Reflect.get(globalThis, 'Worker');
    Reflect.set(globalThis, 'Worker', class extends WorkerStub {
      constructor() { super(); parserWorkers.push(this); }
    });
  });

  afterEach(async () => {
    load.abort();
    await tick();
    runtime?.stop();
    runtime = null;
    Reflect.set(globalThis, 'Worker', savedWorker);
  });

  /** A picked file whose fast run is under way, and the start of the load that will claim it. */
  async function pick() {
    const file = new File([TEXT], 'small.ifc');
    const geometry = new WorkerStub();
    const timers: Array<{ fn: () => void; ms: number }> = [];
    const processor = new GeometryProcessor();
    const starters: PickStarter[] = [];
    const deps: FastPathDeps = {
      allowed: () => true,
      parts: { parser: false, geometry: true },
      whenIdle: (run) => { run(); return () => {}; },
      isLoading: () => false,
      subscribeLoading: () => () => {},
      isHidden: () => false,
      onVisibilityChange: () => () => {},
      onInput: () => () => {},
      setTimer: (fn, ms) => timers.push({ fn, ms }),
      clearTimer: () => {},
      compileModule: async () => new WebAssembly.Module(Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0])),
      warmSamples: async () => [],
      spawnGeometryWorker: () => geometry as unknown as Worker,
      parser: { prepare: async () => false, has: () => false, warming: () => false, release: () => {} },
      settingsAtPick: () => processor.meshingSettings(),
      workerCountOverride: () => undefined,
      registerPickStarter: (next) => { starters.push(next); return () => {}; },
      setClaimer: setFastGeometryClaimer,
    };
    runtime = createFastPathRuntime(deps);
    await tick();
    geometry.emit({ type: 'ready' });
    await tick();
    const kernel = beginGeometryKernel(undefined, { kind: 'primary' }, () => {}, { hasSourceBytes: false });
    starters[0]?.({ file, target: { kind: 'primary' }, kernel, retry: false, isCurrent: () => true });
    assert.equal(geometry.posted.at(-1)?.type, 'run', 'precondition: the pick started a fast run');

    const startLoad = () => {
      const source = new SharedArrayBuffer(file.size);
      new Uint8Array(source).set(new TextEncoder().encode(TEXT));
      return startStepDataModelParse({
        file, target: { kind: 'primary' }, fileSizeMB: 3, trace: NOOP_LOAD_TRACE, isStale: () => false, metadataAbort: load,
        streamingFileOoc: false, oocSession: createStreamingFileOocSession(false), geometryKernel: kernel, geometryProcessor: processor,
        geometryHandle: createGeometryProcessorDisposer(() => {}), parserBrowser, useParserWorker: true,
        loadedBufferByteLength: file.size, willUseWorkerPool: true, sourceBuffer: () => source, sharedSource: () => source,
        scanOutcome: createStepScanOutcome(file.name), modelCompletion: undefined, setIfcDataStore: () => {},
      });
    };
    const firstEventTimeout = () => timers.find((timer) => timer.ms === FAST_RUN_FIRST_EVENT_MS)?.fn();
    return { geometry, startLoad, firstEventTimeout };
  }

  /** What the parser worker was sent, in order. */
  async function parserMessages(): Promise<Posted[]> {
    await tick();
    assert.equal(parserWorkers.length, 1, 'the parse started');
    return parserWorkers[0].posted.filter(({ type }) => type === 'set-entity-index' || type === 'parse');
  }

  async function assertParserScansAtOnce(): Promise<void> {
    const messages = await parserMessages();
    assert.deepEqual(messages.map(({ type }) => type), ['parse'], 'no index is handed over');
    assert.equal(messages[0].waitForEntityIndex, false, 'and the parser is not told to wait for one');
  }

  it('reaches the parser ahead of its parse, with the refusal counts and types', async () => {
    const { geometry, startLoad } = await pick();
    geometry.emit({ type: 'entity-index', index: INDEX });

    assert.ok(startLoad().fastRun, 'precondition: the load claimed the run');

    const messages = await parserMessages();
    assert.deepEqual(messages.map(({ type }) => type), ['set-entity-index', 'parse']);
    assert.deepEqual(messages[0], { type: 'set-entity-index', ...INDEX });
    assert.equal(messages[1].waitForEntityIndex, false);
  });

  it('is still used after the run has ended normally', async () => {
    const { geometry, startLoad } = await pick();
    geometry.emit({ type: 'entity-index', index: INDEX });
    geometry.emit({ type: 'end' });

    startLoad();

    assert.deepEqual((await parserMessages()).map(({ type }) => type), ['set-entity-index', 'parse']);
  });

  it('is not waited for when the run has not built it yet', async () => {
    const { geometry, startLoad } = await pick();
    startLoad();
    await assertParserScansAtOnce();

    geometry.emit({ type: 'entity-index', index: INDEX });
    await assertParserScansAtOnce();
  });

  it('is dropped when the run fails before the claim', async () => {
    const { geometry, startLoad } = await pick();
    geometry.emit({ type: 'entity-index', index: INDEX });
    geometry.emit({ type: 'error', message: 'engine trap' });
    startLoad();
    await assertParserScansAtOnce();
  });

  it('is dropped when the run fails between the claim and the parse', async () => {
    const { geometry, startLoad } = await pick();
    geometry.emit({ type: 'entity-index', index: INDEX });
    startLoad();
    geometry.emit({ type: 'error', message: 'engine trap' });
    await assertParserScansAtOnce();
  });

  it('is dropped when the run is cancelled', async () => {
    const { geometry, startLoad } = await pick();
    geometry.emit({ type: 'entity-index', index: INDEX });
    startLoad().fastRun?.cancel();
    await assertParserScansAtOnce();
  });

  it('is dropped when the run sends no geometry event in time', async () => {
    const { geometry, startLoad, firstEventTimeout } = await pick();
    geometry.emit({ type: 'entity-index', index: INDEX });
    firstEventTimeout();
    assert.equal(geometry.terminated, true, 'precondition: the run timed out');
    startLoad();
    await assertParserScansAtOnce();
  });

  it('is ignored when it lists no record', async () => {
    const { geometry, startLoad } = await pick();
    const none = new Uint32Array(0);
    geometry.emit({ type: 'entity-index', index: { ids: none, starts: none, lengths: none } });
    startLoad();
    await assertParserScansAtOnce();
  });
});

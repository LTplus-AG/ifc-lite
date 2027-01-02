/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The fast-path worker's own side: the pool's entity index leaves it as one message, or not at all. */

import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GeometryProcessor } from '@ifc-lite/geometry';

const COLUMNS = [Uint32Array.from([1]), Uint32Array.from([10]), Uint32Array.from([20])] as const;
const TYPES = Uint16Array.from([0]);
const FILE = new Blob(['ISO-10303-21;']);
const WASM_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  '..', '..', '..', '..', 'packages', 'wasm', 'pkg', 'ifc-lite_bg.wasm',
);

interface Scope { onmessage: ((event: { data: unknown }) => Promise<void>) | null; postMessage(message: unknown): void }

describe('fast-geometry.worker entity index', () => {
  const previousSelf = Object.getOwnPropertyDescriptor(globalThis, 'self');
  let posted: Array<{ type?: string }> = [];
  const scope: Scope = { onmessage: null, postMessage: (message) => { posted.push(message as { type?: string }); } };
  const settings = new GeometryProcessor().meshingSettings();
  const run = () => scope.onmessage?.({ data: { type: 'run', file: FILE, settings } });

  before(async () => {
    Object.defineProperty(globalThis, 'self', { value: scope, configurable: true, writable: true });
    await import('./fast-geometry.worker.js');
  });
  after(() => {
    if (previousSelf) Object.defineProperty(globalThis, 'self', previousSelf);
    else Reflect.deleteProperty(globalThis, 'self');
  });
  beforeEach(() => { posted = []; });

  it('posts the index with every field before the geometry that follows it', async (t) => {
    t.mock.method(GeometryProcessor.prototype, 'init', async () => {});
    t.mock.method(GeometryProcessor.prototype, 'enableGeometryHashes', () => {});
    t.mock.method(GeometryProcessor.prototype, 'processAdaptive', async function* (
      ...[, options]: Parameters<GeometryProcessor['processAdaptive']>
    ) {
      options?.onEntityIndex?.(...COLUMNS, 3, 1, TYPES, ['IFCWALL']);
      yield { type: 'model-open' as const, modelID: 0 };
    });

    await run();

    assert.deepEqual(posted, [
      { type: 'entity-index', index: {
        ids: COLUMNS[0], starts: COLUMNS[1], lengths: COLUMNS[2], oversizedIdCount: 3, malformedRecordCount: 1, typeIndices: TYPES, typeStrings: ['IFCWALL'],
      } },
      { type: 'event', event: { type: 'model-open', modelID: 0 } },
      { type: 'end' },
    ]);
  });

  it('posts no index once the run is cancelled', async (t) => {
    t.mock.method(GeometryProcessor.prototype, 'init', async () => {});
    t.mock.method(GeometryProcessor.prototype, 'enableGeometryHashes', () => {});
    t.mock.method(GeometryProcessor.prototype, 'processAdaptive', async function* (
      ...[, options]: Parameters<GeometryProcessor['processAdaptive']>
    ) {
      await scope.onmessage?.({ data: { type: 'cancel' } });
      options?.onEntityIndex?.(...COLUMNS);
      yield { type: 'model-open' as const, modelID: 0 };
    });

    await run();

    assert.deepEqual(posted, []);
  });

  it('reuses the supplied prewarm wasmModule without re-fetching or re-compiling, and preserves cancellation', async (t) => {
    if (!existsSync(WASM_PATH)) {
      t.skip('wasm bundle not built — run `bash scripts/build-wasm.sh` first');
      return;
    }
    const wasmModule = new WebAssembly.Module(readFileSync(WASM_PATH));
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls++;
      throw new Error('unexpected fetch during prewarm');
    }) as typeof fetch;
    t.after(() => { globalThis.fetch = originalFetch; });

    const seenWorkerWasm: unknown[] = [];
    let cancelDuringRun = false;
    let cancelSignalAborted = false;
    t.mock.method(GeometryProcessor.prototype, 'init', async () => {});
    t.mock.method(GeometryProcessor.prototype, 'enableGeometryHashes', () => {});
    t.mock.method(GeometryProcessor.prototype, 'processAdaptive', async function* (
      this: GeometryProcessor,
      ...[, options]: Parameters<GeometryProcessor['processAdaptive']>
    ) {
      const workerOptions = Reflect.get(this, 'workerOptions') as { workerWasm?: unknown } | undefined;
      seenWorkerWasm.push(workerOptions?.workerWasm);
      if (cancelDuringRun) {
        await scope.onmessage?.({ data: { type: 'cancel' } });
        cancelSignalAborted = Boolean(options?.signal?.aborted);
        options?.onEntityIndex?.(...COLUMNS);
        yield { type: 'model-open' as const, modelID: 0 };
        return;
      }
      if (options?.signal?.aborted) return;
      yield { type: 'model-open' as const, modelID: 0 };
    });

    await scope.onmessage?.({
      data: { type: 'prewarm', wasmModule, warmBytes: [new TextEncoder().encode('ISO-10303-21;')], settings },
    });

    assert.equal(fetchCalls, 0, 'prewarm must not re-fetch wasm when wasmModule is supplied');
    assert.equal(posted.length, 1);
    assert.equal(posted[0]?.type, 'ready');
    assert.equal(seenWorkerWasm[0], wasmModule, 'warm-up forwards prewarmed wasmModule as workerWasm');

    // Subsequent run reuses the same prewarmed wasmModule.
    posted = [];
    await run();
    assert.equal(fetchCalls, 0);
    assert.equal(seenWorkerWasm[1], wasmModule, 'run forwards prewarmed wasmModule as workerWasm');
    assert.equal(posted.at(-1)?.type, 'end');

    // Cancellation on the prewarmed path aborts the run signal and posts nothing.
    posted = [];
    cancelDuringRun = true;
    await run();
    assert.equal(fetchCalls, 0);
    assert.equal(seenWorkerWasm[2], wasmModule, 'cancelled run still forwards prewarmed wasmModule as workerWasm');
    assert.equal(cancelSignalAborted, true, 'cancel aborts the prewarmed run AbortSignal');
    assert.deepEqual(posted, [], 'cancelled prewarmed run posts no index, event, or end');
  });
});

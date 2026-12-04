/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A geometry-stream failure is terminal for the model (#6721 review): the
 * inner geometry catch used to show the error but leave the model in
 * 'streaming-geometry', so it read as still loading and a later
 * stale-deployment reload resumed a load that had failed for its own reasons.
 * Driven through the real loadFile, parser and wasm engine; only the geometry
 * stream is made to throw.
 */
import { describe, it, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { GeometryProcessor, getGeometryStreamWatchdogMs } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { posthog } from '@/lib/analytics';
import { hook, skip, blankFile } from '@/test/blank-ifc-loader-harness.js';
import { __resetStaleDeploymentForTests } from '@/lib/stale-deployment';
import { markLocalModelFiles, resumableFiles } from '@/lib/reload-resume';

function failGeometryWith(error: Error): void {
  // An async iterable whose first pull rejects: the stream fails before any batch.
  mock.method(GeometryProcessor.prototype, 'processAdaptive', () => ({
    [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(error), return: async () => ({ done: true, value: undefined }) }),
  }));
}

afterEach(() => {
  mock.restoreAll();
  __resetStaleDeploymentForTests();
});

describe('geometry-stream failure leaves the model in a terminal state', () => {
  it('a non-stale geometry failure leaves no model row, so a stale reload does not resume it', { skip }, async () => {
    assert.ok(hook);
    failGeometryWith(new Error('geometry kernel exploded on element 42'));
    const file = blankFile('METRE');
    markLocalModelFiles([file]);
    const modelId = crypto.randomUUID();
    await act(async () => hook!.loadFile(file, { kind: 'primary', modelId }));

    // Nothing was published, so the failed placeholder is dropped rather than left
    // in streaming-geometry or as an empty error row; the error card keeps the reason.
    assert.equal(useViewerStore.getState().models.has(modelId), false);
    assert.match(useViewerStore.getState().error ?? '', /exploded/);
    assert.equal(useViewerStore.getState().loading, false);
    assert.deepEqual(resumableFiles(useViewerStore.getState().models.values()), []);
  });

  it('still resumes a model whose geometry stream died of the stale deployment', { skip }, async () => {
    assert.ok(hook);
    failGeometryWith(new Error('Geometry worker failed: worker script failed to load (possibly a stale deployment)'));
    const file = blankFile('METRE');
    markLocalModelFiles([file]);
    const modelId = crypto.randomUUID();
    await act(async () => hook!.loadFile(file, { kind: 'primary', modelId }));

    assert.equal(useViewerStore.getState().models.get(modelId)?.loadState, 'error');
    assert.equal(useViewerStore.getState().error, null, 'the reload notice, not a generic error');
    assert.deepEqual(resumableFiles(useViewerStore.getState().models.values()).map((f) => f.name), [file.name]);
  });

  it('reports phase and file size on the first stalled attempt, the one that triggers the retry', { skip }, async () => {
    assert.ok(hook);
    failGeometryWith(new Error('Geometry stream stalled after 40000ms. Last rendered meshes: 165.'));
    const capture = mock.method(posthog, 'captureException', () => undefined);

    await act(async () => hook!.loadFile(blankFile('METRE'), { kind: 'primary', modelId: crypto.randomUUID() }));

    const first = capture.mock.calls.map((call) => call.arguments[1] as Record<string, unknown>)
      .find((props) => props?.resource_retry !== undefined);
    assert.ok(first, 'the stall took the lower-detail retry path');
    assert.equal(typeof first.file_size_mb, 'number');
    assert.ok('stall_phase' in first);
    assert.equal(first.was_hidden, false);
  });

  it('aborts the geometry stream before asking its iterator to return (#4884)', { skip }, async () => {
    assert.ok(hook);
    const abortStates: boolean[] = [];
    mock.method(GeometryProcessor.prototype, 'processAdaptive', (
      _bytes: Uint8Array, options?: Parameters<GeometryProcessor['processAdaptive']>[1],
    ) => ({
      [Symbol.asyncIterator]: () => ({
        next: () => Promise.reject(new Error('geometry kernel exploded on element 8')),
        return: async () => {
          abortStates.push(options?.signal?.aborted === true);
          return { done: true, value: undefined };
        },
      }),
    }));

    await act(async () => hook!.loadFile(blankFile('METRE'), { kind: 'primary' }));

    assert.deepEqual(abortStates, [true], 'iterator cleanup must follow abort');
  });

  it('disarms the stall watchdog when the stream fails outright', { skip }, async () => {
    // A rejected pull used to skip the clearTimeout after the race, leaving
    // the watchdog armed for its whole window after the load had already
    // failed (it kept every test process here alive for ~30 s).
    assert.ok(hook);
    failGeometryWith(new Error('geometry kernel exploded on element 7'));
    const minWatchdogMs = getGeometryStreamWatchdogMs({ desktopStableWasm: false, batchCount: 0, fileSizeMB: 0 });
    const armed = new Map<unknown, number>();
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    mock.method(globalThis, 'setTimeout', (callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      const handle: unknown = realSetTimeout(() => { armed.delete(handle); callback(...args); }, ms);
      if ((ms ?? 0) >= minWatchdogMs) armed.set(handle, ms ?? 0);
      return handle;
    });
    mock.method(globalThis, 'clearTimeout', (handle: Parameters<typeof clearTimeout>[0]) => {
      armed.delete(handle);
      realClearTimeout(handle);
    });

    const modelId = crypto.randomUUID();
    await act(async () => hook!.loadFile(blankFile('METRE'), { kind: 'primary', modelId }));

    assert.equal(useViewerStore.getState().models.has(modelId), false);
    assert.deepEqual([...armed.values()], [], 'a stall watchdog is still armed after the stream failed');
  });
});

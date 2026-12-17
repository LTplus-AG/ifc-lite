/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A load cancelled as its local cache lookup misses must stay cancelled. The
 * lookup (`ingest/localCacheLoad.ts`, split out of `useIfcLoader.ts` in #13379)
 * marks `cache.miss` and then resolves, so the WASM path resumes a microtask
 * later; a Cancel in between used to repaint "Starting geometry streaming" over
 * the cleared progress. 128 leading spaces make the format `unknown`, so no
 * IFC-only admission await stands between the miss and the progress write.
 */
import 'fake-indexeddb/auto';
import '@/test/setup-dom.js';
import { it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { GeometryProcessor, type StreamingGeometryEvent } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { loadTracer } from '@/lib/perf/loadTrace';
import { CACHE_SIZE_THRESHOLD } from '@/utils/ifcConfig.js';
import { hook, skip, blankFile } from '@/test/blank-ifc-loader-harness.js';

it('#13379 a Cancel as the cache lookup misses leaves no progress and starts no stream', { skip }, async () => {
  assert.ok(hook);
  const bytes = new Uint8Array(CACHE_SIZE_THRESHOLD).fill(0x20); // the smallest cache-eligible size
  bytes.set(new Uint8Array(await blankFile('METRE').arrayBuffer()), 128);
  let cancels = 0, streams = 0;
  const startLoad = loadTracer.startLoad.bind(loadTracer);
  mock.method(loadTracer, 'startLoad', (...args: Parameters<typeof startLoad>) => {
    const trace = startLoad(...args), milestone = trace.milestone.bind(trace);
    mock.method(trace, 'milestone', (...mark: Parameters<typeof milestone>) => {
      const at = milestone(...mark);
      const cancel = mark[0] === 'cache.miss' ? useViewerStore.getState().activeLoadCanceller : null;
      // Cancel once the cache lookup has resolved, in the await gap before its caller resumes.
      if (cancel) queueMicrotask(() => { cancels++; cancel(); });
      return at;
    });
    return trace;
  });
  mock.method(GeometryProcessor.prototype, 'processAdaptive', async function* (): AsyncGenerator<StreamingGeometryEvent> {
    streams++;
    yield { type: 'start', totalEstimate: 0 };
  });
  await act(async () => hook?.loadFile(new File([bytes], 'padded-blank.ifc'), { kind: 'primary' }));
  assert.equal(cancels, 1, 'the Cancel must land at the cache miss');
  assert.equal(useViewerStore.getState().progress, null, 'a cancelled load must not repaint its progress');
  assert.equal(streams, 0, 'a cancelled load must not start its geometry stream');
});

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A load cancelled in the last synchronous step of its geometry engine setup
 * must not go on to parse. The engine setup (`ingest/geometryEngineSetup.ts`,
 * split out of `useIfcLoader.ts` in #13379) checks staleness and then resolves,
 * so the caller resumes a microtask later; a Cancel in between used to reach
 * `processAdaptive` and the stream state that clears the active geometry.
 */
import '@/test/setup-dom.js';
import { it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { GeometryProcessor, type StreamingGeometryEvent } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { hook, skip, blankFile } from '@/test/blank-ifc-loader-harness.js';

it('#13379 a Cancel as the engine setup resolves stops the load before it parses', { skip }, async () => {
  assert.ok(hook);
  let cancels = 0, streams = 0;
  const enableGeometryHashes = GeometryProcessor.prototype.enableGeometryHashes;
  mock.method(GeometryProcessor.prototype, 'enableGeometryHashes', function (this: GeometryProcessor) {
    enableGeometryHashes.call(this);
    const cancel = useViewerStore.getState().activeLoadCanceller;
    if (cancel) { cancels++; cancel(); }
  });
  mock.method(GeometryProcessor.prototype, 'processAdaptive', async function* (): AsyncGenerator<StreamingGeometryEvent> {
    streams++;
    yield { type: 'start', totalEstimate: 0 };
  });
  await act(async () => hook?.loadFile(blankFile('METRE'), { kind: 'primary' }));
  assert.equal(cancels, 1, 'the Cancel must land inside the engine setup');
  assert.equal(streams, 0, 'a cancelled load must not start its geometry stream');
});

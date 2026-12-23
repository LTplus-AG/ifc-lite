/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { GeometryResult } from '@ifc-lite/geometry';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import { createModelFinalizer, type FinalizePatch, type ModelFinalizerContext } from './modelFinalize.js';

const zero = { x: 0, y: 0, z: 0 };
const box = { min: zero, max: zero };

const emptyGeometry = (): GeometryResult => ({
  meshes: [], totalVertices: 0, totalTriangles: 0,
  coordinateInfo: { originShift: zero, originalBounds: box, shiftedBounds: box, hasLargeCoordinates: false },
});

/** Finalizes a primary model with `patch`, logging what it registers and publishes. */
async function finalize(patch: FinalizePatch, geometry = emptyGeometry()) {
  const log: string[] = [];
  const activity = { published: false } as ModelFinalizerContext['activity'];
  await createModelFinalizer({
    modelId: 'm', fileName: 'm.ifc', target: { kind: 'primary' }, file: undefined, processedModel: undefined, options: undefined,
    trace: NOOP_LOAD_TRACE, activity, isStale: () => false, isCurrent: () => true, refusedBesideStreamed: () => false, setProgress() {},
    registerModelOffset: (_id, max) => { log.push(`offset ${max}`); return 0; },
    updateModel: () => { log.push('model'); },
    live: {
      placementIdentity: Promise.resolve(undefined), modelSourceIdentity: '', loadedBufferByteLength: 0, loadDiagnostics: null, format: 'ifc',
      omittedTypeRecords: undefined, shardGeneration: { epoch: 0 } as never, gpuParamGen: 0, gpuParamModelGen: 0, modelCompletion: undefined,
    },
  })(null, geometry, 'IFC4', patch);
  return { log, published: activity.published };
}

it('#12980 a caller wraps the registry publication, so its own writes share one store flush', async () => {
  let wrapped: string[] = [];
  const { log, published } = await finalize({ publishWith: (publish) => { wrapped = ['before']; publish(); wrapped.push('after'); } });
  assert.deepEqual(log, ['offset 0', 'model']);
  assert.deepEqual(wrapped, ['before', 'after']);
  assert.equal(published, true);
});

it('a caller whose model is gone when its turn comes takes no ids and publishes nothing', async () => {
  const publishWith = () => assert.fail('nothing may be published');
  assert.deepEqual(await finalize({ publishIf: () => false, publishWith }), { log: [], published: false });
  assert.deepEqual((await finalize({ publishIf: () => true })).log, ['offset 0', 'model']);
});

it('#12980 a stored highest express id registers the model without reading its per-occurrence boxes', async () => {
  const geometry = Object.defineProperty(emptyGeometry(), 'instancedGeometryAabbs', { get: () => assert.fail('built a box per occurrence') });
  assert.deepEqual((await finalize({ maxExpressId: 42 }, geometry)).log, ['offset 42', 'model']);
});

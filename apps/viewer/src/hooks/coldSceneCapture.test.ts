/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SceneContents } from '@ifc-lite/renderer';
import { snapshotKey, snapshotsEnabled } from './coldSceneCapture.js';
import { writeOpfsColdSnapshot } from './opfsSnapshotWrite.js';
import { useViewerStore } from '../store/index.js';
import { __resetAfterLoadIdleForTests } from '../lib/perf/afterLoadIdle.js';
import { immediateIdle, restoreIdle, snapshotTrace } from '../test/scene-snapshot-fixture.js';
import { fixtureModel, fixtureModels } from '../test/store-fixture.js';

describe('coldSceneCapture', () => {
  it('derives the all-meshes snapshot key from sceneSnapshotPolicy', () => {
    const stubScene = { sceneSnapshotPolicy: () => '5|28|q|lod500|40' } as unknown as SceneContents;
    assert.strictEqual(snapshotKey(stubScene), '5|28|q|lod500|40~all-meshes');
  });

  it('defaults scene snapshot capture on when no perf flag disables it', () => {
    assert.strictEqual(snapshotsEnabled(), true);
  });
});

it('#12979 distinguishes an OPFS writer failure from a model removed before the write', async t => {
  t.mock.method(console, 'warn', () => {});
  immediateIdle();
  t.after(() => {
    restoreIdle();
    __resetAfterLoadIdleForTests();
    useViewerStore.setState(fixtureModels());
  });

  const model = fixtureModel('opfs-writer');
  const dataStore = model.ifcDataStore;
  assert.ok(dataStore);
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
  const { trace, outcomes } = snapshotTrace();
  const params: Parameters<typeof writeOpfsColdSnapshot>[0] = {
    captured: {
      key: 'snapshot', sources: [],
      snapshot: { policy: 'policy', pieceCount: 0, paged: new Uint32Array(), nextSplitId: 0, batches: [], sharedFrameOrigins: [], activeBuckets: [] },
      fit: { fitBounds: bounds, sceneBounds: bounds, orbitAnchorBounds: null },
      policyNow: () => { throw new Error('capture validation failed after scheduling'); },
      changedSince: () => null, loadFailed: () => false,
    },
    cacheKey: 'cache', sampledFingerprint: 'fingerprint', file: new File([], 'test.ifc'), headBuf: new ArrayBuffer(0),
    modelId: model.id, dataStore, allMeshes: [], totalVertices: 0, totalTriangles: 0, maxExpressId: 0, instancedShards: [],
    instancedEvidence: {},
    coordinateInfo: { originalBounds: bounds, shiftedBounds: bounds, originShift: bounds.min, hasLargeCoordinates: false },
    placementIdentity: Promise.resolve(undefined), mergeLayers: false, skipSmallCuts: false, tessellationTier: undefined,
    compact: false, isStale: () => false, trace,
  };
  useViewerStore.setState(fixtureModels({ ...model, loadState: 'complete' }));
  assert.equal(await writeOpfsColdSnapshot(params), 'failed');
  assert.equal(useViewerStore.getState().models.get(model.id)?.ifcDataStore, dataStore);

  useViewerStore.setState(fixtureModels({ ...model, loadState: 'streaming-geometry' }));
  const pending = writeOpfsColdSnapshot(params);
  useViewerStore.setState(fixtureModels());
  assert.equal(await pending, 'abandoned');
  assert.deepEqual(outcomes(), ['failed', 'abandoned:model-removed']);
});

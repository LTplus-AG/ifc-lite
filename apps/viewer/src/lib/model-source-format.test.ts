/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #12221: what a model is called, decided once for every surface that names it. */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import { useViewerStore } from '@/store';
import type { FederatedModel } from '@/store/types';
import { modelKindLabelKey, modelSource, modelSourceTag } from './model-source-format.js';

it('names a model by its source, never by the IFC4 placeholder', () => {
  const key = (model: Parameters<typeof modelSource>[0]) => modelKindLabelKey(modelSource(model));
  assert.equal(key({ schemaVersion: 'IFC4', loadFormat: 'glb', loadState: 'complete' }), 'properties.modelMetadata.sourceModel');
  assert.equal(key({ schemaVersion: 'IFC4', loadFormat: '3dm', loadState: 'complete' }), 'properties.modelMetadata.sourceModel');
  assert.equal(key({ schemaVersion: 'IFC2X3', loadFormat: 'ifc', loadState: 'complete' }), 'properties.modelMetadata.ifcModel');
  assert.equal(key({ schemaVersion: 'IFC4' }), 'properties.modelMetadata.ifcModel', 'a record from before loadFormat existed');
  assert.equal(key({ schemaVersion: 'IFC4', loadState: 'streaming-geometry' }), 'properties.modelMetadata.loadingModel');
  assert.equal(key({ schemaVersion: 'IFC4', loadState: 'error' }), 'properties.modelMetadata.unknownModel');
  // CodeRabbit on #12221: a capture's loadFormat is 'unknown' until its fingerprint is read.
  const capture = { schemaVersion: 'IFC4', loadFormat: 'unknown', loadState: 'complete' as const, gaussianSplat: { format: 'gaussian-ply' } };
  assert.equal(key(capture), 'properties.modelMetadata.sourceModel');
  assert.deepEqual(modelSource(capture), { kind: 'source', format: 'GAUSSIAN-PLY' });
});

// Claude review on #12221: the loader's generic format 'unknown' is a sentinel, like no format at all.
it('a model registered with the sentinel format is loading, not IFC4, until it completes', () => {
  const key = (model: Parameters<typeof modelSource>[0]) => modelKindLabelKey(modelSource(model));
  const store = useViewerStore.getState();
  store.clearAllModels();
  try {
  // A capture registered mid-load with the sentinel and no capture record yet.
  store.addModel({ id: 'capture', name: 'scan.ply', schemaVersion: 'IFC4', loadFormat: 'unknown', loadState: 'streaming-geometry',
    visible: true, collapsed: false, loadedAt: 1, idOffset: 0, maxExpressId: 0, ifcDataStore: null, geometryResult: null } as unknown as FederatedModel);
  const registered = useViewerStore.getState().models.get('capture')!;
  assert.deepEqual(modelSource(registered), { kind: 'unknown', loading: true });
  assert.equal(modelSourceTag(registered), null, 'no IFC4 tag while it loads');
  store.updateModel('capture', { gaussianSplat: { format: 'gaussian-ply' } } as unknown as Partial<FederatedModel>);
  assert.equal(modelSourceTag(useViewerStore.getState().models.get('capture')!), 'GAUSSIAN-PLY', 'its record names it once there');
  } finally { store.clearAllModels(); }
  assert.equal(key({ schemaVersion: 'IFC4', loadFormat: 'unknown', loadState: 'error' }), 'properties.modelMetadata.unknownModel');
  assert.equal(key({ schemaVersion: 'IFC2X3', loadFormat: 'unknown', loadState: 'complete' }), 'properties.modelMetadata.ifcModel',
    'a server or processed IFC that completed under the generic format');
});

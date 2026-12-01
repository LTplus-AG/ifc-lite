/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #12221: what a model is called, decided once for every surface that names it. */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import { modelKindLabelKey, modelSource } from './model-source-format.js';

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

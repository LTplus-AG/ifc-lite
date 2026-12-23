/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14787: an agent that turns a reopened model gets its answer when the model has turned, or a refusal that changed nothing. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import { createBimContext } from '@ifc-lite/sdk';
import { subscribeModelRotationSync } from '@/components/viewer/useModelRotationSync';
import { keepsFlatMeshesStored } from '@/lib/geometry-backing/stored-flat-meshes';
import { emptyPlacementState, placementFor } from '@/lib/model-placement/state';
import { LocalBackend } from '@/sdk/local-backend';
import { useViewerStore } from '@/store';
import { modelNamed, turnInstancedShapes } from '@/test/reopened-model-control';
import { disk, firstOpening, installBrowser, MODEL, reopen, restoreBrowser } from '@/test/reopened-model-fixture';
import { dispatchMainViewerTool } from '../main-viewer-dispatch';
import { createMainViewerToolHost } from '../main-viewer-host';

let unsubscribe = () => {};
before(() => { installBrowser(); unsubscribe = subscribeModelRotationSync(); });
after(() => { unsubscribe(); restoreBrowser(); });

const turn = async () => {
  const host = createMainViewerToolHost(useViewerStore, createBimContext({ backend: new LocalBackend(useViewerStore) }));
  return dispatchMainViewerTool(host, 'viewer_operation_execute', { model_id: MODEL, operation_id: 'placement.rotation',
    input: { angle: 1, pivot: [4, 0, 0], placement_revision: useViewerStore.getState().modelPlacement.revision } }, { canEdit: () => true });
};
const heading = () => placementFor(useViewerStore.getState().modelPlacement, MODEL).rotation.angle;

it('#14787 placement.rotation answers once the reopened model has turned, and refuses with nothing changed when it cannot be read', async () => {
  await firstOpening();
  const cpu = disk.files.get('cpu.bin');
  assert.ok(cpu);
  disk.files.set('cpu.bin', new ArrayBuffer(64));
  await reopen();
  turnInstancedShapes();
  useViewerStore.setState({ modelPlacement: emptyPlacementState(), editEnabled: true });
  const refused = await turn();
  assert.equal(refused.isError, true);
  assert.match(refused.text, /“house”/);
  assert.equal((refused.structured as { reason: string }).reason, 'unavailable');
  assert.equal((refused.structured as { committed?: boolean }).committed, undefined);
  assert.equal(heading(), 0);

  useViewerStore.setState({ editEnabled: false });
  disk.files.set('cpu.bin', cpu);
  await reopen();
  turnInstancedShapes();
  useViewerStore.setState({ editEnabled: true });
  const done = await turn();
  assert.equal(done.isError, false, done.text);
  assert.equal(heading(), 1);
  assert.equal(keepsFlatMeshesStored(modelNamed(MODEL)), false);
});

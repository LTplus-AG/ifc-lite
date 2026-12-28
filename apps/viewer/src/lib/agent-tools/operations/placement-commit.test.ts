/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14787: an agent that turns a reopened model gets its answer when the model has turned, or a refusal that changed nothing. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, before, beforeEach, it } from 'node:test';
import { createBimContext } from '@ifc-lite/sdk';
import { subscribeModelRotationSync } from '@/components/viewer/useModelRotationSync';
import { keepsFlatMeshesStored } from '@/lib/geometry-backing/stored-flat-meshes';
import { emptyPlacementState, placementFor } from '@/lib/model-placement/state';
import { LocalBackend } from '@/sdk/local-backend';
import { useViewerStore } from '@/store';
import { discardInstancedShards } from '@/store/instancedShardQueue';
import { holdReads, modelNamed, turnInstancedShapes } from '@/test/reopened-model-control';
import { disk, firstOpening, installBrowser, MODEL, reopen, restoreBrowser } from '@/test/reopened-model-fixture';
import { fixtureModel } from '@/test/store-fixture';
import { dispatchMainViewerTool } from '../main-viewer-dispatch';
import { createMainViewerToolHost } from '../main-viewer-host';

let unsubscribe = () => {};
before(() => { installBrowser(); unsubscribe = subscribeModelRotationSync(); });
after(() => { unsubscribe(); restoreBrowser(); });

beforeEach(() => {
  discardInstancedShards();
  useViewerStore.setState({ modelPlacement: emptyPlacementState(), editEnabled: false });
});

const turn = async (context: Partial<Parameters<typeof dispatchMainViewerTool>[3]> = {}) => {
  const host = createMainViewerToolHost(useViewerStore, createBimContext({ backend: new LocalBackend(useViewerStore) }));
  return dispatchMainViewerTool(host, 'viewer_operation_execute', { model_id: MODEL, operation_id: 'placement.rotation',
    input: { angle: 1, pivot: [4, 0, 0], placement_revision: useViewerStore.getState().modelPlacement.revision } }, { canEdit: () => true, ...context });
};
const heading = () => placementFor(useViewerStore.getState().modelPlacement, MODEL).rotation.angle;

it('#14787 placement.rotation answers once the reopened model has turned, and refuses with nothing changed when it cannot be read', async () => {
  await firstOpening();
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
  // The refusal above evicted the corrupt snapshot entry; re-seed before the next reopen.
  await firstOpening();
  await reopen();
  turnInstancedShapes();
  useViewerStore.setState({ editEnabled: true });
  const done = await turn();
  assert.equal(done.isError, false, done.text);
  assert.equal(heading(), 1);
  assert.equal(keepsFlatMeshesStored(modelNamed(MODEL)), false);
});

const state = () => useViewerStore.getState();
const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });
const MEANWHILE: Record<string, { reason: string; during: (control: { cancel: () => void; revoke: () => void }) => void; left?: () => void }> = {
  'the call is cancelled': { reason: 'CANCELLED', during: ({ cancel }) => cancel() },
  'the edit grant is withdrawn': { reason: 'read-only', during: ({ revoke }) => revoke() },
  'a move of another model is begun': {
    reason: 'stale',
    during: () => { state().openReposition(['other']); state().previewModelTranslation([5, 0, 0]); },
    left: () => {
      assert.deepEqual(state().modelPlacement.preview?.delta, [5, 0, 0], 'the move goes on');
      assert.deepEqual(placementFor(state().modelPlacement, 'other').translation, [0, 0, 0], 'and is not carried out');
    },
  },
  'another model was moved': {
    reason: 'stale',
    during: () => { state().openReposition(['other']); state().previewModelTranslation([5, 0, 0]); state().applyModelTranslation(); },
  },
};
for (const [name, { reason, during, left }] of Object.entries(MEANWHILE)) {
  it(`#14787 placement.rotation changes nothing when ${name} while the shapes are read`, async () => {
    await firstOpening();
    await reopen();
    turnInstancedShapes();
    state().addModel({ ...fixtureModel('other'), idOffset: 100 });
    useViewerStore.setState({ editEnabled: true });
    const read = holdReads(MODEL), call = new AbortController();
    let granted = true;
    const turning = turn({ signal: call.signal, canEdit: () => granted });
    // Without a read there is nothing to wait for: fail then, rather than wait for ever.
    let answered = false;
    const settled = () => { answered = true; }, deadline = Date.now() + 10_000;
    void turning.then(settled, settled);
    while (read.reads === 0 && !answered && Date.now() < deadline) await pause(1);
    assert.ok(read.reads > 0, 'the shapes are read before the call answers');
    during({ cancel: () => call.abort(), revoke: () => { granted = false; } });
    if (reason === 'CANCELLED') assert.ok(await Promise.race([turning, pause(300)]), 'a cancelled call answers without the shapes');
    read.release();
    const answer = await turning;
    await pause(30);
    assert.equal(answer.isError, true, answer.text);
    const refusal = answer.structured as { reason?: string; committed?: boolean } | null;
    if (reason === 'CANCELLED') assert.match(answer.text, /cancelled/i);
    else assert.equal(refusal?.reason, reason, answer.text);
    assert.equal(refusal?.committed, undefined);
    assert.equal(heading(), 0);
    assert.ok(keepsFlatMeshesStored(modelNamed(MODEL)), 'it is still the reopened model it was');
    left?.();
  });
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14787: the heading field on a reopened model shows the heading once the model has turned, and a refusal where the user is. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, it } from 'node:test';
import { act } from 'react';
import { getToasts } from '@/components/ui/toast-store';
import { applyRoomModelData, noteRoomShapesChanged } from '@/lib/collab/room-model-apply';
import { emptyPlacementState, placementFor } from '@/lib/model-placement/state';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { useViewerStore } from '@/store';
import { cleanup, click, render, type } from '@/test/render';
import { holdReads, modelNamed, turnInstancedShapes } from '@/test/reopened-model-control';
import { disk, firstOpening, installBrowser, MODEL, reopen, restoreBrowser } from '@/test/reopened-model-fixture';
import { fixtureModel } from '@/test/store-fixture';
import { RotationControls } from './RotationControls';
import { useTwoPointAlign } from './useTwoPointAlign';

const state = () => useViewerStore.getState();
let errors: string[] = [];
let ui: HTMLElement;

before(installBrowser);
after(restoreBrowser);
beforeEach(async () => {
  errors = [];
  useViewerStore.setState({ modelPlacement: emptyPlacementState() });
  await firstOpening();
});
afterEach(cleanup);

async function applyQuarterTurn() {
  await reopen();
  turnInstancedShapes();
  Object.assign(getGlobalRenderer() ?? {}, { getModelPlacementBounds: () => null, setModelPlacementPreview() {} });
  state().openReposition([MODEL]);
  ui = render(<RotationControls selected={[MODEL]} onError={(message) => errors.push(message)} />);
  const read = holdReads(MODEL);
  type(angle(), '90');
  click(ui.querySelector('button')!);
  await act(async () => {});
  assert.deepEqual(errors, [], 'nothing to say yet');
  assert.equal(state().modelPlacement.placements.size, 0);
  return read;
}
const angle = () => ui.querySelector('input')!;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });

it('#14787 the heading is taken over once the shapes are read', async () => {
  const read = await applyQuarterTurn();
  read.release();
  await settle();
  assert.equal(angle().value, '90');
  assert.ok(Math.abs(state().modelPlacement.placements.get(MODEL)!.rotation.angle - Math.PI / 2) < 1e-9);
  assert.deepEqual(errors, ['']);
});

it('#14787 a refusal is shown in the open panel, and as a notice once the panel is closed', async () => {
  disk.files.set('cpu.bin', new ArrayBuffer(64));
  let read = await applyQuarterTurn();
  read.release();
  await settle();
  assert.match(errors.at(-1) ?? '', /“house”/);
  const message = errors[0];
  assert.ok(!getToasts().some((notice) => notice.message === message));
  cleanup();
  errors = [];
  read = await applyQuarterTurn();
  act(() => state().closeReposition());
  read.release();
  await settle();
  assert.deepEqual(errors, []);
  assert.ok(getToasts().some((notice) => notice.message === message));
});

let align: ReturnType<typeof useTwoPointAlign> | undefined;
const setRole = () => {}, setError = (message: string) => { errors.push(message); };
function Align({ reference }: { reference: string }) { align = useTwoPointAlign({ selected: [MODEL], reference, setRole, setError }); return null; }
const pick = (role: 'source' | 'target', modelId: string, point: [number, number, number]) => act(() => { align?.capture(role, { modelId, point, kind: 'point' }); });
function pickAll() {
  pick('source', MODEL, [0, 0, 0]); pick('target', 'other', [0, 0, 0]);
  pick('source', MODEL, [10, 0, 0]); pick('target', 'other', [0, 10, 0]);
}

it('#14787 an align whose picked points were given up during the read does not turn the model; picked again, it does', async () => {
  for (const giveUp of ['repick', 'cancel'] as const) {
    cleanup();
    errors = [];
    useViewerStore.setState({ modelPlacement: emptyPlacementState() });
    if (state().models.has('other')) state().removeModel('other');
    await reopen();
    turnInstancedShapes();
    state().addModel({ ...fixtureModel('other'), idOffset: 100 });
    render(<Align reference="other" />);
    act(() => align?.start());
    pickAll();
    let read = holdReads(MODEL);
    act(() => align?.apply());
    assert.equal(read.reads, 1);
    act(() => align?.[giveUp]());
    read.release();
    await settle();
    assert.equal(placementFor(state().modelPlacement, MODEL).rotation.angle, 0, giveUp);
    assert.ok(errors.every((message) => message === ''), 'the user gave it up, so there is nothing to explain');
    if (giveUp === 'cancel') act(() => align?.start());
    pickAll();
    read = holdReads(MODEL);
    act(() => align?.apply());
    read.release();
    await settle();
    assert.ok(Math.abs(placementFor(state().modelPlacement, MODEL).rotation.angle - Math.PI / 2) < 1e-9);
  }
});

it('#14787 closing the panel during the read of an align refuses it, and the user is told', async () => {
  if (state().models.has('other')) state().removeModel('other');
  await reopen();
  turnInstancedShapes();
  state().addModel({ ...fixtureModel('other'), idOffset: 100 });
  render(<Align reference="other" />);
  act(() => align?.start());
  pickAll();
  const read = holdReads(MODEL);
  act(() => align?.apply());
  act(() => state().closeReposition());
  cleanup();
  read.release();
  await settle();
  assert.equal(placementFor(state().modelPlacement, MODEL).rotation.angle, 0);
  assert.equal(getToasts().filter(({ message }) => /position of the models changed/.test(message)).length, 1);
});

it('#14787 an align whose reference model was replaced under its id is refused, and the points have to be picked again', async () => {
  for (const [how, applied] of [['reopened', true], ['refreshed', true], ['reopened', false], ['refreshed', false]] as const) {
    cleanup();
    errors = [];
    useViewerStore.setState({ modelPlacement: emptyPlacementState() });
    if (state().models.has('other')) state().removeModel('other');
    await reopen();
    turnInstancedShapes();
    state().addModel({ ...fixtureModel('other'), idOffset: 100 });
    render(<Align reference="other" />);
    act(() => align?.start());
    pickAll();
    const read = holdReads(MODEL);
    if (applied) act(() => align?.apply());
    act(() => {
      const other = modelNamed('other');
      if (how === 'reopened') { state().removeModel('other'); state().addModel(other); } // the same file and the same time
      else state().upsertModel({ ...other, ifcDataStore: fixtureModel('other').ifcDataStore, sourceFile: new File(['anew'], 'other.ifc') });
    });
    if (!applied) act(() => align?.apply());
    read.release();
    await settle();
    assert.equal(placementFor(state().modelPlacement, MODEL).rotation.angle, 0, how);
    assert.deepEqual([align?.active, align?.cleared, align?.step], [true, true, 'a'], 'the panel asks for the first point again');
    assert.match(errors.at(-1) ?? '', applied ? /position of the models changed/ : /four points/);
    pickAll();
    act(() => align?.apply());
    await settle();
    assert.ok(Math.abs(placementFor(state().modelPlacement, MODEL).rotation.angle - Math.PI / 2) < 1e-9);
  }
});

it('#14787 points picked on a server model stay when its properties arrive or are read anew, and an align that waits is carried out', async () => {
  if (state().models.has('other')) state().removeModel('other');
  await reopen();
  turnInstancedShapes();
  const processedModel = { sha256: 'a'.repeat(64), bytes: 1 };
  state().addModel({ ...fixtureModel('other'), idOffset: 100, ifcDataStore: null, processedModel });
  render(<Align reference="other" />);
  act(() => align?.start());
  pickAll();
  const read = holdReads(MODEL);
  act(() => align?.apply());
  for (const time of ['arrive', 'are read anew']) {
    act(() => state().updateModel('other', { ifcDataStore: fixtureModel('other').ifcDataStore }));
    assert.deepEqual([align?.cleared, align?.step], [false, null], time);
  }
  read.release();
  await settle();
  assert.ok(Math.abs(placementFor(state().modelPlacement, MODEL).rotation.angle - Math.PI / 2) < 1e-9);

  act(() => align?.start());
  pickAll();
  act(() => state().addModel({ ...modelNamed('other'), ifcDataStore: fixtureModel('other').ifcDataStore, processedModel: { ...processedModel, sha256: 'b'.repeat(64) } }));
  assert.deepEqual([align?.cleared, align?.step], [true, 'a'], 'another result under the same id');
});

it('#14787 points picked on a room model stay when a peer changes properties, and count no longer when its shapes change', async () => {
  for (const change of ['properties', 'shapes'] as const) {
    cleanup();
    errors = [];
    useViewerStore.setState({ modelPlacement: emptyPlacementState() });
    if (state().models.has('other')) state().removeModel('other');
    await reopen();
    turnInstancedShapes();
    state().addModel({ ...fixtureModel('other'), idOffset: 100 });
    render(<Align reference="other" />);
    act(() => align?.start());
    pickAll();
    const read = holdReads(MODEL);
    act(() => align?.apply());
    act(() => {
      applyRoomModelData(state(), 'other', { ifcDataStore: fixtureModel('other').ifcDataStore ?? undefined });
      if (change === 'shapes') noteRoomShapesChanged(state(), 'other');
    });
    read.release();
    await settle();
    const turned = Math.abs(placementFor(state().modelPlacement, MODEL).rotation.angle - Math.PI / 2) < 1e-9;
    assert.equal(turned, change === 'properties');
    if (change === 'shapes') {
      assert.deepEqual([align?.active, align?.cleared, align?.step], [true, true, 'a']);
      assert.match(errors.at(-1) ?? '', /position of the models changed/);
    }
  }
});

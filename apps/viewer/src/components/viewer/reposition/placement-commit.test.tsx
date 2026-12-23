/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14787: the heading field on a reopened model shows the heading once the model has turned, and a refusal where the user is. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, it } from 'node:test';
import { act } from 'react';
import { getToasts } from '@/components/ui/toast-store';
import { emptyPlacementState } from '@/lib/model-placement/state';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { useViewerStore } from '@/store';
import { cleanup, click, render, type } from '@/test/render';
import { holdReads, turnInstancedShapes } from '@/test/reopened-model-control';
import { disk, firstOpening, installBrowser, MODEL, reopen, restoreBrowser } from '@/test/reopened-model-fixture';
import { RotationControls } from './RotationControls';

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

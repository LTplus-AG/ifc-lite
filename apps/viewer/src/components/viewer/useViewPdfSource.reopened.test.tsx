/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14770: the view PDF reads the reopened models it draws, and only those. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, before, beforeEach, it } from 'node:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { emptyPlacementState } from '@/lib/model-placement/state';
import { useViewerStore } from '@/store';
import { discardInstancedShards } from '@/store/instancedShardQueue';
import { addStoredModel, disk, firstOpening, installBrowser, MODEL, reopen, restoreBrowser, show } from '@/test/reopened-model-fixture';
import { PdfViewPageNotices } from './PdfViewPageNotices';
import { useViewPdfSource } from './useViewPdfSource';

before(installBrowser);
after(restoreBrowser);
beforeEach(() => { discardInstancedShards(); useViewerStore.setState({ mutationViews: new Map(), modelPlacement: emptyPlacementState() }); });

let result: ReturnType<typeof useViewPdfSource>;
function Dialog() {
  const models = useViewerStore((s) => s.models);
  result = useViewPdfSource(true, [models]);
  return <PdfViewPageNotices preview={null} oversize={false} projectionMode={null} onSwitchToOrthographic={() => {}} formatMm={String} sourceStatus={result.status} sourceReason={result.reason} />;
}
const drawn = () => result.source?.view.meshes.map((mesh) => mesh.expressId).sort();

it('#14770 a hidden model without a readable copy does not refuse the view PDF; a visible one does, and the dialog says why', async (t) => {
  await firstOpening();
  await reopen();
  addStoredModel('annex', null, false);
  const box = document.createElement('div'), root = createRoot(box);
  t.after(() => act(async () => root.unmount()));
  const settle = async () => {
    for (let i = 0; i < 200 && (!result || result.status === 'loading' || i < 3); i++) await act(() => new Promise<void>((resolve) => { setTimeout(resolve, 5); }));
  };
  await act(async () => root.render(<Dialog />));
  await settle();
  assert.equal(result.status, 'ready');
  assert.deepEqual(drawn(), [1, 2, 3, 4, 5, 5]);

  await act(async () => useViewerStore.setState(({ models }) => ({ models: new Map(models).set('annex', { ...models.get('annex')!, visible: true }) })));
  await settle();
  assert.equal(result.status, 'unavailable');
  assert.equal(result.source, null, 'nothing to export');
  assert.match(box.textContent ?? '', /“annex” could not be read/);

  await act(async () => useViewerStore.setState(({ models }) => ({ models: new Map([[MODEL, models.get(MODEL)!]]) })));
  await settle();
  assert.equal(result.status, 'ready');
});

it('#14752 a view PDF opened between the drawn scene and its data loads until the shapes are there, and has no empty sheet', async (t) => {
  const box = document.createElement('div'), root = createRoot(box);
  t.after(() => act(async () => root.unmount()));
  await firstOpening();
  await reopen({ async inGap() {
    await act(async () => root.render(<Dialog />));
    assert.equal(useViewerStore.getState().models.get(MODEL)?.geometryResult, null, 'drawn, and nothing read yet');
    assert.deepEqual([result.status, result.source], ['loading', null]);
  } });
  for (let i = 0; i < 200 && result.status === 'loading'; i++) await act(() => new Promise<void>((resolve) => { setTimeout(resolve, 5); }));
  assert.equal(result.status, 'ready');
  assert.deepEqual(drawn(), [1, 2, 3, 4, 5, 5]);
});

it('#14752 a view PDF opened in between keeps loading when the stored copy turns out unreadable, and draws the model once its file is read', async (t) => {
  const box = document.createElement('div'), root = createRoot(box);
  t.after(() => act(async () => root.unmount()));
  const settle = async () => { for (let i = 0; i < 200 && result.status === 'loading'; i++) await act(() => new Promise<void>((resolve) => { setTimeout(resolve, 5); })); };
  const scene = await firstOpening();
  const { models } = useViewerStore.getState();
  await assert.rejects(reopen({ async inGap() {
    disk.files.set('meta.bin', new ArrayBuffer(64));
    await act(async () => root.render(<Dialog />));
    assert.equal(result.status, 'loading');
  } }), /the stored copy was used/);
  await act(() => new Promise<void>((resolve) => { setTimeout(resolve, 50); }));
  assert.deepEqual([result.status, result.source], ['loading', null], 'no empty sheet');

  await act(async () => { show(scene); useViewerStore.setState({ models }); }); // read from the file instead
  await settle();
  assert.deepEqual([result.status, drawn()], ['ready', [1, 2, 3, 4, 5, 5]]);
});

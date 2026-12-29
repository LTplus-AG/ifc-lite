/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14770: a view PDF is a drawing of the model as it is now, or none: not of one turned, moved or replaced meanwhile. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, it, mock } from 'node:test';
import type { Renderer } from '@ifc-lite/renderer';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake';
import { emptyPlacementState, importPlacements } from '@/lib/model-placement/state';
import { getGlobalRenderer, setGlobalCanvasRef, setGlobalRendererRef } from '@/lib/renderer-ref';
import { useViewerStore } from '@/store';
import { discardInstancedShards } from '@/store/instancedShardQueue';
import { fixtureModel } from '@/test/store-fixture';
import { editable, firstOpening, installBrowser, MODEL, reopen, restoreBrowser, SHAPE_EDITS, SHAPELESS_EDITS, wall } from '@/test/reopened-model-fixture';
import { PdfViewExportDialog } from './PdfViewExportDialog';
import { subscribeModelRotationSync } from './useModelRotationSync';

const state = () => useViewerStore.getState();
const place = (x: number, angle = 0) => {
  useViewerStore.setState({ modelPlacement: importPlacements(emptyPlacementState(), new Map([[MODEL, { translation: [x, 0, 0], rotation: { angle, pivot: [0, 0, 0] }, locked: false }]])) });
  const geometry = state().models.get(MODEL)?.geometryResult;
  if (geometry) modelRotationBaker.reconcile(new Map([[MODEL, { geometry, rotation: { angle, pivot: [0, 0, 0] } }]]));
};
/** What Exploded records for the storeys of the model. */
const lift = (y: number) => {
  const { ifcDataStore: store } = state().models.get(MODEL)!;
  assert.ok(store);
  useViewerStore.setState({ appliedEntityLevelOffsets: new Map([[MODEL, { store, offsets: new Map([[1, y]]), geometryRefs: new Map() }]]) });
};
const camera = {
  getPosition: () => ({ x: 5, y: 5, z: 50 }), getTarget: () => ({ x: 5, y: 0, z: 0 }), getUp: () => ({ x: 0, y: 1, z: 0 }),
  getProjectionMode: () => 'orthographic', getOrthoSize: () => 20, getDistance: () => 50, getFOV: () => 1, getSceneBounds: () => null,
};

let root: Root, saved = 0, during = () => {};
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC';
/** The shaded sheet's picture; making it is the moment the model can change in. */
class Picture {
  constructor(readonly width: number, readonly height: number) {}
  getContext() { return { createImageData: () => ({ data: new Uint8ClampedArray(this.width * this.height * 4) }), putImageData() {} }; }
  async convertToBlob() { during(); return new Blob([Uint8Array.from(atob(PNG), (c) => c.charCodeAt(0))], { type: 'image/png' }); }
}
const offscreen = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
before(() => { installBrowser(); Object.defineProperty(globalThis, 'OffscreenCanvas', { configurable: true, value: Picture }); });
after(() => {
  if (offscreen) Object.defineProperty(globalThis, 'OffscreenCanvas', offscreen); else Reflect.deleteProperty(globalThis, 'OffscreenCanvas');
  mock.restoreAll(); setGlobalCanvasRef({ current: null }); restoreBrowser();
});
beforeEach(() => {
  discardInstancedShards();
  modelRotationBaker.clear();
  for (const { id } of getToasts()) dismiss(id);
  useViewerStore.setState({ mutationViews: new Map(), modelPlacement: emptyPlacementState(),
    appliedEntityLevelOffsets: new Map(), pendingMeshTranslations: null, pendingMeshRotations: null });
  saved = 0;
  during = () => {};
  mock.method(URL, 'createObjectURL', () => { saved++; return 'blob:pdf'; });
  mock.method(URL, 'revokeObjectURL', () => {});
  const canvas = document.createElement('canvas');
  Object.defineProperty(canvas, 'clientHeight', { value: 500 });
  setGlobalCanvasRef({ current: canvas });
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => act(async () => root.unmount()));

const button = (text: RegExp) => [...document.querySelectorAll('button')].find((found) => text.test(found.textContent ?? ''));
const until = async (what: string, done: () => boolean) => {
  for (let i = 0; i < 600 && !done(); i++) await act(() => new Promise<void>((resolve) => { setTimeout(resolve, 10); }));
  assert.ok(done(), `${what}; ${document.body.textContent}; ${getToasts().map(({ message }) => message)}`);
};
const exportButton = () => button(/^Export$/);
/** Open the dialog on the reopened model and wait until it can export. */
async function dialog(): Promise<void> {
  setGlobalRendererRef({ current: { ...getGlobalRenderer(), getCamera: () => camera } as unknown as Renderer });
  await act(async () => root.render(<PdfViewExportDialog surface="ribbon" trigger={<button type="button">Open PDF</button>} />));
  await act(async () => button(/^Open PDF$/)!.click());
  await until('the dialog can export', () => exportButton()?.disabled === false);
}

const CHANGES: Record<string, () => void> = {
  turned: () => place(0, Math.PI / 2),
  moved: () => place(50),
  'exploded into its storeys': () => lift(3),
  removed: () => useViewerStore.setState({ models: new Map() }),
  'meshed again': () => { state().replaceEntityMeshes(MODEL, new Map([[1, [wall(1, 3, [1, 0, 0, 1])]]])); },
  ...Object.fromEntries(Object.entries(SHAPE_EDITS).map(([what, edit]) => [what, () => edit(editable())])),
};
/** Close the dialog and its messages, so that it can be opened again. */
async function closed(): Promise<void> {
  during = () => {};
  for (const { id } of getToasts()) dismiss(id);
  await act(async () => root.unmount());
  root = createRoot(document.body.appendChild(document.createElement('div')));
}
for (const [reopened, open] of [['reopened', reopen], ['newly opened', async () => {}]] as const) {
  it(`#14770 the view PDF of a ${reopened} model is not saved when the model changes while it is made`, async () => {
    for (const [what, change] of Object.entries(CHANGES)) {
      await firstOpening();
      await open();
      place(0);
      await dialog();
      const before = saved;
      during = change;
      await act(async () => { exportButton()!.click(); });
      await until(`${what}: a message`, () => getToasts().length > 0);
      assert.match(getToasts()[0].message, /The model changed while/, what);
      assert.equal(saved, before, `${what}: nothing saved`);
      await closed();
    }
  });

  it(`#14770 the view PDF of a ${reopened} model is saved while other people edit its properties and names`, async () => {
    await firstOpening();
    await open();
    const edits = { ...SHAPELESS_EDITS, 'a property after 100,000 edits': SHAPELESS_EDITS['a property'] };
    for (const [what, edit] of Object.entries(edits)) {
      const view = editable();
      // 100,000 different properties: comparing them by writing them all out gave up above two million values. 1,000 elements, as many on one are slow.
      if (edit !== SHAPELESS_EDITS[what]) for (let i = 0; i < 100_000; i++) view.setProperty(1 + (i % 1000), 'Pset_Own', `P${i}`, i);
      await dialog();
      const before = saved;
      during = () => edit(view);
      await act(async () => { exportButton()!.click(); });
      await until(`${what}: an outcome`, () => getToasts().length > 0);
      assert.equal(saved, before + 1, `${what}: ${getToasts()[0].message}`);
      await closed();
    }
  });
}

it('#14770 a view PDF is saved when only a model it does not show was turned meanwhile', async () => {
  await firstOpening();
  const { geometryResult } = state().models.get(MODEL)!;
  assert.ok(geometryResult);
  const hidden = { ...fixtureModel('annex', { idOffset: 100 }), visible: false, geometryResult: { ...geometryResult, meshes: [wall(101, 0, [1, 0, 0, 1])] } };
  useViewerStore.setState(({ models }) => ({ models: new Map(models).set('annex', hidden) }));
  await dialog();
  const corner = () => hidden.geometryResult.meshes[0].positions[6], unturned = corner();
  during = () => { // as `useModelRotationSync` does it
    const rotation = { angle: Math.PI / 2, pivot: [0, 0, 0] as [number, number, number] };
    useViewerStore.setState(({ modelPlacement }) => ({ modelPlacement: importPlacements(modelPlacement, new Map([['annex', { translation: [0, 0, 0], rotation, locked: false }]])) }));
    modelRotationBaker.reconcile(new Map([['annex', { geometry: hidden.geometryResult, rotation }]]));
    state().bumpGeometryContentVersion();
  };
  await act(async () => { exportButton()!.click(); });
  await until('an outcome', () => getToasts().length > 0);
  assert.notEqual(corner(), unturned, 'the hidden model was turned');
  assert.equal(saved, 1, getToasts()[0].message);
});

it('#14770 a view PDF is not saved when its model is turned while the PDF exporter still loads', async () => {
  await firstOpening();
  await reopen();
  await dialog();
  await act(async () => { exportButton()!.click(); place(0, Math.PI / 2); }); // the exporter's module is imported on the click
  await until('a message', () => getToasts().length > 0);
  assert.match(getToasts()[0].message, /The model changed while/);
  assert.equal(saved, 0);
});

it('#14770 a view PDF is not saved when its model was turned and turned back meanwhile', async () => {
  await firstOpening();
  await dialog();
  during = () => { place(0, Math.PI / 2); place(0); };
  await act(async () => { exportButton()!.click(); });
  await until('a message', () => getToasts().length > 0);
  assert.match(getToasts()[0].message, /The model changed while/);
  assert.equal(saved, 0);
});

it('#14787 the dialog exports a reopened model that is turned while the dialog is open', async () => {
  await firstOpening();
  await reopen();
  await dialog();
  const stop = subscribeModelRotationSync();
  try {
    for (const angle of [Math.PI / 2, 0]) {
      await act(async () => { await state().setModelRotation([MODEL], { angle, pivot: [0, 0, 0] }); });
      await until(`heading ${angle}`, () => exportButton()?.disabled === false);
      const before = saved;
      await act(async () => { exportButton()!.click(); });
      await until(`saved at heading ${angle}`, () => saved > before);
      assert.equal(state().models.get(MODEL)?.geometryResult?.meshes.length, 3, 'its shapes are in memory now');
      await closed();
      if (angle) await dialog();
    }
  } finally { stop(); }
});

for (const [what, before, whileOpen] of [
  ['the storeys are exploded', () => {}, () => lift(3)],
  ['a waiting move reaches the shapes', () => state().setPendingMeshTranslations(new Map([[1, [0, 2, 0]]])), () => state().clearPendingMeshTranslations()],
  ['a waiting turn reaches the shapes', () => state().setPendingMeshRotations(new Map([[1, { angle: 1, pivot: [0, 0, 0] }]])), () => state().clearPendingMeshRotations()],
] satisfies [string, () => void, () => void][]) {
  it(`#14845 the view PDF can still be saved in an open dialog after ${what}`, async () => {
    await firstOpening();
    before();
    await dialog();
    await act(async () => whileOpen());
    await act(async () => { exportButton()!.click(); });
    await until('an outcome', () => getToasts().length > 0);
    assert.equal(saved, 1, getToasts()[0].message);
  });
}

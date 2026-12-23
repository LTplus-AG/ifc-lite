/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14632: "Add model" with an IFCX file while the active model is IFCX, too. It lays the
 * file on that model as a layer, and the new stack is loaded as the only model.
 * With another model open that one was removed without a word.
 * #14705: the unexported edits of the model the layer is for went the same way.
 */
import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { afterEach, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { cleanup, click, render, settle, waitFor } from '@/test/render.js';
import { ConfirmDialogHost } from '@/components/ui/confirm-dialog';
import { getToasts, dismiss } from '@/components/ui/toast-store';
import { resolve } from '@/i18n/registry';
import { unexportedEdits } from '@/lib/export/unexported-edits';
import { getOrCreateMutationView } from '@/sdk/adapters/mutation-view';
import { slowSample } from '@/test/slow-sample.js';
import { useViewerStore, type FederatedModel } from '@/store';
import { useFileCommands } from './useFileCommands.js';

function Host() {
  return <>{useFileCommands().fileInputs}<ConfirmDialogHost /></>;
}

const sample = (name: string) => new File([new Uint8Array(readFileSync(new URL(`../../../../public/samples/${name}`, import.meta.url)))], name);
const renamed = (name: string, as: string) => new File([sample(name)], as);
const state = () => useViewerStore.getState();
const addedAsModelMessages = () => getToasts().filter(({ type, message }) => type === 'info' && message === resolve('viewerShell.file.ifcxAddedAsModel')).length;
const openIfcxStore = () => [...state().models.values()].find(({ name }) => name === 'param-slice.ifcx')?.ifcDataStore;
const names = () => [...state().models.values()].map(({ name }) => name).sort();

/** `param-slice.ifcx`, loaded beside `models` and active. */
async function openIfcx(models: Map<string, FederatedModel>): Promise<HTMLElement> {
  useViewerStore.setState({ loading: false, error: null, models, ifcDataStore: null });
  const container = render(<Host />);
  window.dispatchEvent(new CustomEvent('ifc-lite:add-model', { detail: sample('param-slice.ifcx') }));
  await waitFor(() => names().includes('param-slice.ifcx') && !state().loading, 'the IFCX model is loaded');
  act(() => state().setActiveModel([...state().models.values()].find(({ name }) => name === 'param-slice.ifcx')!.id));
  assert.equal(state().ifcDataStore?.schemaVersion, 'IFC5');
  return container;
}

const addModel = (container: HTMLElement, file: File) => choose(container, 'file-input-add', file);

function choose(container: HTMLElement, id: string, file: File) {
  const input = container.querySelector<HTMLInputElement>(`#${id}`);
  assert.ok(input, 'the hidden file input is mounted');
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  act(() => { input.dispatchEvent(new window.Event('change', { bubbles: true })); });
}

const house = () => new Map([['house', { id: 'house', name: 'house.ifc', loadedAt: 1, visible: true, collapsed: false, ifcDataStore: { schemaVersion: 'IFC4' } } as unknown as FederatedModel]]);

afterEach(() => {
  cleanup();
  for (const { id } of getToasts()) dismiss(id);
  useViewerStore.setState({ models: new Map(), ifcDataStore: null, error: null });
  state().clearLayerStack();
});

it('keeps the other open models, and adds the file as a model of its own', async () => {
  const container = await openIfcx(house());
  addModel(container, sample('hello-wall.ifcx'));
  await waitFor(() => names().includes('hello-wall.ifcx') || !names().includes('house.ifc'), 'the file is loaded');
  assert.deepEqual(names(), ['hello-wall.ifcx', 'house.ifc', 'param-slice.ifcx']);
});

it('refuses a layer that needs its base file, and keeps every model', async () => {
  const container = await openIfcx(house());
  // One changed value of param-slice.ifcx: no class, no geometry.
  addModel(container, sample('param-slice-lever-length.ifcx'));
  await waitFor(() => Boolean(state().error) || names().length !== 2 || !names().includes('house.ifc'), 'the load has ended');
  assert.deepEqual(names(), ['house.ifc', 'param-slice.ifcx']);
  assert.match(state().error ?? '', /needs its base file\. Use Open with the base IFCX file, which closes the models that are open now, then Add model with this file\./);

  // The way out it names.
  choose(container, 'file-input-open', sample('param-slice.ifcx'));
  await waitFor(() => names().join() === 'param-slice.ifcx' && !state().loading, 'the base file is open alone');
  addModel(container, sample('param-slice-lever-length.ifcx'));
  await waitFor(() => state().layerStack.length === 2 && !state().loading, 'the overlay is the second layer');
  assert.equal(state().error, null);
  assert.deepEqual(state().layerStack.at(-1)!.file.data, JSON.parse(await sample('param-slice-lever-length.ifcx').text()).data, 'on top of its base');
});

it('keeps a model that is still loading when the file is picked', async () => {
  const container = await openIfcx(new Map());
  const before = openIfcxStore();
  assert.ok(before);
  const { file, release } = slowSample('hello-wall.ifcx');
  act(() => { window.dispatchEvent(new CustomEvent('ifc-lite:add-model', { detail: file })); });
  await waitFor(() => state().loading, 'the other model is loading');
  addModel(container, renamed('hello-wall.ifcx', 'second-wall.ifcx'));
  release();
  await waitFor(() => names().length === 3 || state().layerStack.length === 2, 'the file is loaded');
  assert.deepEqual(names(), ['hello-wall.ifcx', 'param-slice.ifcx', 'second-wall.ifcx']);
  assert.equal(state().error, null);
  assert.equal(addedAsModelMessages(), 1);
  assert.equal(openIfcxStore(), before, 'the open IFCX model was not loaded again');
});

it('keeps a model that opens while the file is read', async () => {
  const container = await openIfcx(new Map());
  const before = openIfcxStore();
  assert.ok(before);
  const { file, release } = slowSample('hello-wall.ifcx');
  const errors: string[] = [];
  const stop = useViewerStore.subscribe(({ error }) => { if (error) errors.push(error); });
  addModel(container, file);
  window.dispatchEvent(new CustomEvent('ifc-lite:add-model', { detail: renamed('hello-wall.ifcx', 'second-wall.ifcx') }));
  await waitFor(() => names().includes('second-wall.ifcx') && !state().loading, 'the other model is open');
  release();
  await waitFor(() => names().includes('hello-wall.ifcx') || !names().includes('second-wall.ifcx'), 'the file is loaded');
  stop();
  assert.deepEqual(names(), ['hello-wall.ifcx', 'param-slice.ifcx', 'second-wall.ifcx']);
  assert.deepEqual(errors, [], 'no load is shown as failed, not even for a moment');
  assert.equal(addedAsModelMessages(), 1);
  assert.equal(openIfcxStore(), before, 'the open IFCX model was not loaded again');
});

it('keeps a model that replaces the open one while the file is read', async () => {
  const container = await openIfcx(new Map());
  const { file, release } = slowSample('hello-wall.ifcx');
  addModel(container, file);
  choose(container, 'file-input-open', renamed('hello-wall.ifcx', 'second-wall.ifcx'));
  await waitFor(() => names().join() === 'second-wall.ifcx' && !state().loading, 'the other model is open alone');
  release();
  await waitFor(() => names().length === 2 || !names().includes('second-wall.ifcx'), 'the file is loaded');
  assert.deepEqual(names(), ['hello-wall.ifcx', 'second-wall.ifcx']);
  assert.equal(addedAsModelMessages(), 1);
});

it('still offers Retry when the layer cannot be read', async () => {
  const container = await openIfcx(new Map());
  addModel(container, new File(['{"header":{"ifcxVersion":"ifcx_alpha"},"data":['], 'broken.ifcx'));
  await waitFor(() => Boolean(state().error), 'the failure is shown');
  assert.ok(state().lastLoadRetry);
});

it('still lays the file on an IFCX model that is open alone', async () => {
  const container = await openIfcx(new Map());
  addModel(container, sample('param-slice-lever-length.ifcx'));
  await waitFor(() => state().layerStack.length === 2, 'the stack has two layers');
  assert.equal(state().models.size, 1);
  assert.equal(addedAsModelMessages(), 0);
});

const LAYER = 'param-slice-lever-length.ifcx';
const unexported = () => unexportedEdits().count;
const errors = () => getToasts().filter(({ type }) => type === 'error').map(({ message }) => message);
const dialog = () => document.querySelector('[role="alertdialog"]');
function edit(value: string) {
  const [id, { ifcDataStore }] = [...state().models].find(([, { name }]) => name === 'param-slice.ifcx')!;
  const { entities } = ifcDataStore!;
  const target = [...entities.expressId].find((entity) => entities.getTypeName(entity) === 'IfcDiscreteAccessory')!;
  getOrCreateMutationView(useViewerStore, id); // as the property editor does before its first edit
  act(() => { state().setProperty(id, target, 'Pset_Test', 'Rating', value); });
}
async function answer(label: string) {
  await waitFor(() => dialog() !== null, 'the viewer asks');
  click([...dialog()!.querySelectorAll('button')].find((button) => button.textContent?.trim() === label)!);
  await settle();
}
const agree = () => answer(resolve('viewerShell.file.ifcxLayerDiscardConfirm'));

it('#14705 asks before it discards unexported edits, and keeps them on Cancel', async () => {
  const container = await openIfcx(new Map());
  const before = openIfcxStore();
  edit('A');
  addModel(container, sample(LAYER));
  await waitFor(() => dialog() !== null, 'the viewer asks');
  assert.ok(dialog()!.textContent?.includes(resolve('viewerShell.file.ifcxLayerDiscardDescription', { name: LAYER, count: 1 })));
  await answer('Cancel');
  assert.equal(dialog(), null);
  assert.equal(unexported(), 1);
  assert.equal(openIfcxStore(), before, 'the model was not loaded again');
  assert.deepEqual(names(), ['param-slice.ifcx']);
});

it('#14705 adds the layer once the user agrees', async () => {
  const container = await openIfcx(new Map());
  edit('A');
  addModel(container, sample(LAYER));
  await agree();
  await waitFor(() => state().layerStack.length === 2 && !state().loading, 'the stack has two layers');
  assert.equal(unexported(), 0);
  assert.deepEqual(errors(), []);
});

for (const [when, first] of [['without a question before', false], ['after the user agreed to discard an earlier one', true]] as const) {
  it(`#14705 keeps an edit made while the file is read, ${when}`, async () => {
    const container = await openIfcx(new Map());
    const before = openIfcxStore();
    if (first) edit('A');
    const { file, release } = slowSample(LAYER);
    let reading = false;
    const read = file.arrayBuffer;
    file.arrayBuffer = () => { reading = true; return read(); };
    addModel(container, file);
    if (first) await agree();
    await waitFor(() => reading, 'the file is being read');
    edit('B');
    release();
    await waitFor(() => errors().length > 0 || state().layerStack.length === 2, 'the add has ended');
    assert.deepEqual(errors(), [resolve('viewerShell.file.ifcxLayerEditedMeanwhile', { name: LAYER })]);
    assert.equal(unexported(), 1);
    assert.equal(openIfcxStore(), before, 'the model was not loaded again');
    assert.deepEqual(names(), ['param-slice.ifcx'], 'the file is not added as a model either');
  });
}

/**
 * Adds a layer that cannot be parsed the first time, so its load fails after it replaced the scene. The
 * viewer then opens the old scene again, unless another model was added meanwhile: that one stays.
 */
async function failOnce(t: TestContext, container: HTMLElement, during = () => {}, open = 'param-slice.ifcx'): Promise<() => void> {
  const text = await sample(LAYER).text(), parse = JSON.parse;
  let failed = false;
  t.mock.method(JSON, 'parse', (...args: Parameters<typeof JSON.parse>) => {
    if (!failed && args[0] === text) { failed = true; during(); throw new SyntaxError('unreadable once'); }
    return parse(...args);
  });
  let retry: (() => void) | null = null;
  const stop = useViewerStore.subscribe(({ lastLoadRetry }) => { retry ??= lastLoadRetry; }); // a load that starts meanwhile takes the card away
  addModel(container, sample(LAYER));
  await waitFor(() => failed && retry !== null && !state().loading && names().includes(open), `the add failed, and ${open} is open`);
  stop();
  return () => act(() => { state().setError(null); retry!(); }); // as the error card does
}

it('a Retry adds the layer', async (t: TestContext) => {
  const retry = await failOnce(t, await openIfcx(new Map()));
  retry();
  await waitFor(() => state().layerStack.length === 2 && !state().loading, 'the stack has two layers');
});

it('a Retry keeps a model that was added while the first load failed', async (t: TestContext) => {
  const retry = await failOnce(t, await openIfcx(new Map()), () => {
    window.dispatchEvent(new CustomEvent('ifc-lite:add-model', { detail: renamed('hello-wall.ifcx', 'second-wall.ifcx') }));
  }, 'second-wall.ifcx');
  retry();
  await waitFor(() => Boolean(state().error) || state().layerStack.length === 2, 'the Retry has ended');
  assert.ok(names().includes('second-wall.ifcx'));
  assert.match(state().error ?? '', /Another model was opened in the meantime/);
});

it('#14705 a Retry keeps an edit made since the first load failed', async (t: TestContext) => {
  const retry = await failOnce(t, await openIfcx(new Map()));
  edit('A');
  retry();
  await waitFor(() => Boolean(state().error) || state().layerStack.length === 2, 'the Retry has ended');
  assert.equal(unexported(), 1);
  assert.equal(state().error, resolve('viewerShell.file.ifcxLayerEditedMeanwhile', { name: LAYER }));
});

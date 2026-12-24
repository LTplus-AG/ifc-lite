/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14927: opening files in place of the open models discarded their unexported edits without a question. */
import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { afterEach, describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { cleanup, click, render, settle, waitFor } from '@/test/render.js';
import { slowSample } from '@/test/slow-sample.js';
import { ConfirmDialogHost } from '@/components/ui/confirm-dialog';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { useIfc } from '@/hooks/useIfc';
import { useUnexportedChangesGuard } from '@/hooks/useUnexportedChanges';
import { resolve } from '@/i18n/registry';
import { collectChangedModels } from '@/lib/export/model-changes';
import { unexportedEdits } from '@/lib/export/unexported-edits';
import { loadDemoLayerStack } from '@/lib/layers/demo-stack';
import { getRecentFiles } from '@/lib/recent-files';
import { loadDemoProject } from '@/lib/tours/demo-kit';
import { getOrCreateMutationView } from '@/sdk/adapters/mutation-view';
import { useViewerStore } from '@/store';
import { LayersPanel } from '../layers/LayersPanel.js';
import { ViewportLoadErrorCard } from '../ViewportLoadErrorCard.js';
import { useViewportFileIngestion } from '../useViewportFileIngestion.js';
import { useFileCommands } from './useFileCommands.js';

const OPEN = 'param-slice.ifcx';
const state = () => useViewerStore.getState();
const names = () => [...state().models.values()].map(({ name }) => name);
const stores = () => [...state().models.values()].map(({ ifcDataStore }) => ifcDataStore);
const unexported = () => unexportedEdits().count;
const dialog = () => document.querySelector('[role="alertdialog"]');
const messages = () => getToasts().map(({ message }) => message);
const sample = (name: string, as = name) => new File([new Uint8Array(readFileSync(new URL(`../../../../public/samples/${name}`, import.meta.url)))], as);

let reloadForSettings: () => void;
function Ingestion() {
  const { handleGeometrySettingsReload } = useViewportFileIngestion(useIfc(), { webgpu: { supported: true, checking: false } as never, guard: () => true } as never);
  reloadForSettings = handleGeometrySettingsReload;
  useUnexportedChangesGuard();
  return null;
}
const Host = () => <>{useFileCommands().fileInputs}<Ingestion /><LayersPanel onClose={() => {}} /><ViewportLoadErrorCard /><ConfirmDialogHost /></>;

/** The contents of the open model, which stay until the user has agreed. */
let kept: ReturnType<typeof stores>[number];
/** The viewer with one IFCX model open, and one unexported edit in it unless `edited` is false. */
async function openViewer({ edited = true } = {}): Promise<HTMLElement> {
  const container = render(<Host />);
  act(() => { window.dispatchEvent(new CustomEvent('ifc-lite:load-file', { detail: sample(OPEN) })); });
  await waitFor(() => names().join() === OPEN && stores()[0] !== null && !state().loading, 'the model is open');
  act(() => state().clearLayerStack()); // the Layers panel offers its file input
  [kept] = stores();
  if (edited) edit('A');
  return container;
}
function edit(value: string): void {
  const [id, { ifcDataStore }] = [...state().models][0];
  const { entities } = ifcDataStore!;
  const target = [...entities.expressId].find((entity) => entities.getTypeName(entity) === 'IfcDiscreteAccessory')!;
  getOrCreateMutationView(useViewerStore, id); // as the property editor does before its first edit
  act(() => { state().setProperty(id, target, 'Pset_Test', 'Rating', value); });
  assert.equal(unexported(), 1);
}
async function answer(label: string): Promise<void> {
  await waitFor(() => dialog() !== null || stores()[0] !== kept, 'something happens');
  assert.ok(dialog(), 'the viewer asks before it replaces the open model');
  click([...dialog()!.querySelectorAll('button')].find((button) => button.textContent?.trim() === label)!);
  await settle();
}
const agree = () => answer(resolve('layersPanel.merge.discardEditsConfirm'));

function choose(container: HTMLElement, selector: string, files: File[]): void {
  const input = container.querySelector<HTMLInputElement>(selector);
  assert.ok(input, `${selector} is mounted`);
  Object.defineProperty(input, 'files', { configurable: true, value: files });
  act(() => { input.dispatchEvent(new window.Event('change', { bubbles: true })); });
}
const send = (event: string, detail: unknown) => act(() => { window.dispatchEvent(new CustomEvent(event, { detail })); });
/** Counts the reads of a file. */
function watched(file: File): { file: File; reads: () => number } {
  let reads = 0;
  const { arrayBuffer, slice, stream, text } = file;
  Object.assign(file, {
    arrayBuffer: () => { reads++; return arrayBuffer.call(file); }, slice: (...range: Parameters<File['slice']>) => { reads++; return slice.apply(file, range); },
    stream: () => { reads++; return stream.call(file); }, text: () => { reads++; return text.call(file); },
  });
  return { file, reads: () => reads };
}

afterEach(() => {
  cleanup();
  for (const { id } of getToasts()) dismiss(id);
  localStorage.clear();
  act(() => { state().resetViewerState(); state().clearAllModels(); state().setError(null); });
});

/** `recent`: the opened files are offered as recent ones afterwards. */
const WAYS: { way: string; files: string[]; recent?: true; start: (container: HTMLElement, files: File[]) => void }[] = [
  { way: 'Open with one file', files: ['wall.ifcx'], recent: true, start: (container, files) => choose(container, '#file-input-open', files) },
  { way: 'Open with several files', files: ['wall.ifcx', 'other.ifc'], recent: true, start: (container, files) => choose(container, '#file-input-open', files) },
  { way: 'Open with IFCX files as a stack', files: ['wall.ifcx', 'second.ifcx'], recent: true, start: (container, files) => choose(container, '#file-input-open', files) },
  { way: 'a recent file, a sample or a script', files: ['wall.ifcx'], recent: true, start: (_, [file]) => send('ifc-lite:load-file', file) },
  { way: 'the sample layer stack', files: ['wall.ifcx'], start: (_, files) => send('ifc-lite:load-layer-stack', files) },
  { way: 'the file input of the Layers panel', files: ['wall.ifcx'], start: (container, files) => choose(container, 'input[accept=".ifcx"]', files) },
];

for (const { way, files, recent, start } of WAYS) {
  describe(`Unexported edits and ${way} (#14927)`, () => {
    it('asks before a file is read, and Cancel changes nothing', async () => {
      const container = await openViewer();
      const before = stores();
      const picked = files.map((name) => watched(sample('hello-wall.ifcx', name)));
      start(container, picked.map(({ file }) => file));
      await waitFor(() => dialog() !== null || names().join() !== OPEN || state().loading, 'something happens');
      assert.ok(dialog(), 'the viewer asks');
      assert.ok(dialog()!.textContent?.includes(resolve('layersPanel.merge.discardEditsDescription', { ref: files.join(', '), count: 1 })));
      assert.deepEqual(picked.map(({ reads }) => reads()), files.map(() => 0), 'no file was read');
      await answer('Cancel');
      await settle();
      assert.equal(dialog(), null);
      assert.equal(state().loading, false);
      assert.deepEqual(stores(), before, 'nothing was loaded');
      assert.deepEqual(names(), [OPEN]);
      assert.equal(unexported(), 1);
    });

    it('opens the files once the user agrees', async () => {
      const container = await openViewer();
      start(container, files.map((name) => sample('hello-wall.ifcx', name)));
      await agree();
      const opened = () => state().layerStack.length > 0 ? state().layerStack.map(({ name }) => name) : names();
      await waitFor(() => opened().length >= files.length && !opened().includes(OPEN) && !state().loading, 'the files are open');
      await settle();
      assert.deepEqual(opened().sort(), [...files].sort(), 'every file is loaded, and once');
      assert.equal(unexported(), 0);
      if (recent) assert.deepEqual(getRecentFiles().map(({ name }) => name), [...files, OPEN]);
    });

    it('does not ask without edits', async () => {
      const container = await openViewer({ edited: false });
      start(container, files.map((name) => sample('hello-wall.ifcx', name)));
      await waitFor(() => names().includes('wall.ifcx') && !state().loading, 'the files are open');
      assert.equal(dialog(), null);
      assert.equal(names().includes(OPEN), false);
    });
  });
}

describe('Unexported edits and the buttons that load a sample (#14927)', () => {
  const serve = (t: TestContext) => t.mock.method(globalThis, 'fetch', async () => new Response(await sample('hello-wall.ifcx').arrayBuffer()));

  for (const [what, load] of [['layer stack', loadDemoLayerStack], ['project', loadDemoProject]] as const) {
    it(`the sample ${what} is not loaded on Cancel, and its caller learns it`, async (t: TestContext) => {
      await openViewer();
      const before = stores();
      serve(t);
      const refused = assert.rejects(load(), /The open models stay open/);
      await answer('Cancel');
      await refused;
      assert.deepEqual(stores(), before);
      assert.equal(state().loading, false);
      assert.equal(unexported(), 1);
    });
  }

  it('the sample layer stack is loaded once the user agrees', async (t: TestContext) => {
    await openViewer();
    serve(t);
    const loaded = loadDemoLayerStack();
    await agree();
    await loaded;
    await waitFor(() => state().layerStack.length === 3 && !state().loading, 'the stack is open');
    assert.equal(names().includes(OPEN), false);
    assert.equal(unexported(), 0);
  });
});

it('Open does not ask about an edit that was undone (#14927)', async () => {
  const container = await openViewer();
  const id = [...state().models.keys()][0];
  act(() => state().undo(id));
  const { entities } = state().models.get(id)!.ifcDataStore!;
  const target = [...entities.expressId].find((entity) => entities.getName(entity))!;
  act(() => { state().setAttribute(id, target, 'Name', 'Renamed', entities.getName(target)); });
  assert.equal(unexported(), 1);
  act(() => state().undo(id));
  assert.equal(unexported(), 0);
  choose(container, '#file-input-open', [sample('hello-wall.ifcx')]);
  await waitFor(() => dialog() !== null || (names().join() === 'hello-wall.ifcx' && !state().loading), 'something happens');
  assert.equal(dialog(), null);
});

it('Open drapes a georeferenced image without a question, and the edits stay (#14927)', async () => {
  const container = await openViewer();
  const before = stores();
  choose(container, '#file-input-open', [new File(['no image'], 'ortho.tif'), new File(['1'], 'ortho.tfw')]);
  await waitFor(() => dialog() !== null || messages().length > 0 || state().error !== null, 'something happens');
  assert.equal(dialog(), null);
  assert.deepEqual(stores(), before);
  assert.equal(unexported(), 1);
});

it('Open also asks about an edited schedule that no export can write (#14927)', async () => {
  const container = await openViewer({ edited: false });
  act(() => {
    state().setScheduleData({ hasSchedule: true, workCalendars: [], workSchedules: [], sequences: [], tasks: [{ expressId: 42, globalId: 'task', name: 'Pour',
      isMilestone: false, childGlobalIds: [], productExpressIds: [1], productGlobalIds: [], controllingScheduleGlobalIds: [] }] });
    state().updateTask('task', { name: 'Cast' });
  });
  assert.equal(collectChangedModels(state()).models.length, 0, 'an IFCX model takes no schedule, so the export has nothing to write');
  choose(container, '#file-input-open', [sample('hello-wall.ifcx')]);
  await answer('Cancel');
  assert.deepEqual(names(), [OPEN]);
  assert.deepEqual(state().scheduleData?.tasks.map(({ name }) => name), ['Cast']);
  const leaving = new window.Event('beforeunload', { cancelable: true });
  window.dispatchEvent(leaving);
  assert.equal(leaving.defaultPrevented, true, 'and so does the browser when the page is left');
});

describe('Unexported edits and loading the model again for a geometry setting (#14927)', () => {
  it('asks, and Cancel keeps the edits and the offer to load it again', async () => {
    await openViewer();
    const before = stores();
    act(() => useViewerStore.setState({ geometryModePendingReload: true }));
    act(() => reloadForSettings());
    await answer('Cancel');
    assert.deepEqual(stores(), before);
    assert.equal(unexported(), 1);
    assert.equal(state().geometryModePendingReload, true);

    act(() => reloadForSettings());
    await agree();
    await waitFor(() => names().join() === OPEN && stores()[0] !== null && stores()[0] !== before[0] && !state().loading, 'the model was loaded again');
    assert.equal(unexported(), 0);
    assert.equal(state().geometryModePendingReload, false);
  });

  it('offers it again when an edit made meanwhile refuses the load', async () => {
    await openViewer({ edited: false });
    const before = stores();
    act(() => useViewerStore.setState({ geometryModePendingReload: true, mergeLayersPendingReload: true }));
    act(() => reloadForSettings());
    edit('B');
    await waitFor(() => state().error !== null || stores()[0] !== before[0], 'the load has ended');
    await waitFor(() => state().geometryModePendingReload && state().mergeLayersPendingReload, 'both offers are back');
    assert.deepEqual(stores(), before);
    assert.equal(unexported(), 1);
  });
});

describe('An edit nobody was asked about (#14927)', () => {
  it('is kept when it is made while the question is open', async () => {
    const container = await openViewer();
    const before = stores();
    choose(container, '#file-input-open', [sample('hello-wall.ifcx')]);
    await waitFor(() => dialog() !== null || names().join() !== OPEN, 'something happens');
    assert.ok(dialog(), 'the viewer asks');
    act(() => { const [id, { ifcDataStore }] = [...state().models][0]; state().setProperty(id, ifcDataStore!.entities.expressId[0], 'Pset_Test', 'Rating', 'B'); });
    await agree();
    await waitFor(() => state().error !== null, 'the load has ended');
    assert.ok(state().error!.includes(resolve('viewerShell.file.openEditedMeanwhile', { name: 'hello-wall.ifcx' })));
    assert.deepEqual(stores(), before);
    assert.equal(unexported(), 2);
  });

  for (const files of [['hello-wall.ifcx'], ['hello-wall.ifcx', 'second.ifcx']]) {
    it(`is kept when it is made while ${files.length === 1 ? 'the file' : 'the stack'} is read`, async () => {
      const container = await openViewer({ edited: false });
      const before = stores();
      const { file, release } = slowSample('hello-wall.ifcx');
      choose(container, '#file-input-open', [file, ...files.slice(1).map((name) => sample('hello-wall.ifcx', name))]);
      edit('B');
      release();
      const refused = resolve('viewerShell.file.openEditedMeanwhile', { name: files.join(', ') });
      const saysWhy = () => [...messages(), state().error ?? ''].some((message) => message.includes(refused)); // the error card names the file first
      await waitFor(() => names().join() !== OPEN || saysWhy(), 'the load has ended');
      assert.ok(saysWhy(), 'the viewer says why');
      assert.deepEqual(stores(), before, 'the model stays open');
      assert.equal(unexported(), 1);
    });
  }

  for (const choice of ['Cancel', 'agree'] as const) {
    it(`is asked about when Retry follows a failed load: ${choice}`, async () => {
      const container = await openViewer({ edited: false });
      const before = stores(), whole = sample('hello-wall.ifcx');
      const file = new File([(await whole.text()).slice(0, 20_000)], whole.name); // cut off, so it cannot be read
      const retry = () => [...container.querySelectorAll<HTMLButtonElement>('[data-viewport-load-error-card] button')]
        .find((button) => button.textContent?.trim() === resolve('viewportLighting.container.loadErrorCard.retry'));
      choose(container, '#file-input-open', [file]);
      await waitFor(() => retry() !== undefined && !state().loading && names().join() === OPEN && stores()[0] !== null && stores()[0] !== before[0], 'the load failed, and the old model is open again');
      [kept] = stores();
      for (const read of ['slice', 'arrayBuffer', 'stream', 'text'] as const) Object.defineProperty(file, read, { value: whole[read].bind(whole) });
      Object.defineProperty(file, 'size', { value: whole.size });
      edit('A');
      click(retry()!);
      if (choice === 'Cancel') {
        await answer('Cancel');
        assert.deepEqual(stores(), [kept]);
        assert.equal(unexported(), 1);
        assert.equal(retry(), undefined, 'the offer was used up');
        return;
      }
      await agree();
      await waitFor(() => names().join() === 'hello-wall.ifcx' && !state().loading, 'the file is open');
    });
  }
});

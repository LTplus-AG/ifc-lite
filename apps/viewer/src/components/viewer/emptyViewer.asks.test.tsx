/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14927: an edited schedule can outlive its model, and whatever is opened in the empty viewer then discarded it without a question. */
import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { afterEach, before, describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { initSync } from '@ifc-lite/wasm';
import { cleanup, click, render, settle, waitFor } from '@/test/render.js';
import { ConfirmDialogHost } from '@/components/ui/confirm-dialog';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { useIfc } from '@/hooks/useIfc';
import { retryWebGPU } from '@/hooks/useWebGPU';
import { resolve } from '@/i18n/registry';
import { cacheFileBlobs, recordRecentFiles, useRecentFiles } from '@/lib/recent-files';
import { dispatchSourceDownload, type SourceDownloadItem } from '@/services/sources/source-host';
import { useViewerStore } from '@/store';
import { useViewportFileIngestion } from './useViewportFileIngestion.js';
import { ViewportWelcomeCard } from './ViewportWelcomeCard.js';

const initial = useViewerStore.getState();
const state = () => useViewerStore.getState();
const names = () => [...state().models.values()].map(({ name }) => name);
const tasks = () => state().scheduleData?.tasks.map(({ name }) => name) ?? [];
const dialog = () => document.querySelector('[role="alertdialog"]');
const bytes = () => new Uint8Array(readFileSync(new URL('../../../public/samples/hello-wall.ifcx', import.meta.url)));
const sample = (name: string) => new File([bytes()], name);

/** The empty viewport: the start screen with the hook that carries out its actions. */
function EmptyViewport() {
  const webgpu = { supported: true, checking: false } as const;
  const { fileInputRef, handleFileSelect, handleOpenClick, handleStartBlank, loadWelcomeFile } = useViewportFileIngestion(useIfc(), { webgpu, guard: () => true } as never);
  return <>
    <input id="viewport-files" type="file" multiple ref={fileInputRef} onChange={handleFileSelect} />
    <ViewportWelcomeCard webgpu={webgpu} recentFiles={useRecentFiles()} onOpenClick={() => { void handleOpenClick(); }}
      onStartBlank={() => { void handleStartBlank(); }} loadFile={loadWelcomeFile} />
    <ConfirmDialogHost />
  </>;
}
const press = (...labels: string[]) => {
  const button = [...document.querySelectorAll('button')].find(({ textContent }) => labels.some((label) => textContent?.includes(label)));
  assert.ok(button, `${labels.join(' or ')} is offered`);
  click(button);
};
const choose = (files: File[]) => {
  const input = document.querySelector<HTMLInputElement>('#viewport-files')!;
  Object.defineProperty(input, 'files', { configurable: true, value: files });
  act(() => { input.dispatchEvent(new window.Event('change', { bubbles: true })); });
};

before(async () => {
  Object.defineProperty(navigator, 'gpu', { configurable: true, value: { requestAdapter: async () => ({}) } }); // a blank model needs WebGPU
  assert.equal((await retryWebGPU()).supported, true);
  initSync({ module: readFileSync(new URL('ifc-lite_bg.wasm', import.meta.resolve('@ifc-lite/wasm'))) }); // and the engine, which fetch cannot load here
});
afterEach(async () => {
  cleanup();
  for (const { id } of getToasts()) dismiss(id);
  localStorage.clear();
  useViewerStore.setState(initial, true);
});

/** `opens`: the names of the models that are open afterwards, or null for one model whose name does not matter here. */
const WAYS: { way: string; opens: string[] | null; start: (t: TestContext) => void | Promise<void> }[] = [
  { way: 'the sample on the welcome card', opens: ['building-architecture.ifc'], start: (t) => {
    t.mock.method(globalThis, 'fetch', async () => new Response(bytes()));
    press(resolve('viewportLighting.container.emptyState.loadDemo.explore'), resolve('viewportLighting.container.emptyState.loadDemo.button'));
  } },
  { way: 'a recent file on the welcome card', opens: ['recent.ifcx'], start: async (t) => {
    t.mock.method(globalThis, 'structuredClone', (value: unknown) => value); // it cannot copy the test DOM's File, so the store keeps it as it is
    await cacheFileBlobs([sample('recent.ifcx')]);
    act(() => recordRecentFiles([{ name: 'recent.ifcx', size: 1 }]));
    press('recent.ifcx');
  } },
  { way: 'one picked file', opens: ['one.ifcx'], start: () => choose([sample('one.ifcx')]) },
  { way: 'several picked files', opens: ['one.ifcx', 'two.ifcx'], start: () => choose([sample('one.ifcx'), sample('two.ifcx')]) },
  { way: 'files downloaded from a cloud source', opens: ['cloud.ifcx', 'second.ifcx'], start: async () => {
    await act(async () => dispatchSourceDownload(['cloud.ifcx', 'second.ifcx'].map((name) => ({
      name, buffer: bytes().buffer, sourceFile: { id: name, name }, tag: { provider: 'test', fileId: name },
    }) as unknown as SourceDownloadItem)));
  } },
  { way: 'a blank model', opens: null, start: () => press(resolve('viewportLighting.container.emptyState.startBlank')) },
];

for (const { way, opens, start } of WAYS) {
  describe(`An edited schedule without a model and ${way} (#14927)`, () => {
    const begin = async (t: TestContext, edited: boolean) => {
      render(<EmptyViewport />);
      act(() => useViewerStore.setState({ scheduleIsEdited: edited, scheduleSourceModelId: null,
        scheduleData: { hasSchedule: true, workCalendars: [], workSchedules: [], sequences: [], tasks: [{ expressId: 42, globalId: 'task', name: 'Cast',
          isMilestone: false, childGlobalIds: [], productExpressIds: [], productGlobalIds: [], controllingScheduleGlobalIds: [] }] } }));
      await start(t);
      await waitFor(() => dialog() !== null || tasks().length === 0 || state().models.size > 0, 'something happens');
    };
    const opened = async () => {
      const count = opens?.length ?? 1;
      await waitFor(() => tasks().length === 0 && names().length >= count && !state().loading, 'the files are open');
      if (opens) assert.deepEqual(names().sort(), opens);
      else assert.equal(names().length, count);
    };
    const answer = async (label: string) => {
      assert.ok(dialog(), 'the viewer asks');
      click([...dialog()!.querySelectorAll('button')].find(({ textContent }) => textContent?.trim() === label)!);
      await settle();
    };

    it('asks, and Cancel keeps the schedule', async (t: TestContext) => {
      const logged = t.mock.method(console, 'error', () => {});
      await begin(t, true);
      await answer(resolve('common.cancel'));
      assert.deepEqual(tasks(), ['Cast']);
      assert.deepEqual(names(), []);
      assert.equal(state().loading, false);
      assert.deepEqual(getToasts().map(({ message }) => message), []);
      assert.deepEqual(logged.mock.calls.map(({ arguments: [message] }) => String(message)), []);
    });

    it('opens it once the user agrees', async (t: TestContext) => {
      await begin(t, true);
      await answer(resolve('layersPanel.merge.discardEditsConfirm'));
      await opened();
    });

    it('does not ask when the schedule has no edits', async (t: TestContext) => {
      await begin(t, false);
      assert.equal(dialog(), null);
      await opened();
    });
  });
}

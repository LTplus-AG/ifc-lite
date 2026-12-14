/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { act } from 'react';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { cleanup, click, render, waitFor } from '@/test/render';
import { buildTriangleGlb } from '@/test/triangle-glb';
import { useViewerStore } from '@/store';
import { startWorkflowRun } from '@/lib/flow/run-session';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { resetFeaturesForTest } from '@/lib/features';
import { ViewportWelcomeCard } from '../ViewportWelcomeCard';
import { FederationSetupControlsHost } from '../FederationSetupControlsHost';

afterEach(() => {
  cleanup();
  for (const item of getToasts()) dismiss(item.id);
  useViewerStore.getState().resetViewerState();
  useViewerStore.getState().clearAllModels();
  resetFeaturesForTest();
});

function welcome() {
  return render(<>
    <ViewportWelcomeCard webgpu={{ supported: true, checking: false }} recentFiles={[]}
      onOpenClick={() => assert.fail('expected a setup picker')}
      onStartBlank={() => assert.fail('expected a setup picker')}
      loadFile={async () => assert.fail('unexpected recent or sample file open')} />
    <FederationSetupControlsHost />
  </>);
}

function selectFiles(input: HTMLInputElement, files: File[]) {
  act(() => {
    Object.defineProperty(input, 'files', { configurable: true, value: files });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function button(label: string) {
  return Array.from(document.querySelectorAll('button')).find(el => el.textContent === label);
}

async function openSetup(files: File[], ui = welcome()) {
  const open = button('Reopen federation setup');
  const setup = ui.querySelector<HTMLInputElement>('input[accept=".json,application/json"]');
  assert.ok(open && setup);
  let picked = false;
  setup.onclick = () => { picked = true; };
  click(open);
  assert.ok(picked);
  const slots = files.map(file => ({
    name: file.name, fileSize: file.size, fingerprintHex: null, visible: true, collapsed: false, anchor: false,
  }));
  selectFiles(setup, [new File([JSON.stringify({ formatVersion: 1, slots })], 'job.federation.json')]);
  await waitFor(() => !!button('Choose source files'), 'the setup lists expected model files');
  const dialog = document.querySelector('[role="dialog"]');
  const sources = ui.querySelector<HTMLInputElement>('input[type="file"][multiple]');
  const choose = button('Choose source files');
  assert.ok(sources && choose && dialog);
  return { sources, choose, dialog };
}

it('keeps the saved setup available after cancelling or choosing the wrong source files', async () => {
  const files = ['Architecture.ifc', 'Services.ifc'].map(name => new File(['abc'], name));
  const { sources, choose, dialog } = await openSetup(files);
  assert.match(dialog.textContent ?? '', /Architecture\.ifc.*Services\.ifc/);
  let opens = 0;
  sources.onclick = () => { opens++; };
  click(choose);
  selectFiles(sources, []);
  click(choose);
  assert.equal(opens, 2);
  selectFiles(sources, [new File(['abc'], 'Unrelated.ifc')]);
  await waitFor(() => !!button('Restore federation')?.disabled, 'no matches cannot restore');
  const retry = button('Choose source files');
  assert.ok(retry);
  click(retry);
  selectFiles(sources, files);
  await waitFor(() => button('Restore federation')?.disabled === false, 'same setup can be matched again');
  assert.doesNotMatch(dialog.textContent ?? '', /Missing/);
  const cancel = button('Cancel');
  assert.ok(cancel);
  click(cancel);
  assert.equal(document.querySelector('[role="dialog"]'), null);
});

it('starts federation loads only after Restore, in saved slot order (#13464)', async t => {
  const files = ['Architecture.glb', 'Services.glb'].map((name, i) => new File([buildTriangleGlb(i + 1)], name));
  // Observe the canonical loader even if an early load finishes before review renders.
  const started: string[] = [];
  t.after(useViewerStore.subscribe((state, previous) => {
    if (state.loadingFileName && state.loadingFileName !== previous.loadingFileName) {
      started.push(state.loadingFileName);
    }
  }));
  const { sources, choose } = await openSetup(files);
  click(choose);
  selectFiles(sources, [...files].reverse());
  await waitFor(() => button('Restore federation')?.disabled === false, 'both sources are ready for review');
  assert.deepEqual(started, [], 'matching sources must not start a federation load');
  const restore = button('Restore federation');
  assert.ok(restore);
  click(restore);
  await waitFor(() => !document.querySelector('[role="dialog"]'), 'restore finishes');
  const expected = files.map(file => file.name);
  assert.deepEqual(started, expected);
  assert.deepEqual([...useViewerStore.getState().models.values()].map(model => model.name), expected);
});

it('releases the dialog after a rejected restore and keeps completed models (#13464)', async () => {
  const ui = welcome();
  const files = ['First.glb', 'Second.glb'].map((name, i) => new File([buildTriangleGlb(i + 1)], name));
  const { sources, choose } = await openSetup(files, ui);
  click(choose);
  selectFiles(sources, files);
  await waitFor(() => button('Restore federation')?.disabled === false, 'review is ready');
  const restore = button('Restore federation');
  assert.ok(restore);
  // Take the workflow lease between sequential adds so the second add rejects.
  let workflow: ReturnType<typeof startWorkflowRun> | undefined;
  const stop = useViewerStore.subscribe(state => {
    if (!workflow && state.models.size === 1) workflow = startWorkflowRun();
  });
  try {
    click(restore);
    await waitFor(() => !document.querySelector('[role="dialog"]'), 'a rejected restore closes its review');
  } finally {
    stop();
    workflow?.release();
  }
  assert.deepEqual([...useViewerStore.getState().models.values()].map(model => model.name), ['First.glb']);
  const failure = getToasts().find(item => item.type === 'error' && item.message.includes('A workflow is running'));
  assert.ok(failure);
  assert.match(failure.message, /already loaded remain open/);
  const next = await openSetup(files.slice(1), ui);
  assert.equal(next.choose.disabled, false, 'another restore can start without a page reload');
  const cancel = button('Cancel');
  assert.ok(cancel);
  click(cancel);
  assert.equal(document.querySelector('[role="dialog"]'), null);
});

it('hides the setup picker when the host switches federation setup off', () => {
  resetFeaturesForTest({ default: 'all', disable: ['files.federation-setup'] });
  welcome();
  assert.equal(button('Reopen federation setup'), undefined);
});

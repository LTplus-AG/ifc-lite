/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { hook, skip } from '@/test/blank-ifc-loader-harness';
import { buildTriangleGlb } from '@/test/triangle-glb';
import { cleanup, render, settle } from '@/test/render';
import { useViewerStore } from '@/store';
import { getRecentFiles, recordRecentFiles } from '@/lib/recent-files';
import { createModelLoadActivity, installModelLoadCanceller } from '@/hooks/modelLoadCanceller';
import { ViewportWelcome } from './ViewportWelcome';

function welcome() {
  return render(<ViewportWelcome
    webgpu={{ supported: true, checking: false }}
    onOpenClick={() => {}} onStartBlank={() => {}} loadFile={async () => {}}
  />);
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

function expectReturning(screen: HTMLElement) {
  assert.doesNotMatch(screen.textContent ?? '', /Explore sample building|Select a wall|New here\?/i);
  assert.match(screen.textContent ?? '', /Demo project/);
  assert.match(screen.textContent ?? '', /Open model file/);
  assert.ok(screen.querySelector('a[href="https://ifclite.dev"]'));
}

function completeFederatedLoad() {
  act(() => {
    const added = createModelLoadActivity('added.ifc');
    const release = installModelLoadCanceller('federated', () => {}, () => null, added);
    added.published = true;
    release();
  });
}

it('recovers from a full storage quota and respects cross-tab history resets (#13463)', t => {
  const key = 'ifc-lite:has-loaded-model';
  const screen = welcome();
  const write = localStorage.setItem.bind(localStorage);
  const quota = t.mock.method(localStorage, 'setItem', (name: string, value: string) => {
    if (name === key) throw new DOMException('Full', 'QuotaExceededError');
    write(name, value);
  });
  completeFederatedLoad();
  expectReturning(screen);
  cleanup();
  localStorage.clear();
  window.dispatchEvent(new StorageEvent('storage', { key: null, storageArea: localStorage }));
  const reopened = welcome();
  assert.match(reopened.textContent ?? '', /Explore sample building/);

  completeFederatedLoad();
  expectReturning(reopened);
  quota.mock.restore();
  completeFederatedLoad();
  assert.equal(localStorage.getItem(key), '1');
  act(() => {
    localStorage.removeItem(key);
    window.dispatchEvent(new StorageEvent('storage', { key, storageArea: localStorage }));
  });
  assert.match(reopened.textContent ?? '', /Explore sample building/);
});

it('a completed load without a Recent entry ends onboarding even after closing the model', { skip }, async () => {
  assert.ok(hook);
  const screen = welcome();
  assert.match(screen.textContent ?? '', /Explore sample building/);
  assert.match(screen.textContent ?? '', /New here\?/);
  const file = new File([buildTriangleGlb(7)], 'linked.glb');
  await act(async () => hook!.loadFile(file, { kind: 'primary', modelId: 'linked' }));
  assert.equal(useViewerStore.getState().models.get('linked')?.loadState, 'complete');
  assert.deepEqual(getRecentFiles(), []);
  expectReturning(screen);
  cleanup();
  useViewerStore.getState().resetViewerState();
  useViewerStore.getState().clearAllModels();
  expectReturning(welcome());
});

it('a failed or cancelled first pick keeps the invitation until a federated load succeeds', async () => {
  const screen = welcome();
  act(() => recordRecentFiles([{ name: 'broken.ifc', size: 12 }]));
  const failed = createModelLoadActivity('broken.ifc');
  const finish = installModelLoadCanceller('primary', () => {}, () => null, failed);
  failed.fail('invalid input');
  finish();
  const cancel = installModelLoadCanceller('primary', () => {}, () => null, createModelLoadActivity('next.ifc'));
  useViewerStore.getState().activeLoadCanceller?.();
  cancel();
  await settle();
  assert.match(screen.textContent ?? '', /broken.ifc/);
  assert.match(screen.textContent ?? '', /Explore sample building/);
  completeFederatedLoad();
  expectReturning(screen);
});

it('ignores broken Recent rows when deciding whether to show onboarding (#13463)', async () => {
  const key = 'ifc-lite:recent-files';
  const invalid = [
    null,
    { name: {}, size: 4, timestamp: 1 },
    { name: 'missing-size.ifc', timestamp: 1 },
    { name: 'invalid-date.ifc', size: 4, timestamp: -1e20 },
  ];
  localStorage.setItem(key, JSON.stringify(invalid));
  const screen = welcome();
  await settle();
  assert.match(screen.textContent ?? '', /Explore sample building/);
  assert.deepEqual(getRecentFiles(), []);

  const valid = { name: 'prior.ifc', size: 23, timestamp: 1 };
  act(() => {
    localStorage.setItem(key, JSON.stringify([...invalid, valid]));
    window.dispatchEvent(new StorageEvent('storage', { key, storageArea: localStorage }));
  });
  await settle();
  assert.match(screen.textContent ?? '', /prior\.ifc/);
  expectReturning(screen);
});

it('respects Recent entries saved before the completion flag existed', async () => {
  localStorage.setItem('ifc-lite:recent-files', JSON.stringify([{ name: 'prior.ifc', size: 23, timestamp: 1 }]));
  const screen = welcome();
  await settle();
  assert.match(screen.textContent ?? '', /prior.ifc/);
  expectReturning(screen);
  // A cross-tab clear must discard the pre-marker fallback and its visible row (#13463).
  act(() => {
    localStorage.clear();
    window.dispatchEvent(new StorageEvent('storage', { key: null, storageArea: localStorage }));
  });
  assert.doesNotMatch(screen.textContent ?? '', /prior.ifc/);
  assert.match(screen.textContent ?? '', /Explore sample building/);
  assert.match(screen.textContent ?? '', /New here\?/);
});

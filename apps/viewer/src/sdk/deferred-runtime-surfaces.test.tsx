/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { act, useLayoutEffect, type ReactNode } from 'react';
import { createBimContext, type BimContext } from '@ifc-lite/sdk';
import { cleanup, click, press, render, waitFor } from '@/test/render';
import { openSettings } from '@/lib/settings/open-settings';
import { useViewerStore } from '@/store';
import { ExtensionHostService } from '@/services/extensions/host';
import { LocalBackend } from './local-backend';
import type { ViewerRuntimeLoader } from './DeferredRuntimeProviders';

const runtime = await import('./DeferredRuntimeProviders.js').catch(() => null);
const settings = await import('@/components/viewer/settings/SettingsDialogHost.js').catch(() => null);

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  useViewerStore.getState().setFlavorDialogRequested(false);
  useViewerStore.getState().setSearchModalOpen(false);
  useViewerStore.setState({ pendingColorUpdates: null });
});

function coldViewer(children: ReactNode, bim = {} as BimContext) {
  assert.ok(runtime, 'the deferred runtime provider is available (#12983)');
  const { DeferredRuntimeProviders } = runtime;
  const extensions = new ExtensionHostService({ sdk: bim });
  type RuntimeModule = Awaited<ReturnType<ViewerRuntimeLoader>>;
  let commitRuntime!: (module: RuntimeModule) => void;
  let failRuntime!: (error: Error) => void;
  const promise = new Promise<RuntimeModule>((resolve, reject) => {
    commitRuntime = resolve;
    failRuntime = reject;
  });
  let requested = false;
  localStorage.setItem('ifc-lite:has-installed-extensions', '0');
  localStorage.setItem('ifc-lite:has-custom-flavor', '0');
  render(<DeferredRuntimeProviders loadRuntime={() => { requested = true; return promise; }}>
    {children}
  </DeferredRuntimeProviders>);
  return {
    requested: () => requested,
    reject: failRuntime,
    commit: () => commitRuntime({
      ViewerRuntimeBoot: ({ onUpdate }) => {
        useLayoutEffect(() => { onUpdate({ bim, extensions, revision: 0 }); }, [onUpdate]);
        return null;
      },
    }),
    dispose: () => extensions.dispose(),
  };
}

function closeDialog() {
  const button = Array.from(document.querySelectorAll('[role="dialog"] button'))
    .find((candidate) => candidate.textContent?.trim() === 'Close');
  assert.ok(button, 'the open dialog is dismissible');
  click(button);
}

it('opens Profiles with a fresh provider after the dialog module was cached (#12983)', async () => {
  const { FlavorDialogHost } = await import('@/components/extensions/FlavorDialogHost.js');
  const visible = () => document.querySelector('[role="dialog"]')?.textContent?.includes('Profiles') ?? false;

  for (let mount = 0; mount < 2; mount++) {
    const viewer = coldViewer(<FlavorDialogHost />);
    try {
      assert.equal(viewer.requested(), false);
      act(() => useViewerStore.getState().setFlavorDialogRequested(true));
      await waitFor(viewer.requested, 'Profiles requests this provider');
      assert.equal(visible(), false);
      viewer.commit();
      await waitFor(visible, 'Profiles renders after the extension host commits');
      closeDialog();
      await waitFor(() => !visible(), 'Profiles closes');
    } finally {
      cleanup();
      await viewer.dispose();
    }
  }
});

it('opens Privacy through the production Settings host after runtime commit (#12983)', async () => {
  assert.ok(settings, 'the production Settings host is available');
  const { SettingsDialogHost } = settings;
  const viewer = coldViewer(<SettingsDialogHost />);
  const visible = () => document.querySelector('[data-settings-dialog]')?.textContent?.includes('Action log') ?? false;
  try {
    act(() => openSettings('privacy'));
    await waitFor(viewer.requested, 'Settings requests the runtime');
    assert.equal(visible(), false);
    viewer.commit();
    await waitFor(visible, 'Privacy renders after the runtime commits');
    closeDialog();
    await waitFor(() => !visible(), 'Settings closes');
    act(() => openSettings('privacy'));
    await waitFor(visible, 'Settings reopens on Privacy');
  } finally {
    cleanup();
    await viewer.dispose();
  }
});

it('Reset Colors waits for the cold runtime before clearing overrides (#12983)', async () => {
  const { ElementsTab } = await import('@/components/viewer/ribbon/tabs/ElementsTab.js');
  const colors = new Map<number, [number, number, number, number]>([[7, [1, 0, 0, 1]]]);
  useViewerStore.getState().setPendingColorUpdates(colors);
  const viewer = coldViewer(<ElementsTab />, createBimContext({ backend: new LocalBackend(useViewerStore) }));
  try {
    const reset = document.querySelector('[data-command-id="vis:reset-colors"]');
    assert.ok(reset, 'the ribbon exposes Reset Colors');
    click(reset);
    await waitFor(viewer.requested, 'Reset Colors requests runtime activation');
    assert.deepEqual(useViewerStore.getState().pendingColorUpdates, colors, 'the action waits for BIM context');
    viewer.commit();
    await waitFor(() => useViewerStore.getState().pendingColorUpdates?.size === 0, 'the SDK reset clears overrides');
  } finally {
    cleanup();
    await viewer.dispose();
  }
});

it('Libraries shows an activation failure and Search remains dismissible (#12983)', async () => {
  const { SearchModal } = await import('@/components/viewer/SearchModal.js');
  // Keep the failure visible after the tab has already spent its reload attempt.
  sessionStorage.setItem('ifclite:chunk-skew-reload-ts', String(Date.now()));
  useViewerStore.getState().setSearchModalTab('libraries');
  useViewerStore.getState().setSearchModalOpen(true);
  const viewer = coldViewer(<SearchModal />);
  try {
    await waitFor(viewer.requested, 'Libraries requests the runtime');
    viewer.reject(new TypeError('Failed to fetch dynamically imported module: runtime'));
    await waitFor(() => document.body.textContent?.includes('Libraries could not be loaded') ?? false,
      'Libraries shows a local error');
    const dialog = document.body.querySelector('[role="dialog"]');
    assert.ok(dialog);
    press(dialog, 'Escape');
    await waitFor(() => !useViewerStore.getState().searchModalOpen, 'Escape still dismisses Search');
  } finally {
    cleanup();
    await viewer.dispose();
  }
});

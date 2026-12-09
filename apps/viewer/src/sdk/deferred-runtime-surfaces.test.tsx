/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { act, useLayoutEffect, type ReactNode } from 'react';
import type { BimContext } from '@ifc-lite/sdk';
import { cleanup, click, render, waitFor } from '@/test/render';
import { openSettings } from '@/lib/settings/open-settings';
import { useViewerStore } from '@/store';
import { ExtensionHostService } from '@/services/extensions/host';
import type { ViewerRuntimeLoader } from './DeferredRuntimeProviders';

const runtime = await import('./DeferredRuntimeProviders.js').catch(() => null);
const settings = await import('@/components/viewer/settings/SettingsDialogHost.js').catch(() => null);

afterEach(() => {
  cleanup();
  localStorage.clear();
  useViewerStore.getState().setFlavorDialogRequested(false);
});

function coldViewer(children: ReactNode) {
  assert.ok(runtime, 'the deferred runtime provider is available (#12983)');
  const { DeferredRuntimeProviders } = runtime;
  const bim = {} as BimContext;
  const extensions = new ExtensionHostService({ sdk: bim });
  type RuntimeModule = Awaited<ReturnType<ViewerRuntimeLoader>>;
  let commitRuntime!: (module: RuntimeModule) => void;
  const promise = new Promise<RuntimeModule>((resolve) => { commitRuntime = resolve; });
  let requested = false;
  localStorage.setItem('ifc-lite:has-installed-extensions', '0');
  localStorage.setItem('ifc-lite:has-custom-flavor', '0');
  render(<DeferredRuntimeProviders loadRuntime={() => { requested = true; return promise; }}>
    {children}
  </DeferredRuntimeProviders>);
  return {
    requested: () => requested,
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

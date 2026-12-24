/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it } from 'node:test';
import { act } from 'react';
import type { Renderer } from '@ifc-lite/renderer';
import type { BimContext } from '@ifc-lite/sdk';
import { loadFailureReporter } from '@/hooks/ingest/loadFailureReport.js';
import { loadUnboundedIfc } from '@/hooks/ingest/unboundedIfcLoad.js';
import { setLocale } from '@/i18n';
import { resetFeaturesForTest } from '@/lib/features';
import { EVENT_OPEN_SETTINGS, type OpenSettingsDetail } from '@/lib/settings/open-settings.js';
import { setGlobalRendererRef } from '@/lib/renderer-ref.js';
import { ExtensionHostContext } from '@/sdk/extension-host-context.js';
import { ExtensionHostService } from '@/services/extensions/host.js';
import { useViewerStore } from '@/store';
import { cleanup, click, render, waitFor } from '@/test/render.js';
import { SettingsDialogHost } from './settings/SettingsDialog.js';
import { ViewportLoadErrorCard } from './ViewportLoadErrorCard.js';

const GIB = 1024 ** 3;
const report = loadFailureReporter(undefined, { fail: message => message }, () => {}, undefined);
const button = (label: string) => [...document.querySelectorAll('button')].find(each => each.textContent === label);

/** Loads a file while the browser reports this storage. */
async function load(estimate: StorageEstimate): Promise<void> {
  Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: async () => ({}), estimate: async () => estimate } });
  await act(() => loadUnboundedIfc({
    file: new File(['ISO-10303-21;'], 'large.ifc'), modelId: 'large', signal: new AbortController().signal, isCurrent: () => true,
    begin: () => {}, publish: () => {}, settle: () => {}, onError: report,
  }));
}

beforeEach(() => {
  setLocale('en');
  Object.defineProperty(navigator, 'gpu', { configurable: true, value: {} });
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class {
    onmessage?: (event: MessageEvent) => void;
    postMessage({ id }: { id: number }) { this.onmessage?.(new MessageEvent('message', { data: { id, ok: true, supported: true } })); }
    terminate() {}
  } });
  setGlobalRendererRef({ current: { getGPUDevice: () => ({}), getPipeline: () => ({}) } as unknown as Renderer });
});
afterEach(() => {
  cleanup();
  resetFeaturesForTest();
  setGlobalRendererRef(null);
  useViewerStore.getState().setError(null);
  for (const name of ['gpu', 'storage']) Reflect.deleteProperty(navigator, name);
  Reflect.deleteProperty(globalThis, 'Worker');
});

it('#14851 a large file that does not fit leads to the page that frees space, and the Retry stays', async () => {
  render(<ViewportLoadErrorCard />);
  await load({ quota: 0.9 * GIB, usage: 0.7 * GIB });
  assert.match(document.body.textContent!, /needs 512 MiB of browser storage/);
  assert.ok(button('Retry'));
  const opened: unknown[] = [];
  const listen = (event: Event) => opened.push((event as CustomEvent<OpenSettingsDetail>).detail.section);
  window.addEventListener(EVENT_OPEN_SETTINGS, listen);
  click(button('Stored models')!);
  window.removeEventListener(EVENT_OPEN_SETTINGS, listen);
  assert.deepEqual(opened, ['privacy']);

  await load({});
  assert.match(document.body.textContent!, /could not be checked/);
  assert.equal(button('Stored models'), undefined, 'freeing space does not help here');
});

it('#14851 the button leads there also when the deployment has analytics and extensions off', async () => {
  resetFeaturesForTest({ default: 'all', disable: ['privacy.analytics', 'automate.extensions'] });
  const host = new ExtensionHostService({ sdk: {} as BimContext });
  try {
    render(<ExtensionHostContext.Provider value={host}><ViewportLoadErrorCard /><SettingsDialogHost /></ExtensionHostContext.Provider>);
    await load({ quota: 0.9 * GIB, usage: 0.7 * GIB });
    click(button('Stored models')!);
    await waitFor(() => document.querySelector('[data-settings-dialog]') !== null, 'Settings opens');
    const page = document.querySelector('[data-settings-dialog] [role="tabpanel"][data-state="active"]')?.textContent ?? '';
    assert.ok(page.includes('Clear stored models'), `the page has the button, but shows: ${page.slice(0, 80)}`);
    assert.equal(page.includes('Action log'), false, 'nothing of the extensions');
  } finally {
    cleanup();
    await host.dispose();
  }
});

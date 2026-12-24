/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14938: what the user reads when a file of the app is missing and the connection drops, the site
 * goes back to an older version, or the caller has a message of its own. ./missing-file.test.tsx has the rule itself.
 */

import '@/test/setup-dom.js';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { WASM_ASSET_UNAVAILABLE_EVENT } from '@ifc-lite/geometry';
import { SourceWriteBackDialog } from '@/components/sources/SourceWriteBackDialog';
import { SourcesPanelHost } from '@/components/sources/SourcesPanelHost';
import { StaleDeploymentNotice } from '@/components/StaleDeploymentNotice';
import { Toaster } from '@/components/ui/toast';
import { createLazyExportDialog } from '@/components/viewer/toolbar/lazy-export-dialog';
import { resolve } from '@/i18n/registry';
import { SourceHost } from '@/services/sources/source-host';
import { registerBuiltInSourceProvidersLoader, SourceHostContext } from '@/services/sources/source-host-context';
import { useViewerStore } from '@/store';
import { cleanup, click, render, settle } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { __setChunkReloadPendingForTests, installChunkVersionSkewRecovery } from './chunk-version-skew.js';
import { describeMissingFile, surfaceStaleDeployment } from './missing-file.js';
import { __resetStaleDeploymentForTests } from './stale-deployment.js';
import { installWasmVersionSkewRecovery } from './wasm-version-skew.js';

const OWN = '/assets/dpl_own/main-aaaa.js';
const page = (entry: string) => `<!doctype html><html><head><meta name="ifclite-viewer" content="app"><script type="module" src="${entry}"></script></head></html>`;
const WASM_404 = "failed to fetch Wasm: 404 Not Found fetching 'https://viewer.example/assets/ifc_lite_context_bg-DGIhe_QG.wasm'";
const text = (key: Parameters<typeof resolve>[0]) => resolve(key);

const initial = useViewerStore.getState();
const realFetch = globalThis.fetch;
let site: () => Response | Promise<Response>;
const newer = () => { site = () => new Response(page('/assets/dpl_new/main-bbbb.js')); };
const openModel = () => useViewerStore.setState(fixtureModels(fixtureModel('m')));
const reload = mock.method(window.location, 'reload', () => {});

before(() => {
  Object.defineProperty(window.navigator, 'userActivation', { configurable: true, value: { hasBeenActive: false, isActive: false } });
  const entry = document.createElement('script');
  entry.setAttribute('type', 'module');
  entry.setAttribute('src', OWN);
  document.head.append(entry);
  installWasmVersionSkewRecovery();
  installChunkVersionSkewRecovery();
});
beforeEach(() => {
  site = () => new Response(page(OWN));
  globalThis.fetch = (async () => site()) as typeof fetch;
});
afterEach(async () => {
  await settle();
  cleanup();
  globalThis.fetch = realFetch;
  reload.mock.resetCalls();
  sessionStorage.clear();
  __setChunkReloadPendingForTests(null);
  __resetStaleDeploymentForTests();
  useViewerStore.setState(initial, true);
});

const preloadError = (payload: Error) => { window.dispatchEvent(Object.assign(new Event('vite:preloadError', { cancelable: true }), { payload })); };
const FAILURES: Record<string, () => void> = {
  'an engine binary': () => { window.dispatchEvent(new CustomEvent(WASM_ASSET_UNAVAILABLE_EVENT, { detail: { message: WASM_404, kind: 'wasm-asset' } })); },
  'a worker script': () => { window.dispatchEvent(new CustomEvent(WASM_ASSET_UNAVAILABLE_EVENT, { detail: { message: '', kind: 'worker-script' } })); },
  'a lazy chunk': () => preloadError(new TypeError('Failed to fetch dynamically imported module: /assets/x.js')),
};
const fail = async (how: string) => {
  act(() => FAILURES[how]());
  await settle();
};
const notice = (ui: HTMLElement) => ui.querySelector('[role="alert"]');
const buttons = (ui: HTMLElement) => [...ui.querySelectorAll('button')].map((b) => b.textContent?.trim());

describe('#14938 the connection drops while the site is asked for its version', () => {
  let online = true;
  const dropping = (t: { mock: typeof mock }, request: () => Promise<Response> | Response) => {
    online = true;
    t.mock.getter(window.navigator, 'onLine', () => online);
    site = () => { online = false; return request(); };
  };

  for (const how of Object.keys(FAILURES)) {
    it(`${how} is missing: the notice speaks of the connection`, async (t) => {
      dropping(t, () => Promise.reject(new TypeError('Failed to fetch')));
      const ui = render(<StaleDeploymentNotice />);
      await fail(how);
      assert.ok(notice(ui)?.textContent?.includes(text('viewerShell.staleDeployment.offline')));
    });
  }

  it('right after a newer version was found: no reload into nowhere', async (t) => {
    dropping(t, () => new Response(page('/assets/dpl_new/main-bbbb.js')));
    const ui = render(<StaleDeploymentNotice />);
    await fail('an engine binary');
    assert.equal(reload.mock.callCount(), 0);
    assert.ok(notice(ui)?.textContent?.includes(text('viewerShell.staleDeployment.offline')));
  });

  it('a load that failed is left to the notice', async (t) => {
    dropping(t, () => Promise.reject(new TypeError('Failed to fetch')));
    const ui = render(<StaleDeploymentNotice />);
    await act(async () => { assert.equal(await surfaceStaleDeployment(new Error(WASM_404)), true); });
    assert.ok(notice(ui)?.textContent?.includes(text('viewerShell.staleDeployment.offline')));
  });
});

describe('#14938 the site goes back to the version of this tab after a newer one was announced', () => {
  const announced = async () => {
    newer();
    openModel();
    const ui = render(<StaleDeploymentNotice />);
    await fail('a lazy chunk');
    assert.ok(notice(ui)?.textContent?.includes(text('viewerShell.staleDeployment.notice')));
    return ui;
  };

  it('no longer offers the reload', async () => {
    const ui = await announced();
    site = () => new Response(page(OWN));
    await fail('a lazy chunk');
    assert.ok(notice(ui)?.textContent?.includes(text('viewerShell.missingFile.message')));
    assert.deepEqual(buttons(ui), [text('viewportLighting.container.loadErrorCard.dismiss')]);
  });

  it('takes the offer back as well when the caller shows the failure itself', async () => {
    const ui = await announced();
    site = () => new Response(page(OWN));
    describeMissingFile(new Error(WASM_404));
    await settle();
    assert.equal(notice(ui), null);
  });

  it('keeps the offer when nobody can say which version is live', async () => {
    const ui = await announced();
    site = () => new Response('', { status: 503 });
    await fail('a lazy chunk');
    assert.ok(notice(ui)?.textContent?.includes(text('viewerShell.staleDeployment.notice')));
  });
});

describe('#14938 one message where the caller says itself that its code is missing', () => {
  const gone = () => new TypeError('Failed to fetch dynamically imported module: /assets/x.js');
  /** Vite reports the import, then the caller gets the same error. */
  const missing = async () => { const error = gone(); preloadError(error); throw error; };
  const own = (label: Parameters<typeof resolve>[0]) => resolve('viewerShell.chunkError.loadFailed', { label: text(label) });
  const host = () => { const created = new SourceHost(); registerBuiltInSourceProvidersLoader(created, missing); return created; };
  const Export = createLazyExportDialog(missing);
  const CALLERS = {
    'an export dialog': { label: 'ribbon.file.exportGroup', open: () => <><Toaster /><Export surface="ribbon" trigger={<button data-open>Export</button>} /></> },
    'the sources panel': { label: 'sources.sourcesPanel.title', open: () => <SourceHostContext.Provider value={host()}><SourcesPanelHost onClose={() => {}} /></SourceHostContext.Provider> },
    'the dialog that saves to a source': { label: 'sources.writeBack.open', open: () => <SourceHostContext.Provider value={host()}><SourceWriteBackDialog modelId="m" onClose={() => {}} /></SourceHostContext.Provider> },
  } as const;

  for (const [what, { label, open }] of Object.entries(CALLERS)) {
    const start = async () => {
      openModel();
      const ui = render(<><div data-notice><StaleDeploymentNotice /></div>{open()}</>);
      const button = ui.querySelector('[data-open]');
      if (button) click(button);
      await settle();
      assert.ok(document.body.textContent?.includes(own(label)), 'its own message');
      return ui.querySelector('[data-notice]')?.textContent ?? '';
    };

    it(`${what}: no general notice beside it`, async () => {
      assert.equal(await start(), '');
    });

    it(`${what}: a newer version is still offered`, async () => {
      newer();
      assert.ok((await start()).includes(text('viewerShell.staleDeployment.notice')));
    });
  }
});

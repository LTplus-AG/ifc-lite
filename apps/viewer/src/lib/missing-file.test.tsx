/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14702: a file of the app that does not load never takes the open work away.
 * Runs the recoveries the viewer installs at boot; only the network, the page's entry script
 * and `location.reload` are replaced.
 */

import '@/test/setup-dom.js';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { WASM_ASSET_UNAVAILABLE_EVENT } from '@ifc-lite/geometry';
import { StaleDeploymentNotice } from '@/components/StaleDeploymentNotice';
import { resolve } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { cleanup, click, render, settle, type } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { installWasmVersionSkewRecovery } from './wasm-version-skew.js';
import { __setChunkReloadPendingForTests, installChunkVersionSkewRecovery } from './chunk-version-skew.js';
import { __resetEntriesForTests } from './open-work.js';
import { __resetStaleDeploymentForTests } from './stale-deployment.js';

const OWN = '/assets/dpl_own/main-aaaa.js';
const page = (entry: string) => `<!doctype html><html><head><script type="module" crossorigin src="${entry}"></script></head><body></body></html>`;
const WASM_404 = "failed to fetch Wasm: 404 Not Found fetching 'https://viewer.example/assets/ifc_lite_context_bg-DGIhe_QG.wasm'";

const initial = useViewerStore.getState();
const realFetch = globalThis.fetch;
let requests: Array<{ url: string; init: RequestInit | undefined }> = [];
let site: () => Response | Promise<Response> = () => new Response(page(OWN));
const reload = mock.method(window.location, 'reload', () => {});

before(() => {
  const entry = document.createElement('script');
  entry.setAttribute('type', 'module');
  entry.setAttribute('src', OWN);
  // Set before it is attached and never fetched: happy-dom does not load scripts here.
  document.head.append(entry);
  installWasmVersionSkewRecovery();
  installChunkVersionSkewRecovery();
});
beforeEach(() => {
  requests = [];
  site = () => new Response(page(OWN));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), init });
    return site();
  }) as typeof fetch;
});
afterEach(async () => {
  await settle();
  cleanup();
  globalThis.fetch = realFetch;
  reload.mock.resetCalls();
  sessionStorage.clear();
  __setChunkReloadPendingForTests(null);
  __resetStaleDeploymentForTests();
  __resetEntriesForTests();
  useViewerStore.setState(initial, true);
});

const newer = () => { site = () => new Response(page('/assets/dpl_new/main-bbbb.js')); };
const openModel = () => useViewerStore.setState(fixtureModels(fixtureModel('m')));

function preloadError(payload: Error): void {
  const event = new Event('vite:preloadError', { cancelable: true });
  window.dispatchEvent(Object.assign(event, { payload }));
  assert.equal(event.defaultPrevented, false, 'the import still rejects');
}

/** Every way a missing file reaches the recovery without its caller. */
const FAILURES: Record<string, () => void> = {
  'an engine binary, unhandled': () => {
    const event = new Event('unhandledrejection');
    window.dispatchEvent(Object.assign(event, { reason: new TypeError(WASM_404) }));
  },
  'an engine binary, reported by the engine': () => {
    window.dispatchEvent(new CustomEvent(WASM_ASSET_UNAVAILABLE_EVENT, { detail: { message: WASM_404, kind: 'wasm-asset' } }));
  },
  'a worker script': () => {
    window.dispatchEvent(new CustomEvent(WASM_ASSET_UNAVAILABLE_EVENT, { detail: { message: '', kind: 'worker-script' } }));
  },
  // Vite wraps `import(glue).then(start)` whole, so this is how the live page heard of its missing engine.
  'an engine binary started right after its lazy import': () => preloadError(new Error(WASM_404)),
  'a lazy chunk': () => preloadError(new TypeError('Failed to fetch dynamically imported module: /assets/x.js')),
};
const fail = async (how: string) => {
  act(() => FAILURES[how]());
  await settle();
};
const notice = (ui: HTMLElement) => ui.querySelector('[role="alert"]');
const buttons = (ui: HTMLElement) => [...ui.querySelectorAll('button')].map((b) => b.textContent?.trim());
const text = (key: Parameters<typeof resolve>[0]) => resolve(key);

for (const how of Object.keys(FAILURES)) {
  describe(`#14702 ${how} is missing`, () => {
    it('same version, model open: no reload and no advice to reload, and every repeat says so', async () => {
      openModel();
      const ui = render(<StaleDeploymentNotice />);
      for (let i = 0; i < 3; i++) {
        await fail(how);
        assert.equal(reload.mock.callCount(), 0);
        assert.equal(notice(ui)?.textContent?.includes(text('viewerShell.missingFile.message')), true, `failure ${i + 1} is announced`);
        assert.deepEqual(buttons(ui), [text('viewportLighting.container.loadErrorCard.dismiss')]);
        const close = ui.querySelector('button');
        assert.ok(close);
        click(close);
        assert.equal(notice(ui), null);
      }
      assert.equal(useViewerStore.getState().models.size, 1);
    });

    it('same version, nothing open: no reload either', async () => {
      const ui = render(<StaleDeploymentNotice />);
      await fail(how);
      assert.equal(reload.mock.callCount(), 0);
      assert.ok(notice(ui)?.textContent?.includes(text('viewerShell.missingFile.message')));
    });

    it('newer version, model open: offers the reload and leaves it to the user', async () => {
      newer();
      openModel();
      const ui = render(<StaleDeploymentNotice />);
      await fail(how);
      assert.equal(reload.mock.callCount(), 0);
      assert.ok(notice(ui)?.textContent?.includes(text('viewerShell.staleDeployment.notice')));
      assert.deepEqual(buttons(ui), [text('viewerShell.chunkError.reload')]);
      assert.equal(notice(ui)?.textContent?.includes(text('viewerShell.staleDeployment.unsaved')), false, 'there are no changes to lose');
    });

    it('newer version, nothing open: reloads once, then asks', async () => {
      newer();
      const ui = render(<StaleDeploymentNotice />);
      await fail(how);
      assert.equal(reload.mock.callCount(), 1);
      // The reloaded page fails again within the minute: sessionStorage survives, module memory does not.
      __setChunkReloadPendingForTests(null);
      await fail(how);
      assert.equal(reload.mock.callCount(), 1);
      assert.ok(notice(ui)?.textContent?.includes(text('viewerShell.staleDeployment.notice')));
    });

    it('offline: neither asks the site nor reloads, though a newer version is live and nothing is open', async (t) => {
      newer();
      t.mock.getter(window.navigator, 'onLine', () => false);
      const ui = render(<StaleDeploymentNotice />);
      await fail(how);
      assert.equal(requests.length, 0);
      assert.equal(reload.mock.callCount(), 0);
      assert.ok(notice(ui)?.textContent?.includes(text('viewerShell.staleDeployment.offline')));
    });

    for (const [what, answer] of Object.entries({
      'the request fails': () => Promise.reject(new TypeError('Failed to fetch')),
      'the site answers with an error': () => new Response('no', { status: 503 }),
      'the page is not the viewer (a sign-in or proxy page)': () => new Response('<html><body>Sign in</body></html>'),
    })) {
      it(`unknown version, ${what}: no reload`, async () => {
        site = answer;
        const ui = render(<StaleDeploymentNotice />);
        await fail(how);
        assert.equal(reload.mock.callCount(), 0);
        assert.ok(notice(ui)?.textContent?.includes(text('viewerShell.missingFile.message')));
      });
    }
  });
}

describe('#14702 what counts as open', () => {
  for (const [what, open] of Object.entries({
    'a load in progress': { loading: true },
    'geometry still streaming': { geometryStreamingActive: true },
    'surroundings being loaded': { siteContextAbort: new AbortController() },
  })) {
    it(`${what} is not reloaded away`, async () => {
      newer();
      useViewerStore.setState(open);
      const ui = render(<StaleDeploymentNotice />);
      await fail('an engine binary, unhandled');
      assert.equal(reload.mock.callCount(), 0);
      assert.ok(notice(ui)?.textContent?.includes(text('viewerShell.staleDeployment.notice')));
    });
  }

  const bcfProject = { version: '3.0' as const, topics: new Map() };
  for (const [what, draft] of Object.entries({
    'a script with unsaved edits': { scriptEditorDirty: true },
    'a flow with unsaved edits': { flowDirty: true },
    'a BCF project the browser refused to store': { bcfProject, bcfAutosaveStatus: 'quota' as const },
  })) {
    it(`${what} needs no model to count, and the notice says it would be lost`, async () => {
      newer();
      useViewerStore.setState(draft);
      const ui = render(<StaleDeploymentNotice />);
      await fail('an engine binary, unhandled');
      assert.equal(reload.mock.callCount(), 0);
      assert.ok(notice(ui)?.textContent?.includes(text('viewerShell.staleDeployment.unsaved')));
    });
  }

  it('something entered in any editor counts, for example the name of a new list', async () => {
    newer();
    const ui = render(<><StaleDeploymentNotice /><input aria-label="Name" onKeyDown={(event) => event.stopPropagation()} /></>);
    type(ui.querySelector('input')!, 'Doors');
    await fail('an engine binary, unhandled');
    assert.equal(reload.mock.callCount(), 0);
    assert.ok(notice(ui)?.textContent?.includes(text('viewerShell.staleDeployment.notice')));
  });

  it('a stored BCF project and a picked file do not', async () => {
    newer();
    useViewerStore.setState({ bcfProject, bcfAutosaveStatus: 'saved' });
    const ui = render(<input type="file" />);
    ui.querySelector('input')!.dispatchEvent(new Event('change', { bubbles: true }));
    await fail('an engine binary, unhandled');
    assert.equal(reload.mock.callCount(), 1);
  });

  it('a model opened while the version is being checked counts', async () => {
    let answer!: (response: Response) => void;
    site = () => new Promise((done) => { answer = done; });
    await fail('an engine binary, unhandled');
    openModel();
    answer(new Response(page('/assets/dpl_new/main-bbbb.js')));
    await settle();
    assert.equal(reload.mock.callCount(), 0);
  });

  it('unsaved changes are named in the notice', async () => {
    newer();
    useViewerStore.setState({
      ...fixtureModels(fixtureModel('m')),
      georefMutations: new Map([['m', { mapConversion: { eastings: 1 } }]]),
    });
    const ui = render(<StaleDeploymentNotice />);
    await fail('an engine binary, unhandled');
    assert.equal(reload.mock.callCount(), 0);
    assert.ok(notice(ui)?.textContent?.includes(text('viewerShell.staleDeployment.unsaved')));
  });
});

it('#14702 asks the live site: no cookie that pins the old version, no cache', async () => {
  await fail('an engine binary, unhandled');
  assert.equal(requests.length, 1);
  assert.equal(new URL(requests[0].url).pathname, '/');
  assert.equal(requests[0].init?.credentials, 'omit');
  assert.equal(requests[0].init?.cache, 'no-store');
});

it('#14702 a stylesheet that only missed its preload is still prevented at once, and says nothing', async () => {
  openModel();
  const ui = render(<StaleDeploymentNotice />);
  const event = new Event('vite:preloadError', { cancelable: true });
  window.dispatchEvent(Object.assign(event, { payload: new Error('Unable to preload CSS for /assets/panel.css') }));
  assert.equal(event.defaultPrevented, true);
  await settle();
  assert.equal(notice(ui), null);
  assert.equal(reload.mock.callCount(), 0);
});

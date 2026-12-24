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
import { readFile } from 'node:fs/promises';
import { act } from 'react';
import { WASM_ASSET_UNAVAILABLE_EVENT } from '@ifc-lite/geometry';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import { StaleDeploymentNotice } from '@/components/StaleDeploymentNotice';
import { resolve } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { cleanup, click, press, render, settle, type } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { installWasmVersionSkewRecovery } from './wasm-version-skew.js';
import { __setChunkReloadPendingForTests, installChunkVersionSkewRecovery } from './chunk-version-skew.js';
import { describeMissingFile } from './missing-file.js';
import { __resetStaleDeploymentForTests } from './stale-deployment.js';

const OWN = '/assets/dpl_own/main-aaaa.js';
const page = (entry: string) => `<!doctype html><html><head><meta name="ifclite-viewer" content="app"><script type="module" crossorigin src="${entry}"></script></head><body></body></html>`;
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
  used = false;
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
  useViewerStore.setState(initial, true);
});

const newer = () => { site = () => new Response(page('/assets/dpl_new/main-bbbb.js')); };
const openModel = () => useViewerStore.setState(fixtureModels(fixtureModel('m')));

function preloadError(payload: Error): void {
  const event = new Event('vite:preloadError', { cancelable: true });
  window.dispatchEvent(Object.assign(event, { payload }));
  assert.equal(event.defaultPrevented, false, 'the import still rejects');
}

/** Whether the user clicked or typed on this page since it opened. happy-dom does not know, like an old browser. */
let used: boolean | undefined;
Object.defineProperty(window.navigator, 'userActivation', { configurable: true, get: () => used === undefined ? undefined : { hasBeenActive: used, isActive: false } });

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
  'a lazy chunk answered with a web page, in Safari': () => preloadError(new TypeError("'text/html' is not a valid JavaScript MIME type for module script '/assets/x.js'.")),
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
      'a sign-in page with its own scripts': () => new Response('<html><head><script type="module" src="/signin/app-cccc.js"></script></head><body>Sign in</body></html>'),
      'the request is sent on to another page': () => Object.defineProperty(new Response(page('/assets/dpl_new/main-bbbb.js')), 'redirected', { value: true }),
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

describe('#14702 a script and an engine binary missing at the same moment', () => {
  for (const order of [['a lazy chunk', 'an engine binary, unhandled'], ['an engine binary, unhandled', 'a lazy chunk']]) {
    it(`reload the page once: ${order.join(', then ')}`, async () => {
      newer();
      const ui = render(<StaleDeploymentNotice />);
      act(() => { for (const how of order) FAILURES[how](); });
      await settle();
      assert.equal(reload.mock.callCount(), 1);
      assert.equal(notice(ui), null, 'the page is about to go');
    });
  }
});

for (const how of Object.keys(FAILURES)) {
  it(`#14702 ${how} is missing and the reload does not happen: the notice offers it after a while`, async (t) => {
    newer();
    const ui = render(<StaleDeploymentNotice />);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    await fail(how);
    await fail(how);
    assert.equal(reload.mock.callCount(), 1);
    assert.equal(notice(ui), null, 'the page may still go');
    act(() => t.mock.timers.tick(10_000));
    assert.ok(notice(ui)?.textContent?.includes(text('viewerShell.staleDeployment.notice')));
    assert.deepEqual(buttons(ui), [text('viewerShell.chunkError.reload')]);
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

  for (const [what, value] of Object.entries({
    'a page the user clicked or typed on, for example the name of a new list': true,
    'a browser that does not say whether the page was used': undefined,
  })) {
    it(`${what} is not reloaded`, async () => {
      newer();
      used = value;
      const ui = render(<StaleDeploymentNotice />);
      await fail('an engine binary, unhandled');
      assert.equal(reload.mock.callCount(), 0);
      assert.ok(notice(ui)?.textContent?.includes(text('viewerShell.staleDeployment.notice')));
      assert.ok(notice(ui)?.textContent?.includes(text('viewerShell.staleDeployment.unsavedEntries')), 'nobody can tell what is half entered, so the notice says it in general');
      assert.equal(notice(ui)?.textContent?.includes(text('viewerShell.staleDeployment.unsaved')), false, 'no change is known to be lost');
    });
  }

  // The button stops its click, as menus do: the notice has to hear of it all the same.
  for (const [what, use] of Object.entries<(field: HTMLInputElement, add: HTMLButtonElement) => void>({
    typed: (field) => type(field, 'Walls'),
    'made with a click, like a new clash category': (_, add) => click(add),
    'made with a key': (_, add) => press(add, 'Delete'),
  })) {
    it(`an entry ${what} while the notice is up is named too`, async () => {
      newer();
      openModel();
      const ui = render(<><StaleDeploymentNotice /><input aria-label="Name" /><button data-add onClick={(event) => event.stopPropagation()}>Add</button></>);
      await fail('an engine binary, unhandled');
      const warned = () => notice(ui)?.textContent?.includes(text('viewerShell.staleDeployment.unsavedEntries'));
      assert.equal(warned(), false, 'the page was not used yet');
      used = true;
      const field = ui.querySelector('input');
      const add = ui.querySelector<HTMLButtonElement>('[data-add]');
      assert.ok(field && add);
      use(field, add);
      assert.equal(warned(), true);
    });
  }

  it('a stored BCF project does not', async () => {
    newer();
    useViewerStore.setState({ bcfProject, bcfAutosaveStatus: 'saved' });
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
    assert.equal(notice(ui)?.textContent?.includes(text('viewerShell.staleDeployment.unsavedEntries')), false, 'one sentence is enough');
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

describe('#14702 code that loaded and then failed is not a missing file', () => {
  for (const error of [
    new ReferenceError('setup is not defined'),
    new TypeError("Cannot read properties of undefined (reading 'x')"),
    new SyntaxError("The requested module './ok.js' does not provide an export named 'q'"),
    new Error('Module load rejected'),
  ]) {
    it(`${error.name}: ${error.message}`, async () => {
      newer();
      const ui = render(<StaleDeploymentNotice />);
      preloadError(error);
      await settle();
      assert.equal(requests.length, 0);
      assert.equal(reload.mock.callCount(), 0);
      assert.equal(notice(ui), null);
    });
  }
});

it('#14702 the page this app is served from is recognized as the viewer', async () => {
  const html = await readFile('index.html');
  site = () => new Response(html);
  openModel();
  const ui = render(<StaleDeploymentNotice />);
  await fail('an engine binary, unhandled');
  assert.ok(notice(ui)?.textContent?.includes(text('viewerShell.staleDeployment.notice')), 'its entry script differs from this tab, so it is a newer version');
});

describe('#14702 a failure its caller shows', () => {
  const OTHER_404 = WASM_404.replace('context_bg-DGIhe_QG', 'bg-B8xkQ2aa');
  const broadcast = (message: string) => window.dispatchEvent(new CustomEvent(WASM_ASSET_UNAVAILABLE_EVENT, { detail: { message, kind: 'wasm-asset' } }));

  it('is not announced a second time, also when the caller wrapped its text', async () => {
    const ui = render(<StaleDeploymentNotice />);
    act(() => { broadcast(WASM_404); });
    assert.equal(describeMissingFile(new Error(`Surroundings failed: ${WASM_404}`)), text('viewerShell.missingFile.message'));
    await settle();
    assert.equal(notice(ui), null);
  });

  it('does not hide another file that fails at the same moment', async () => {
    const ui = render(<StaleDeploymentNotice />);
    describeMissingFile(new Error(WASM_404));
    act(() => { broadcast(OTHER_404); });
    await settle();
    assert.ok(notice(ui)?.textContent?.includes(text('viewerShell.missingFile.message')));
  });

  it('is known by the error itself where a browser names no file, as Safari does', async () => {
    const shown = new TypeError('Importing a module script failed.');
    const Panel = () => { throw shown; };
    const ui = render(<><StaleDeploymentNotice /><ChunkErrorBoundary label="Lists panel"><Panel /></ChunkErrorBoundary></>);
    preloadError(shown);
    await settle();
    assert.equal(ui.querySelectorAll('[role="alert"]').length, 1, 'only the panel says so');
    preloadError(new TypeError('Importing a module script failed.'));
    const again = render(<ChunkErrorBoundary label="Lists panel"><Panel /></ChunkErrorBoundary>);
    await settle();
    assert.ok(again.querySelector('[role="alert"]'));
    assert.equal(ui.querySelectorAll('[role="alert"]').length, 2, 'the other file has its notice');
  });
});

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A missing engine file is left out of error tracking only when the page is about to reload by itself.
 * Uses the real version check and the real rule for open work; only the network is replaced.
 */

import '@/test/setup-dom.js';
import { afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { StaleDeploymentNotice } from '@/components/StaleDeploymentNotice';
import { useViewerStore } from '@/store';
import { cleanup, render } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { checkLiveVersion, lastLiveVersion } from './live-version.js';
import { shouldSuppressWasmSkewNoise } from './wasm-version-skew.js';

const initial = useViewerStore.getState();
const realFetch = globalThis.fetch;
const page = (entry: string) => `<!doctype html><html><head><meta name="ifclite-viewer" content="app"><script type="module" src="${entry}"></script></head></html>`;
const siteAnswers = (response: Response) => { globalThis.fetch = (async () => response) as typeof fetch; return checkLiveVersion(); };

/** What the load that failed hands to error tracking. */
const FAILURES = {
  'an engine binary': "failed to fetch Wasm: 404 Not Found fetching 'https://viewer.example/assets/ifc-lite_bg-DGIhe_QG.wasm'",
  'a worker script': 'Geometry worker script failed to load (possibly a stale deployment)',
};
const leftOut = () => Object.fromEntries(Object.entries(FAILURES).map(([name, value]) =>
  [name, shouldSuppressWasmSkewNoise({ event: '$exception', properties: { $exception_list: [{ value }] } })]));
const REPORTED = { 'an engine binary': false, 'a worker script': false };

before(() => {
  Object.defineProperty(window.navigator, 'userActivation', { configurable: true, value: { hasBeenActive: false, isActive: false } });
  const entry = document.createElement('script');
  entry.setAttribute('type', 'module');
  entry.setAttribute('src', '/assets/main-aaaa.js');
  document.head.append(entry);
});
beforeEach(() => { render(<StaleDeploymentNotice />); });
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  sessionStorage.clear();
  useViewerStore.setState(initial, true);
});

describe('a missing engine file in error tracking', () => {
  // First: the page has not checked anything yet.
  it('is reported while nobody has asked which version is live', () => {
    assert.equal(lastLiveVersion(), null);
    assert.deepEqual(leftOut(), REPORTED);
  });

  it('is left out when a newer version is live and nothing is open: the page reloads by itself', async () => {
    assert.equal(await siteAnswers(new Response(page('/assets/main-bbbb.js'))), 'newer');
    assert.deepEqual(leftOut(), { 'an engine binary': true, 'a worker script': true });
  });

  it('is reported when a newer version is live and a model is open: the page stays', async () => {
    assert.equal(await siteAnswers(new Response(page('/assets/main-bbbb.js'))), 'newer');
    act(() => useViewerStore.setState(fixtureModels(fixtureModel('m'))));
    assert.deepEqual(leftOut(), REPORTED);
  });

  it('is reported when nobody can say which version is live: nothing is reloaded', async () => {
    assert.equal(await siteAnswers(new Response('', { status: 503 })), 'unknown');
    assert.deepEqual(leftOut(), REPORTED);
  });

  it('is reported when the live version lacks the file itself', async () => {
    assert.equal(await siteAnswers(new Response(page('/assets/main-aaaa.js'))), 'same');
    assert.deepEqual(leftOut(), REPORTED);
  });
});

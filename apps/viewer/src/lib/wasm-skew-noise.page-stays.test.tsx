/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A missing engine file is left out of error tracking only while the page really reloads by itself.
 * Runs the recovery the viewer installs at boot and its real event filter; only the network and `location.reload` are replaced.
 */

import '@/test/setup-dom.js';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { WASM_ASSET_UNAVAILABLE_EVENT } from '@ifc-lite/geometry';
import { StaleDeploymentNotice } from '@/components/StaleDeploymentNotice';
import { useViewerStore } from '@/store';
import { cleanup, render, settle } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { beforeSend } from './analytics.js';
import { __setChunkReloadPendingForTests } from './chunk-version-skew.js';
import { installWasmVersionSkewRecovery } from './wasm-version-skew.js';

const initial = useViewerStore.getState();
const realFetch = globalThis.fetch;
const reload = mock.method(window.location, 'reload', () => {});
const page = (entry: string) => () => new Response(`<!doctype html><html><head><meta name="ifclite-viewer" content="app"><script type="module" src="${entry}"></script></head></html>`);
const NEWER = page('/assets/main-bbbb.js');
const SAME = page('/assets/main-aaaa.js');
const UNKNOWN = () => new Response('', { status: 503 });
const siteAnswers = (answer: () => Response) => { globalThis.fetch = (async () => answer()) as typeof fetch; };
const openModel = () => act(() => useViewerStore.setState(fixtureModels(fixtureModel('m'))));
const closeModel = () => act(() => useViewerStore.setState(initial, true));

/** What the engine says, and the error the failed load hands to error tracking. */
const FAILURES = {
  'an engine binary': { kind: 'wasm', text: "failed to fetch Wasm: 404 Not Found fetching 'https://viewer.example/assets/ifc-lite_bg-DGIhe_QG.wasm'" },
  'a worker script': { kind: 'worker-script', text: 'Geometry worker script failed to load (possibly a stale deployment)' },
};

before(() => {
  Object.defineProperty(window.navigator, 'userActivation', { configurable: true, value: { hasBeenActive: false, isActive: false } });
  const entry = document.createElement('script');
  entry.setAttribute('type', 'module');
  entry.setAttribute('src', '/assets/main-aaaa.js');
  document.head.append(entry);
  installWasmVersionSkewRecovery();
});
beforeEach(() => { render(<StaleDeploymentNotice />); });
afterEach(async () => {
  await settle();
  cleanup();
  globalThis.fetch = realFetch;
  reload.mock.resetCalls();
  sessionStorage.clear();
  __setChunkReloadPendingForTests(null);
  useViewerStore.setState(initial, true);
});

const isReported = (text: string) => beforeSend({ event: '$exception', properties: { $exception_list: [{ value: text }] } }) !== null;

describe('several engine files are missing at once: error tracking', () => {
  const texts = [
    ...['ifc-lite_bg-DGIhe_QG', 'ifc_lite_context_bg-Ab12', 'manifold-Cd34'].map((file) => `failed to fetch Wasm: 404 Not Found fetching 'https://viewer.example/assets/${file}.wasm'`),
    ...Object.values(FAILURES).map(({ text }) => text),
  ];
  const allFail = async () => {
    for (const { kind, text } of Object.values(FAILURES)) window.dispatchEvent(new CustomEvent(WASM_ASSET_UNAVAILABLE_EVENT, { detail: { kind, message: text } }));
    for (const message of texts) window.dispatchEvent(new CustomEvent(WASM_ASSET_UNAVAILABLE_EVENT, { detail: { kind: 'wasm', message } }));
    await settle();
  };

  it('hears of none during the one reload, and of all when that reload did not help', async () => {
    siteAnswers(NEWER);
    await allFail();
    assert.equal(reload.mock.callCount(), 1);
    assert.deepEqual(texts.map(isReported), texts.map(() => false), 'during the reload');
    __setChunkReloadPendingForTests(null); // module memory does not survive a reload, sessionStorage does
    await allFail();
    assert.equal(reload.mock.callCount(), 1);
    assert.deepEqual(texts.map(isReported), texts.map(() => true), 'after the reload');
  });
});

for (const [what, { kind, text }] of Object.entries(FAILURES)) {
  const fails = () => { window.dispatchEvent(new CustomEvent(WASM_ASSET_UNAVAILABLE_EVENT, { detail: { kind, message: text } })); };
  const reported = () => isReported(text);

  describe(`${what} is missing: error tracking`, () => {
    it('hears nothing while the page reloads onto a newer version', async () => {
      siteAnswers(NEWER);
      fails();
      await settle();
      assert.equal(reload.mock.callCount(), 1);
      assert.equal(reported(), false);
    });

    it('hears of it again when the reloaded page fails too', async () => {
      siteAnswers(NEWER);
      fails();
      await settle();
      __setChunkReloadPendingForTests(null); // module memory does not survive a reload, sessionStorage does
      fails();
      await settle();
      assert.equal(reload.mock.callCount(), 1);
      assert.equal(reported(), true);
    });

    it('hears of it when a model is open: the page stays', async () => {
      siteAnswers(NEWER);
      openModel();
      fails();
      await settle();
      assert.equal(reload.mock.callCount(), 0);
      assert.equal(reported(), true);
    });

    for (const [answer, now] of [['the version of this tab again', SAME], ['nothing usable', UNKNOWN]] as const) {
      it(`hears of it when a newer version was live before, but the site now answers ${answer}`, async () => {
        siteAnswers(NEWER);
        openModel();
        fails();
        await settle();
        closeModel();
        siteAnswers(now);
        fails();
        assert.equal(reported(), true, 'while the check runs');
        await settle();
        assert.equal(reload.mock.callCount(), 0);
        assert.equal(reported(), true, 'after the check');
      });
    }
  });
}

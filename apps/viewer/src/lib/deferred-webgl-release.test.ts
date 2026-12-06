/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { useViewerStore } from '@/store';
import { runOrDeferWebglRelease } from './deferred-webgl-release.js';

afterEach(() => {
  useViewerStore.getState().setLoading(false);
});

describe('runOrDeferWebglRelease', () => {
  it('runs release synchronously when no model load is in flight', () => {
    useViewerStore.getState().setLoading(false);
    let calls = 0;
    runOrDeferWebglRelease(() => { calls++; });
    assert.equal(calls, 1);
  });

  it('defers release while loading is true and runs once loading finishes', async () => {
    useViewerStore.getState().setLoading(true);
    let calls = 0;
    runOrDeferWebglRelease(() => { calls++; });
    assert.equal(calls, 0, 'must not block synchronously during an active model load');

    useViewerStore.getState().setLoading(false);
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(calls, 1, 'must release deterministically once loading finishes');
  });

  it('does not fire mid-load if another model starts loading within the settle window', async () => {
    useViewerStore.getState().setLoading(true);
    let calls = 0;
    runOrDeferWebglRelease(() => { calls++; });

    useViewerStore.getState().setLoading(false);
    await new Promise((r) => setTimeout(r, 15));
    useViewerStore.getState().setLoading(true);
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(calls, 0, 're-checks loading state before flushing WebGL during a rapid reload');

    useViewerStore.getState().setLoading(false);
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(calls, 1);
  });

  it('stays deferred across long loads (> 3 s) and releases once loading settles', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    useViewerStore.getState().setLoading(true);
    let calls = 0;
    runOrDeferWebglRelease(() => { calls++; });

    t.mock.timers.tick(10_000);
    assert.equal(calls, 0, 'must not force WebGL context loss mid-load on models taking > 3 s');

    useViewerStore.getState().setLoading(false);
    t.mock.timers.tick(49);
    assert.equal(calls, 0, 'must wait for the settle window after loading clears');

    t.mock.timers.tick(1);
    assert.equal(calls, 1, 'must release once loading finishes and settles');
  });
});

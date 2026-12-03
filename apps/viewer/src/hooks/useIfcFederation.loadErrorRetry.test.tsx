/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #5851 review, BLOCKER — confirmed repro: after a primary model A loads,
 * `lastLoadRetry` is left over from A's own successful `loadFile` call
 * (nothing cleared it on success). A federated failure (`loadFederatedIfcx`
 * / `addIfcxOverlays`) called `showLoadError` without ever touching
 * `lastLoadRetry`, so the card's Retry button silently replayed A's load
 * instead of the failed federated add.
 *
 * Root-cause fix: `showLoadError` takes `retry` as a REQUIRED argument, so
 * a call site cannot show an error without deciding what Retry does, and
 * `setError(null)` now clears
 * `lastLoadRetry` whenever `error` is cleared — so a stale retry from an
 * unrelated success can never survive to sit next to the next error.
 *
 * This test drives the real hook (not a source grep): seeds a "stale
 * primary retry" the way an old bug would have left one behind, drives a
 * real federated failure through `loadFederatedIfcx`, and asserts the
 * published retry is the FEDERATED one: it re-composes the same stack and
 * reproduces the federated failure, never the stale primary load. Since
 * #12217 the composition is itself a `loadFile` call, so the real loader runs.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { waitFor } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { useIfcFederation } from './useIfcFederation.js';
import { useIfcLoader } from './useIfcLoader.js';

/** Detected as IFCX by its leading `{` (see `packages/ifcx/detectFormat`), but not valid JSON — a real, deterministic composition failure with no wasm engine involved. */
function badIfcxFile(name: string): File {
  return new File(['{ this is not valid json'], name, { type: 'application/json' });
}

let loadFileCalls = 0;
let hookApi: ReturnType<typeof useIfcFederation> | null = null;
function Probe(): null {
  const { loadFile } = useIfcLoader();
  hookApi = useIfcFederation((...args: Parameters<typeof loadFile>) => { loadFileCalls += 1; return loadFile(...args); });
  return null;
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(async () => {
  loadFileCalls = 0;
  hookApi = null;
  useViewerStore.getState().resetViewerState();
  useViewerStore.getState().clearAllModels();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<Probe />));
  assert.ok(hookApi);
});

afterEach(async () => {
  const current = root;
  root = null;
  if (current) await act(async () => current.unmount());
  container?.remove();
  container = null;
});

describe('federated load-error retry (#5851 review, BLOCKER)', () => {
  it('a federated failure overwrites a stale retry left by a prior successful primary load, and Retry re-composes the same stack', async () => {
    // Seed the exact stale state a pre-fix successful `loadFile("A", ...)`
    // would have left behind: `lastLoadRetry` pointing at re-running A.
    let staleRetryCalls = 0;
    act(() => useViewerStore.setState({
      error: null,
      lastLoadRetry: () => { staleRetryCalls += 1; },
    }));

    await act(async () => hookApi!.loadFederatedIfcx([badIfcxFile('overlay.ifcx')]));

    // loadFile's classified message for an unreadable file, the same as a single IFCX gets.
    const failure = /not in the expected format/;
    assert.match(useViewerStore.getState().error ?? '', failure);
    const retry = useViewerStore.getState().lastLoadRetry;
    assert.equal(typeof retry, 'function', 'the federated failure published its own retry');

    act(() => useViewerStore.setState({ error: null }));
    act(() => { retry!(); });

    await waitFor(() => useViewerStore.getState().error !== null, 'the federated retry reproduces the federated failure');
    assert.match(useViewerStore.getState().error ?? '', failure, 'retry replayed the FEDERATED add, not something else');
    assert.equal(staleRetryCalls, 0, 'the stale primary-load retry was overwritten, never called');
    assert.equal(loadFileCalls, 2, 'the failed composition and its Retry: each is one loadFile call, never the stale primary load');
  });

  it('addIfcxOverlays with no base model publishes a retry that re-runs the SAME overlay add, not loadFile', async () => {
    let staleRetryCalls = 0;
    act(() => useViewerStore.setState({
      error: null,
      ifcDataStore: null,
      lastLoadRetry: () => { staleRetryCalls += 1; },
    }));

    await act(async () => hookApi!.addIfcxOverlays([badIfcxFile('overlay.ifcx')]));

    assert.match(useViewerStore.getState().error ?? '', /no IFCX model loaded/);
    const retry = useViewerStore.getState().lastLoadRetry;
    assert.equal(typeof retry, 'function');

    act(() => useViewerStore.setState({ error: null }));
    act(() => { retry!(); });

    await waitFor(() => useViewerStore.getState().error !== null, 'retrying addIfcxOverlays reproduces its own failure');
    assert.match(useViewerStore.getState().error ?? '', /no IFCX model loaded/);
    assert.equal(staleRetryCalls, 0);
    assert.equal(loadFileCalls, 0, 'no base model: nothing was loaded');
  });

  it('#12402 suppresses Retry when the publishing caller owns the no-base overlay add', async () => {
    await act(async () => hookApi!.addIfcxOverlays([badIfcxFile('overlay.ifcx')], { offerRetry: false }));

    assert.match(useViewerStore.getState().error ?? '', /no IFCX model loaded/);
    assert.equal(useViewerStore.getState().lastLoadRetry, null);
    assert.equal(loadFileCalls, 0);
  });
});

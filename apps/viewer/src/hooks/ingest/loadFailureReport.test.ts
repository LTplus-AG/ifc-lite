/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useViewerStore } from '@/store';
import type { FederatedModel } from '@/store/types';
import { isStaleDeploymentLoadFailure, noteStaleDeploymentLoadFailure } from '@/lib/reload-resume';
import { __resetStaleDeploymentForTests } from '@/lib/stale-deployment';
import { announceOrShowFailure, failedPlaceholderDiscard, loadFailureReporter } from './loadFailureReport.js';
import { planReplacedSceneRestore, type ReplacedScene } from './primaryReplacement.js';

const activity = { fail: (message: string) => message };

afterEach(() => {
  useViewerStore.setState({ error: null, lastLoadRetry: null, models: new Map() });
});

function placeholderRow(id: string, sourceFile: File | undefined, overrides: Partial<FederatedModel> = {}): FederatedModel {
  return {
    id,
    name: sourceFile?.name ?? 'model',
    ifcDataStore: null,
    geometryResult: null,
    visible: true,
    collapsed: false,
    schemaVersion: 'IFC4',
    loadedAt: 0,
    fileSize: sourceFile?.size ?? 0,
    ...(sourceFile ? { sourceFile } : {}),
    idOffset: 0,
    maxExpressId: 0,
    loadState: 'error',
    loadError: 'failed',
    ...overrides,
  } as unknown as FederatedModel;
}

describe('announceOrShowFailure', () => {
  const missingChunk = new TypeError('Failed to fetch dynamically imported module: /assets/x.js');
  const settle = async (err: unknown, resumable: File | undefined, stale = false) => {
    let cards = 0;
    // Offline is an announced failure that asks no site.
    const online = Object.getOwnPropertyDescriptor(navigator, 'onLine');
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    try {
      const reported = await announceOrShowFailure(err, resumable, () => stale, () => { cards += 1; });
      return { reported, cards };
    } finally {
      if (online) Object.defineProperty(navigator, 'onLine', online);
      else Reflect.deleteProperty(navigator, 'onLine');
      __resetStaleDeploymentForTests();
    }
  };

  it('leaves an announced failure to the notice and remembers the file for the reload', async () => {
    const file = new File(['ifc'], 'a.ifc');
    assert.deepEqual(await settle(missingChunk, file), { reported: true, cards: 0 });
    assert.equal(isStaleDeploymentLoadFailure(file), true);
  });

  it('shows the card for a composition, which no reload reopens, and for any other failure', async () => {
    const file = new File(['ifc'], 'b.ifc');
    assert.deepEqual(await settle(missingChunk, undefined), { reported: true, cards: 1 });
    assert.deepEqual(await settle(new Error('bad file'), file), { reported: true, cards: 1 });
    assert.equal(isStaleDeploymentLoadFailure(file), false);
  });

  it('reports nothing for a load that was replaced during the check', async () => {
    const file = new File(['ifc'], 'c.ifc');
    assert.deepEqual(await settle(missingChunk, file, true), { reported: false, cards: 0 });
    assert.equal(isStaleDeploymentLoadFailure(file), false);
  });
});

describe('loadFailureReporter Retry', () => {
  it('re-runs the load by default', () => {
    const retryThisLoad = () => {};
    loadFailureReporter(undefined, activity, retryThisLoad, undefined)('failed', 'geometry_processing');
    assert.equal(useViewerStore.getState().lastLoadRetry, retryThisLoad);
  });

  it('offers no Retry when the browser lacks WebAssembly SIMD (#10784): the load would fail the same way', () => {
    loadFailureReporter(undefined, activity, () => {}, undefined)('no SIMD', 'wasm_simd_unsupported');
    assert.equal(useViewerStore.getState().error, 'no SIMD', 'the caller already worded it');
    assert.equal(useViewerStore.getState().lastLoadRetry, null);
  });

  it('explains a raw SIMD compile failure a format branch passed under its own code', () => {
    const raw = 'LAZ parsing failed: WebAssembly.compileStreaming(): Compiling function #74 failed: Wasm SIMD unsupported @+117554';
    loadFailureReporter(undefined, activity, () => {}, undefined)(raw, 'laz_parse_failed');
    assert.match(useViewerStore.getState().error ?? '', /can't run the WebAssembly SIMD instructions/);
    assert.equal(useViewerStore.getState().lastLoadRetry, null);
  });
});

it('#14702 failed surroundings tell their caller, never that the open model could not be loaded', () => {
  const told: string[] = [];
  loadFailureReporter(undefined, activity, () => {}, (message) => told.push(message), true)('no buildings', 'wasm_engine_load');
  assert.deepEqual(told, ['no buildings']);
  assert.equal(useViewerStore.getState().error, null);
  assert.equal(useViewerStore.getState().lastLoadRetry, null);
});

describe('failedPlaceholderDiscard and planReplacedSceneRestore with prepared sources', () => {
  it('removes an empty failed primary placeholder whose sourceFile was replaced by preparation', () => {
    const original = new File(['{}'], 'city.json');
    const prepared = new File(['glb'], 'site-context-buildings.glb', { type: 'model/gltf-binary' });
    const discard = failedPlaceholderDiscard('ctx-1');
    useViewerStore.setState({ models: new Map([['ctx-1', placeholderRow('ctx-1', prepared)]]) });

    discard(original, prepared);
    assert.equal(useViewerStore.getState().models.has('ctx-1'), false);
  });

  it('preserves a row now owned by another load (different file, original file, or fileless)', () => {
    const original = new File(['{}'], 'city.json');
    const prepared = new File(['glb'], 'site-context-buildings.glb', { type: 'model/gltf-binary' });
    const replacement = new File(['ifc'], 'other.ifc');
    const discard = failedPlaceholderDiscard('ctx-shared');

    for (const ownerFile of [replacement, original, undefined]) {
      useViewerStore.setState({ models: new Map([['ctx-shared', placeholderRow('ctx-shared', ownerFile)]]) });
      discard(original, prepared);
      assert.equal(useViewerStore.getState().models.has('ctx-shared'), true, `must keep row owned by ${ownerFile?.name ?? 'fileless'}`);
      assert.equal(useViewerStore.getState().models.get('ctx-shared')?.sourceFile, ownerFile);
    }
  });

  it('preserves cancelled rows even when the prepared sourceFile matches', () => {
    const original = new File(['{}'], 'city.json');
    const prepared = new File(['glb'], 'site-context-buildings.glb', { type: 'model/gltf-binary' });
    const discard = failedPlaceholderDiscard('ctx-cancel');
    useViewerStore.setState({
      models: new Map([['ctx-cancel', placeholderRow('ctx-cancel', prepared, { loadError: 'cancelled' })]]),
    });

    discard(original, prepared);
    assert.equal(useViewerStore.getState().models.has('ctx-cancel'), true);
  });

  it('preserves original stale-deployment resume semantics in both failedPlaceholderDiscard and planReplacedSceneRestore', () => {
    const original = new File(['{}'], 'city.json');
    const prepared = new File(['glb'], 'site-context-buildings.glb', { type: 'model/gltf-binary' });
    const prior: ReplacedScene = [{
      id: 'prior-1', name: 'prior.ifc', visible: true, collapsed: false, loadedAt: 1,
      source: { file: new File(['ifc'], 'prior.ifc') }, options: {},
    }];
    noteStaleDeploymentLoadFailure(original);
    const discard = failedPlaceholderDiscard('ctx-stale');
    useViewerStore.setState({ models: new Map([['ctx-stale', placeholderRow('ctx-stale', prepared)]]) });

    const restore = planReplacedSceneRestore(
      prior,
      { initialized: true, current: true, cancelled: false, modelId: 'ctx-stale', file: original },
      async () => {},
    );
    discard(original, prepared);

    assert.equal(restore, undefined, 'stale-deployment failure must not restore replaced scene over reload-resume');
    assert.equal(useViewerStore.getState().models.has('ctx-stale'), true, 'stale-deployment error row stays for reload-resume');
  });

  it('plans replaced-scene restore before discarding a non-stale prepared placeholder failure', () => {
    const original = new File(['{}'], 'city.json');
    const prepared = new File(['glb'], 'site-context-buildings.glb', { type: 'model/gltf-binary' });
    const prior: ReplacedScene = [{
      id: 'prior-1', name: 'prior.ifc', visible: true, collapsed: false, loadedAt: 1,
      source: { file: new File(['ifc'], 'prior.ifc') }, options: {},
    }];
    const discard = failedPlaceholderDiscard('ctx-restore');
    useViewerStore.setState({ models: new Map([['ctx-restore', placeholderRow('ctx-restore', prepared)]]) });

    const restore = planReplacedSceneRestore(
      prior,
      { initialized: true, current: true, cancelled: false, modelId: 'ctx-restore', file: original },
      async () => {},
    );
    discard(original, prepared);

    assert.equal(typeof restore, 'function', 'non-stale prepared failure still schedules replaced-scene restore');
    assert.equal(useViewerStore.getState().models.has('ctx-restore'), false, 'empty failed prepared placeholder is discarded');
  });
});

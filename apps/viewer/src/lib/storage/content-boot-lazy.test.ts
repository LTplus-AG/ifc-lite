/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Behavioral tests for PR 6 lazy content boot, lazy validation codecs, and
 * lazy transaction/clipboard runners. Top-level imports use only pre-existing
 * modules for revert-oracle compatibility.
 */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as contentLibrary from './content-library.js';
import { nativeLibraryCatalogue } from '../libraries/native-catalogue.js';

const DEFINITION_LIBRARY_KEY = 'ifc-lite:validation:definition-library';
type LazyDefModule = typeof import('../validation/definition-library.lazy.js');
type LazyTxModule = typeof import('../commands/modeling/transaction-runner.lazy.js');

afterEach(() => {
  localStorage.removeItem(DEFINITION_LIBRARY_KEY);
});

describe('PR 6 lazy content boot, validation codecs, and authoring runners', () => {
  it('activates registered content libraries and auto-activates late-loaded libraries via onActivate', async () => {
    const api = contentLibrary as typeof contentLibrary & {
      activateContentLibraries?: () => Promise<unknown[]>;
      refreshLoadedContentLibraries?: (kind?: string) => Promise<unknown[]>;
    };
    assert.equal(typeof api.activateContentLibraries, 'function', 'content-library exports activateContentLibraries');
    assert.equal(typeof api.refreshLoadedContentLibraries, 'function', 'content-library exports refreshLoadedContentLibraries');
    await api.activateContentLibraries!();

    let activated = 0;
    const def = { kind: 'document' as const, legacyKey: 'ifc-lite:test-late-activate', decode: () => null };
    (contentLibrary.createContentLibrary as (
      d: typeof def,
      r: () => Array<{ id: string }>,
      p: () => void,
      o?: { onActivate?: () => Promise<unknown> },
    ) => unknown)(def, () => [], () => {}, { onActivate: async () => { activated += 1; } });
    await new Promise((resolve) => queueMicrotask(() => resolve(undefined)));
    assert.equal(activated, 1, 'libraries created after activateContentLibraries() auto-activate on microtask');
  });

  it('definition-library.lazy preserves pre-existing localStorage while cold, hydrates cleanly, and exposes hydrating phase', async () => {
    const defMod = await import('../validation/definition-library.lazy.js').then(
      (loaded) => loaded as LazyDefModule,
      () => null,
    );
    assert.ok(defMod, 'definition-library.lazy module must be present');

    const sentinel = JSON.stringify({ version: 1, entries: [{ id: 'saved-1', kind: 'rules' }], active: { rules: 'saved-1', ids: null } });
    localStorage.setItem(DEFINITION_LIBRARY_KEY, sentinel);
    assert.equal(defMod.isDefinitionLibraryRuntimeLoaded(), false, 'codec starts unloaded before store/runtime loads');
    const err = defMod.saveDefinitionLibrary(defMod.emptyDefinitionLibrary(), true);
    assert.ok(err && /preserved/i.test(err.reason), 'cold save refuses to overwrite existing localStorage');
    assert.equal(localStorage.getItem(DEFINITION_LIBRARY_KEY), sentinel, 'pre-existing localStorage bytes stay intact');

    await defMod.ensureDefinitionLibraryRuntime();
    assert.equal(defMod.isDefinitionLibraryRuntimeLoaded(), true, 'codec hydrates on demand');

    const txMod = await import('../commands/modeling/transaction-runner.lazy.js').then(
      (loaded) => loaded as LazyTxModule,
      () => null,
    );
    assert.ok(txMod, 'transaction-runner.lazy module must be present');
    const coldOutcome = txMod.runTransaction({} as never, {} as never, null, {} as never);
    assert.equal(coldOutcome.ok, false, 'cold transaction runner refuses before transaction.ts registers');
    assert.match(coldOutcome.reason, /not loaded yet/i);

    const mutLazy = await import('../../store/slices/mutationSlice.lazy.js');
    await mutLazy.ensureMutationAuthoringRuntime();
    const { useViewerStore } = await import('@/store');
    const hydratedOutcome = txMod.runTransaction(
      useViewerStore,
      { id: 'test.noop', labelKey: 'modelingCommand.wall.label', commit: () => ({ created: [], remesh: [] }) } as never,
      null,
      { get: useViewerStore.getState, modelId: 'missing-model', storeyId: null, workplane: null },
    );
    assert.equal(hydratedOutcome.ok, false);
    assert.doesNotMatch(hydratedOutcome.reason, /not loaded yet/i, 'ensureMutationAuthoringRuntime hydrates transaction-runner.lazy');

    const { savedClashReportsSlice } = await import('../../store/slices/savedClashReportsSlice.js');
    const { create } = await import('zustand');
    const api = contentLibrary as typeof contentLibrary & { activateContentLibraries?: () => Promise<unknown[]> };
    assert.ok(api.activateContentLibraries, 'content-library can activate on its own');
    await api.activateContentLibraries();
    let loaderCalls = 0;
    create(savedClashReportsSlice(async () => {
      loaderCalls += 1;
      return { clashReportActions: () => ({ save: async () => 'storage', stage: () => {}, rename: async () => false, remove: async () => false }) } as never;
    }));
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.ok(loaderCalls >= 1, 'savedClashReportsSlice routes activateContentLibraries through its validator loader');
    const refresh = contentLibrary as typeof contentLibrary & {
      refreshLoadedContentLibraries?: (kind?: string) => Promise<unknown[]>;
      restoreContentLibraries?: () => Promise<unknown[]>;
    };
    const afterActivate = loaderCalls;
    await refresh.refreshLoadedContentLibraries!('clashReports');
    assert.ok(loaderCalls > afterActivate, 'savedClashReportsSlice routes refreshLoadedContentLibraries through onRefresh');
    const afterRefresh = loaderCalls;
    await refresh.restoreContentLibraries!();
    assert.ok(loaderCalls > afterRefresh, 'savedClashReportsSlice routes restoreContentLibraries through onRestore');

    const base = useViewerStore.getState();
    assert.equal('validationDefinitionsHydrating' in base, true, 'store exposes validationDefinitionsHydrating');
    const groups = nativeLibraryCatalogue({ ...base, validationDefinitionsHydrating: true }, { phase: 'ready', entries: [] });
    assert.equal(groups.find((g) => g.family === 'checks')?.phase, 'loading', 'checks family reports loading while hydrating');
  });
});

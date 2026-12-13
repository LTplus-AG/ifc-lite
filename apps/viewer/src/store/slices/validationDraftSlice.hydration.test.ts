/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks, type ResolveHookSync } from 'node:module';
import { it } from 'node:test';
import { createBimContext } from '@ifc-lite/sdk';
import { createStore } from 'zustand/vanilla';
import type { ViewerState } from '@/store';
import type { ViewerOperationContext } from '@/lib/agent-tools/operations/contract';

function resolve(specifier: string, context: Parameters<ResolveHookSync>[1], nextResolve: Parameters<ResolveHookSync>[2]) {
  const resolved = nextResolve(specifier, context);
  if (resolved.url.endsWith('/definition-library.entry.ts')) {
    return nextResolve(new URL('./definition-library.lazy.js', resolved.url).href, context);
  }
  return resolved;
}

it('#13041 reports a cold definition read and keeps saved rules when an IDS draft is staged during hydration', async () => {
  const alias = registerHooks({ resolve });
  const [{ useViewerStore }, { createValidationDraftSlice }, { createIdsSlice }, { nativeValidationOperations },
    { ruleInterchangeOperations }, { createMainViewerToolHost }, { LocalBackend }, { operationArtifacts }] = await Promise.all([
    import('@/store'),
    import('./validationDraftSlice.js'),
    import('./idsSlice.js'),
    import('@/lib/agent-tools/operations/ids-validation'),
    import('@/lib/agent-tools/operations/ids-rule-interchange'),
    import('@/lib/agent-tools/main-viewer-host'),
    import('@/sdk/local-backend'),
    import('@/lib/agent-tools/operations/artifacts'),
  ]).finally(() => alias.deregister());
  const codecPath = '../../lib/validation/definition-library.lazy.js';
  const codec = await import(codecPath).then((mod) => mod as typeof import('../../lib/validation/definition-library.lazy.js'), () => null);
  assert.ok(codec, 'the browser has a deferred definition codec');
  assert.equal(codec.isDefinitionLibraryRuntimeLoaded(), false);
  const initial = useViewerStore.getState();
  const key = 'ifc-lite:validation:definition-library';
  const saved = JSON.stringify({
    version: 1, entries: [{ id: 'saved-rule', kind: 'rules', file: { version: 1, name: 'Saved rule', rules: [] } }],
    active: { rules: 'saved-rule', ids: null },
  });
  const xml = readFileSync(new URL('../../../public/samples/building-architecture.ids', import.meta.url), 'utf8');
  const host = createMainViewerToolHost(useViewerStore, createBimContext({ backend: new LocalBackend(useViewerStore) }));
  const commit = <T>(write: () => T) => write();
  const context: ViewerOperationContext = {
    host, commit, commitAsync: async (write) => write(), ownGeometry: async (work) => work(),
    retain: () => {}, artifacts: operationArtifacts(host, commit),
  };
  const inspect = nativeValidationOperations.find((op) => op.id === 'validation.state');
  const importIds = ruleInterchangeOperations.find((op) => op.id === 'validation.rules.importIds');
  assert.ok(inspect && importIds);

  localStorage.setItem(key, saved);
  const coldRead = codec.loadDefinitionLibrary();
  const ready = codec.ensureDefinitionLibraryRuntime();
  // Subscribe before creating the store so this write runs after codec registration,
  // but before the store's hydration callback merges its saved definitions.
  const staged = ready.then(async () => {
    assert.equal(useViewerStore.getState().validationDefinitionsHydrating, true);
    const result = importIds.execute({ xml, definition_revision: 0 }, context);
    const draft = useViewerStore.getState().validationRuleSetDraft;
    assert.ok(draft?.rules.length, 'the IDS fixture stages an authored draft');
    assert.equal(localStorage.getItem(key), saved, 'the staged draft leaves saved bytes alone until the merge');
    await result;
    return draft;
  });
  const viewer = createStore<ViewerState>()((...args) => ({
    ...initial, ...createIdsSlice(...args), ...createValidationDraftSlice(...args),
  }));
  useViewerStore.setState(viewer.getState());
  const detach = viewer.subscribe((state) => useViewerStore.setState(state));
  const before = inspect.execute({}, context);
  try {
    const [result, draft] = await Promise.all([before, staged]);
    assert.deepEqual(coldRead, { library: codec.emptyDefinitionLibrary(), error: null, writable: false, hydrating: true });
    assert.ok(result && typeof result === 'object' && 'native_json' in result && typeof result.native_json === 'string');
    assert.equal(JSON.parse(result.native_json).validationDefinitionsHydrating, true);
    const state = viewer.getState();
    assert.equal(state.validationDefinitionsHydrating, false);
    assert.equal(state.validationDefinitionsWritable, true);
    assert.deepEqual(state.validationRuleSetDraft, draft);
    assert.ok(state.validationDefinitions.entries.some((entry) => entry.id === 'saved-rule'));
    assert.equal(codec.loadDefinitionLibrary().library.entries.length, 2, 'the merged library is durable');
  } finally {
    detach();
    useViewerStore.setState(initial, true);
    localStorage.removeItem(key);
  }
});

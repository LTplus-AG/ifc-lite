/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { registerHooks, type ResolveHookSync } from 'node:module';
import { it } from 'node:test';
import { parseRuleSetFile } from '@ifc-lite/rules';
import { createStore } from 'zustand/vanilla';
import type { ViewerState } from '@/store';

function resolve(specifier: string, context: Parameters<ResolveHookSync>[1], nextResolve: Parameters<ResolveHookSync>[2]) {
  const resolved = nextResolve(specifier, context);
  if (resolved.url.endsWith('/definition-library.entry.ts')) {
    return nextResolve(new URL('./definition-library.lazy.js', resolved.url).href, context);
  }
  return resolved;
}

it('#13041 refuses a staged draft when hydration reveals 100 saved checks', async () => {
  const alias = registerHooks({ resolve });
  const [{ useViewerStore }, { createValidationDraftSlice }, { createIdsSlice }] = await Promise.all([
    import('@/store'),
    import('./validationDraftSlice.js'),
    import('./idsSlice.js'),
  ]).finally(() => alias.deregister());
  const codecPath = '../../lib/validation/definition-library.lazy.js';
  const codec = await import(codecPath).then((mod) => mod as typeof import('../../lib/validation/definition-library.lazy.js'), () => null);
  assert.ok(codec, 'the browser has a deferred definition codec');
  assert.equal(codec.isDefinitionLibraryRuntimeLoaded(), false);
  const savedRules = parseRuleSetFile({ version: 1, name: 'Saved rule', rules: [] });
  assert.ok(savedRules.ok);
  const key = 'ifc-lite:validation:definition-library';
  const ids = Array.from({ length: 100 }, (_, index) => `saved-${index}`);
  const saved = JSON.stringify({
    version: 1, entries: ids.map((id) => ({ id, kind: 'rules', file: savedRules.file })),
    active: { rules: ids[0], ids: null },
  });

  localStorage.setItem(key, saved);
  try {
    const store = createStore<ViewerState>()((...args) => ({
      ...useViewerStore.getInitialState(), ...createIdsSlice(...args), ...createValidationDraftSlice(...args),
    }));
    assert.equal(store.getState().validationDefinitionsHydrating, true);
    store.getState().setValidationRuleSetDraft({ ...savedRules.file, name: 'Draft during load' });
    const staged = store.getState();
    assert.equal(staged.validationRuleSetDraft?.name, 'Draft during load');
    await codec.ensureDefinitionLibraryRuntime();

    const restored = store.getState();
    assert.equal(restored.validationDefinitionsHydrating, false);
    assert.deepEqual(restored.validationDefinitions.entries.map((entry) => entry.id), ids);
    assert.equal(restored.validationDefinitions.active.rules, ids[0]);
    assert.deepEqual(restored.validationRuleSetDraft, savedRules.file);
    assert.equal(restored.validationRuleSetEditing, false);
    assert.ok(restored.validationDefinitionRevision > staged.validationDefinitionRevision);
    assert.match(restored.validationDefinitionsError?.reason ?? '', /full \(100 checks\)/);
    assert.equal(localStorage.getItem(key), saved, 'the rejected merge leaves all 100 saved checks intact');
  } finally {
    localStorage.removeItem(key);
  }
});

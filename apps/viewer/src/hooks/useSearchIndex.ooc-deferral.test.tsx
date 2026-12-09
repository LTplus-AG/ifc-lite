/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act, type ReactNode } from 'react';
import { createSyntheticDataStore, LazyByTypeMap } from '@ifc-lite/parser';
import { render, cleanup } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { useViewerStore } from '@/store';
import { useSearchIndex } from './useSearchIndex.js';
import { __resetAfterLoadIdleForTests } from '@/lib/perf/afterLoadIdle.js';

const initial = useViewerStore.getState();
let unsubscribe = () => {};
let starts: string[];
let completions: string[];

function model(id: string) {
  return {
    ...fixtureModel(id),
    ifcDataStore: createSyntheticDataStore({ schemaVersion: 'IFC4', fileSize: 0, entities: [
      { expressId: 42, type: 'IfcWall', name: 'Wall A', globalId: `${id}-wall` },
      { expressId: 43, type: 'IfcSlab', name: 'Slab B', globalId: `${id}-slab` },
    ] }),
  };
}

/** `model(id)` with the lazy type index an out-of-core load builds. */
function lazyModel(id: string) {
  const base = model(id);
  const store = base.ifcDataStore;
  const types: string[] = [], ids: number[] = [], typeIndices: number[] = [];
  for (const [type, list] of store.entityIndex.byType) {
    for (const expressId of list) { ids.push(expressId); typeIndices.push(types.length); }
    types.push(type);
  }
  const byType = new LazyByTypeMap({ expressIds: Uint32Array.from(ids), typeIndices: Uint16Array.from(typeIndices), typeStrings: types });
  return { ...base, ifcDataStore: { ...store, entityIndex: { ...store.entityIndex, byType } } };
}

function Owner({ children }: { children?: ReactNode }) {
  useSearchIndex();
  return children;
}

/** Microtasks, then two macrotask turns: a tier-1 build starts in an idle period (afterLoadIdle.ts). */
async function settle() {
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  for (let i = 0; i < 2; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

beforeEach(() => {
  __resetAfterLoadIdleForTests();
  starts = []; completions = [];
  useViewerStore.setState({ ...initial, ...fixtureModels(model('one')), searchIndexes: new Map(), searchFilterSchema: new Map(), searchQuery: 'Wall', searchOpen: true });
  unsubscribe = useViewerStore.subscribe((state, previous) => {
    for (const [id, record] of state.searchIndexes) {
      if (previous.searchIndexes.get(id) === record) continue;
      if (record.status === 'building' && record.progress === 0) starts.push(id);
      if (record.status === 'ready') completions.push(id);
    }
  });
});

afterEach(() => {
  cleanup(); unsubscribe(); __resetAfterLoadIdleForTests(); useViewerStore.setState(initial, true);
});

describe('out-of-core models defer the Tier-1 search index (#13009)', () => {
  it('defers Tier-1 build for out-of-core (lazy-index) models until search opens (inline or modal) and still invalidates stale index on same-id swap', async () => {
    const huge = lazyModel('huge');
    useViewerStore.setState({
      ...fixtureModels(huge),
      searchIndexes: new Map(),
      searchOpen: false,
      searchModalOpen: false,
      searchQuery: '',
    });
    render(<Owner />);
    await settle();
    assert.equal(useViewerStore.getState().searchIndexes.has('huge'), false, 'huge model stays unindexed while search is closed');
    assert.deepEqual(starts, []);

    // Opening the advanced search modal (searchModalOpen) wakes up the deferred Tier-1 build.
    act(() => useViewerStore.setState({ searchModalOpen: true }));
    await settle();
    assert.equal(useViewerStore.getState().searchIndexes.get('huge')?.status, 'ready');
    assert.deepEqual(completions, ['huge']);

    // Closing search and replacing 'huge' with a new out-of-core store must invalidate the old ready index without eagerly rebuilding.
    const replacement = lazyModel('huge');
    act(() => useViewerStore.setState({ searchModalOpen: false }));
    act(() => useViewerStore.setState({ ...fixtureModels(replacement) }));
    await settle();
    assert.equal(useViewerStore.getState().searchIndexes.get('huge')?.status, 'pending');
    assert.deepEqual(completions, ['huge']);

    // Typing a query wakes the replacement model's Tier-1 build.
    act(() => useViewerStore.setState({ searchQuery: 'Wall' }));
    await settle();
    assert.equal(useViewerStore.getState().searchIndexes.get('huge')?.status, 'ready');
    assert.deepEqual(completions, ['huge', 'huge']);

    // An eagerly indexed model builds at once whatever its size: every load but out-of-core indexes as before.
    const eagerHuge = { ...model('eager'), fileSize: 900 * 1024 * 1024 };
    act(() => useViewerStore.setState({ searchQuery: '', searchOpen: false, searchModalOpen: false, ...fixtureModels(eagerHuge) }));
    await settle();
    assert.equal(useViewerStore.getState().searchIndexes.get('eager')?.status, 'ready', 'an eager model indexes while search is closed');
    assert.deepEqual(completions, ['huge', 'huge', 'eager']);
  });
});

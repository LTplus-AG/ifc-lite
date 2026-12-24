/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useViewerStore } from '@/store';
import { viewerTeardown } from '@/store/teardown-registry';
import { BrowserTrackingStore, loadSavedFlows, newFlowDocument } from '@/lib/flow/persistence';
import { loadPlayerValues, savePlayerValues } from '@/lib/flow/player-values';

class MemoryStorage {
  readonly store = new Map<string, string>();
  getItem(key: string): string | null { return this.store.get(key) ?? null; }
  setItem(key: string, value: string): void { this.store.set(key, value); }
  removeItem(key: string): void { this.store.delete(key); }
}

const g = globalThis as { localStorage?: unknown };

describe('flowSlice', () => {
  let ls: MemoryStorage;
  beforeEach(() => {
    ls = new MemoryStorage();
    g.localStorage = ls;
    useViewerStore.setState({ savedFlows: [], activeFlowId: null, flowDoc: null, flowDirty: false, flowSelectedNodeId: null, flowRunning: false, flowLastRun: null, flowLastError: null, flowPanelVisible: false });
  });

  it('create → edit → save persists the same document the CLI would run; open restores it', () => {
    const s = useViewerStore.getState();
    const id = s.createFlow('  Audit  ');
    assert.ok(id);
    assert.equal(useViewerStore.getState().flowDoc?.name, 'Audit');
    assert.equal(loadSavedFlows().length, 1);

    const doc = useViewerStore.getState().flowDoc!;
    useViewerStore.getState().setFlowDoc({ ...doc, nodes: [{ id: 'n1', type: 'core.number', params: { value: 3 } }] });
    assert.equal(useViewerStore.getState().flowDirty, true);
    assert.equal(loadSavedFlows()[0].doc.nodes.length, 0, 'not persisted until saved');
    useViewerStore.getState().saveFlow();
    assert.equal(useViewerStore.getState().flowDirty, false);
    assert.equal(loadSavedFlows()[0].doc.nodes[0].id, 'n1');

    useViewerStore.getState().createFlow('Other');
    useViewerStore.getState().openFlow(id!);
    assert.equal(useViewerStore.getState().flowDoc?.nodes[0].id, 'n1');
  });

  it('import never keeps a reserved ext: id, which would make the graph read as a contribution', () => {
    const id = useViewerStore.getState().importFlow({ ...newFlowDocument('Imported'), id: 'ext:acme:check' });
    assert.ok(id);
    assert.notEqual(id, 'ext:acme:check');
    assert.ok(!id.startsWith('ext:'));
    assert.equal(useViewerStore.getState().activeFlowId, id);
  });

  it('import keeps the id when free and mints a new one on a collision', () => {
    const doc = { ...newFlowDocument('Imported'), id: 'fixed-id' };
    assert.equal(useViewerStore.getState().importFlow(doc), 'fixed-id');
    const again = useViewerStore.getState().importFlow(doc);
    assert.ok(again && again !== 'fixed-id');
    assert.equal(useViewerStore.getState().savedFlows.length, 2);
  });

  it('delete closes the editor when the open graph is deleted, and clears its tracking sidecar', () => {
    const id = useViewerStore.getState().createFlow('A')!;
    const tracking = new BrowserTrackingStore(id, 'content:x');
    tracking.save({ trackingKey: 'A/n', generation: 0, entries: {} });
    assert.ok(BrowserTrackingStore.read(id));
    useViewerStore.getState().deleteFlow(id);
    assert.equal(useViewerStore.getState().flowDoc, null);
    assert.equal(BrowserTrackingStore.read(id), undefined);
    assert.equal(loadSavedFlows().length, 0);
  });

  it('delete also clears the graph\'s Player values, so a later graph under the same id starts clean', () => {
    // Like the tracking sidecar, the last-used inputs belong to the graph: an
    // import reusing the id must not be pre-filled with them (#5380 review).
    const id = useViewerStore.getState().createFlow('A')!;
    savePlayerValues(id, { Width: 42 });
    assert.deepEqual(loadPlayerValues(id), { Width: 42 });
    useViewerStore.getState().deleteFlow(id);
    assert.deepEqual(loadPlayerValues(id), {});
  });

  it('keeps the graph and its sidecars until a refused deletion can be retried (#10591)', (t) => {
    const state = useViewerStore.getState();
    const id = state.createFlow('Retry deletion')!;
    new BrowserTrackingStore(id, 'content:x').save({ trackingKey: 'A/n', generation: 0, entries: {} });
    savePlayerValues(id, { Width: 42 });

    const setItem = ls.setItem.bind(ls);
    const write = t.mock.method(ls, 'setItem', (key: string, value: string) => {
      if (key === 'ifc-lite-flows') throw new Error('Storage refused');
      setItem(key, value);
    });
    assert.equal(state.deleteFlow(id), false);
    assert.match(useViewerStore.getState().flowStorageError?.reason ?? '', /could not record/);
    assert.equal(useViewerStore.getState().flowDoc?.id, id);
    assert.equal(useViewerStore.getState().savedFlows[0]?.doc.id, id);
    assert.equal(loadSavedFlows()[0]?.doc.id, id);
    assert.ok(BrowserTrackingStore.read(id));
    assert.deepEqual(loadPlayerValues(id), { Width: 42 });

    write.mock.restore();
    assert.equal(state.deleteFlow(id), true);
    assert.equal(useViewerStore.getState().flowStorageError, null);
    assert.equal(useViewerStore.getState().flowDoc, null);
    assert.equal(loadSavedFlows().length, 0);
    assert.equal(BrowserTrackingStore.read(id), undefined);
    assert.deepEqual(loadPlayerValues(id), {});
  });

  it('still deletes a graph storage never held, so a full storage cannot pin it in memory', (t) => {
    const setItem = ls.setItem.bind(ls);
    t.mock.method(ls, 'setItem', (key: string, value: string) => {
      if (key === 'ifc-lite-flows') throw new Error('Quota exceeded');
      setItem(key, value);
    });
    const id = useViewerStore.getState().createFlow('Memory only')!;
    assert.equal(loadSavedFlows().length, 0);
    assert.equal(useViewerStore.getState().deleteFlow(id), true);
    assert.equal(useViewerStore.getState().savedFlows.length, 0);
    assert.equal(useViewerStore.getState().flowDoc, null);
  });

  it('deletes a graph when browser storage is unavailable, since nothing could have persisted it', () => {
    delete g.localStorage;
    const id = useViewerStore.getState().createFlow('No storage')!;
    assert.equal(useViewerStore.getState().deleteFlow(id), true);
    assert.equal(useViewerStore.getState().savedFlows.length, 0);
    assert.equal(useViewerStore.getState().flowDoc, null);
  });

  it('refuses a delete when browser storage is blocked, since it may still hold the graph', () => {
    const id = useViewerStore.getState().createFlow('Blocked later')!;
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('SecurityError'); } });
    try {
      assert.equal(useViewerStore.getState().deleteFlow(id), false);
      assert.equal(useViewerStore.getState().savedFlows[0]?.doc.id, id);
    } finally {
      delete g.localStorage;
    }
  });

  it('refuses a delete when an unreadable library cannot rule out that it holds the graph (#11258)', (t) => {
    const setItem = ls.setItem.bind(ls);
    t.mock.method(ls, 'setItem', (key: string, value: string) => {
      // The library and its quarantine copy are both refused, so a damaged library stays in place.
      if (key.startsWith('ifc-lite-flows')) throw new Error('Quota exceeded');
      setItem(key, value);
    });
    const id = useViewerStore.getState().createFlow('Maybe stored')!;
    savePlayerValues(id, { Width: 42 });
    ls.store.set('ifc-lite-flows', '{not json');
    assert.equal(useViewerStore.getState().deleteFlow(id), false);
    assert.equal(useViewerStore.getState().savedFlows[0]?.doc.id, id);
    assert.deepEqual(loadPlayerValues(id), { Width: 42 });

    const getItem = ls.getItem.bind(ls);
    t.mock.method(ls, 'getItem', (key: string) => {
      if (key === 'ifc-lite-flows') throw new Error('Storage unreadable');
      return getItem(key);
    });
    assert.equal(useViewerStore.getState().deleteFlow(id), false);
    assert.deepEqual(loadPlayerValues(id), { Width: 42 });
  });

  it('a session reset closes the panel and drops the last run, but keeps the saved graphs and the working copy', () => {
    useViewerStore.getState().createFlow('Kept');
    useViewerStore.setState({ flowPanelVisible: true, flowRunning: true, flowLastError: { reason: 'x' }, flowLastRunWindow: { start: 1, end: 2, doc: newFlowDocument('x'), mutationIds: new Set() } });
    useViewerStore.setState(viewerTeardown({ kind: 'session-reset' }, useViewerStore.getState()));
    const s = useViewerStore.getState();
    assert.equal(s.flowPanelVisible, false);
    // A2: the running flag mirrors the execution lease, which only the run
    // can release once it drains (`useFlowRunner.session.test.tsx`).
    assert.equal(s.flowRunning, true, 'the teardown must not offer Run while the lease is held');
    assert.equal(s.flowLastError, null);
    assert.equal(s.flowLastRunWindow, null);
    assert.equal(s.savedFlows.length, 1);
    assert.equal(s.flowDoc?.name, 'Kept');
  });

  it('setFlowLastRun records the run\'s closed window, for Publish to scope "this run\'s" mutations', () => {
    const ranDoc = newFlowDocument('ran');
    useViewerStore.getState().setFlowLastRun(
      { ok: true, writes: 1, outputs: new Map(), graphOutputs: [], reports: [], log: [], review: [] }, undefined, { start: 999, end: 1005, doc: ranDoc, mutationIds: new Set(['m1']) },
    );
    // Both ends, not just the start: an open-ended window would sweep in the
    // user's own later edits and publish them under the graph's provenance.
    assert.deepEqual(useViewerStore.getState().flowLastRunWindow, { start: 999, end: 1005, doc: ranDoc, mutationIds: new Set(['m1']) });
    useViewerStore.getState().setFlowLastRun(null, { reason: 'boom' });
    assert.equal(useViewerStore.getState().flowLastRunWindow, null, 'an omitted window defaults to null, not the previous run\'s');
  });

  it('BrowserTrackingStore refuses sets pinned to another model state', () => {
    const a = new BrowserTrackingStore('g', 'content:one');
    a.save({ trackingKey: 'k', generation: 0, entries: { L: { globalId: 'G', digest: 'd' } } });
    assert.equal(new BrowserTrackingStore('g', 'content:one').load('k')?.entries.L.globalId, 'G');
    assert.equal(new BrowserTrackingStore('g', 'content:two').load('k'), undefined);
  });
});

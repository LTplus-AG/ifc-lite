/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, it } from 'node:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useIfcLoader } from '@/hooks/useIfcLoader';
import { getOrCreateMutationView } from '@/sdk/adapters/mutation-view';
import { resolveEntityRef, useViewerStore } from '@/store';
import { createViewerDraftActions } from './viewer.js';

const sample = readFileSync(new URL('../../../public/samples/param-slice.ifcx', import.meta.url));
const handle = 'dc58ae99-8394-5794-8306-a2579fbe2abb';
const remove = { op: 'delete', path: handle } as const;
const state = useViewerStore.getState;
let loader: ReturnType<typeof useIfcLoader>;
let actions: ReturnType<typeof createViewerDraftActions>;
let root: Root;
let container: HTMLDivElement;

function Probe() {
  loader = useIfcLoader();
  return null;
}

beforeEach(async () => {
  state().resetViewerState();
  state().clearAllModels();
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  await act(async () => root.render(<Probe />));
  actions = createViewerDraftActions();
});

afterEach(async () => {
  actions.dispose();
  await act(async () => root.unmount());
  container.remove();
});

async function load(modelId: string, kind: 'primary' | 'federated', composed = false) {
  const file = new File([new Uint8Array(sample)], modelId + '.ifcx', { type: 'application/json' });
  await act(async () => loader.loadFile(file, { kind, modelId }, composed ? { ifcxOverlays: [] } : undefined));
  assert.equal(state().error, null);
  const store = state().models.get(modelId)?.ifcDataStore;
  assert.ok(store);
  return store;
}

it('ifcx-param#95 drafts on an ordinary file without registering a stack and forgets it on same-id replacement', async () => {
  const first = await load('single', 'primary');
  const empty = state().layerStack;
  assert.equal(empty.length, 0);
  assert.equal(state().layerStackModelId, null);
  assert.equal(actions.readDraft('single', [handle]).objects[0].deleted, false);
  const draft = await actions.changeDraft('single', [remove]);
  assert.ok(draft);
  assert.equal(draft.stack, null);
  assert.equal(actions.readDraft('single', [handle]).objects[0].deleted, true);
  assert.equal(actions.draftOn(empty), null);
  assert.equal(state().layerStack, empty);
  assert.equal(state().layerStackPathToId, null);
  assert.equal(state().models.get('single')?.ifcDataStore, first);
  const replacement = await load('single', 'primary');
  assert.notEqual(replacement, first);
  assert.equal(actions.getState().draft, null);
  assert.equal(await actions.undoDraftChange(), null);
  assert.equal(actions.readDraft('single', [handle]).objects[0].deleted, false);
});

function edit(id: string) {
  getOrCreateMutationView(useViewerStore, id);
  const globalId = state().models.get(id)?.geometryResult?.meshes[0]?.expressId;
  assert.ok(globalId !== undefined);
  const ref = resolveEntityRef(globalId);
  assert.equal(ref.modelId, id);
  assert.ok(state().setProperty(id, ref.expressId, 'Pset_FireSafety', 'FireRating', 'REI90'));
}

it('ifcx-param#95 an intervening property edit on a single file cancels the queued draft change', async () => {
  await load('single', 'primary');
  const pending = actions.changeDraft('single', [remove]);
  edit('single');
  await assert.rejects(pending, /changed/);
  assert.equal(state().undoStacks.get('single')?.length, 1);
  assert.equal(actions.getState().draft, null);
  assert.equal(actions.readDraft('single', [handle]).objects[0].deleted, false);
});

for (const composed of [false, true]) {
  it(`ifcx-param#95 a single file beside another ${composed ? 'stack' : 'file'} owns only its own draft`, async () => {
    const other = await load('other', 'primary', composed);
    const stack = state().layerStack;
    const ids = state().layerStackPathToId;
    const single = await load('single', 'federated');
    assert.equal(state().models.size, 2);
    assert.equal(state().layerStackModelId, composed ? 'other' : null);
    assert.ok(state().models.get('single')!.idOffset > 0);
    edit('single');
    const edits = state().undoStacks;
    const pending = actions.changeDraft('single', [remove]);
    edit('other');
    const otherEdits = state().undoStacks.get('other');
    const draft = await pending;
    assert.ok(draft);
    assert.equal(actions.readDraft('other', [handle]).objects[0].deleted, false);
    assert.equal(actions.readDraft('single', [handle]).objects[0].deleted, true);
    await assert.rejects(actions.changeDraft('other', [remove]), /pending draft/);
    assert.equal(actions.draftOn(stack), null);
    assert.equal(actions.getState().draft, draft);
    await actions.discardDraft();
    const next = await actions.changeDraft('other', [remove]);
    assert.equal(next?.modelId, 'other');
    assert.equal(actions.draftOn(stack), composed ? next : null);
    assert.equal(actions.readDraft('single', [handle]).objects[0].deleted, false);
    assert.equal(state().layerStack, stack);
    assert.equal(state().layerStackPathToId, ids);
    assert.equal(state().models.get('other')?.ifcDataStore, other);
    assert.equal(state().models.get('single')?.ifcDataStore, single);
    assert.equal(state().undoStacks.get('single'), edits.get('single'));
    assert.equal(state().undoStacks.get('other'), otherEdits);
  });
}

// A federated replacement can register a new store before the Layers panel
// changes. Use distinct occurrence paths to catch successful edits of the wrong file.
for (const [before, after] of [['stack', 'single'], ['single', 'stack'], ['stack', 'stack']]) {
  it(`ifcx-param#95 same-id federated replacement from ${before} to ${after} only edits the replacement`, async () => {
    const first = await load('same', 'primary', before === 'stack');
    const oldStack = state().layerStack;
    assert.ok(await actions.changeDraft('same', [remove]));
    const next = 'ee58ae99-8394-5794-8306-a2579fbe2abb';
    const file = new File([sample.toString().replaceAll(handle, next)], 'replacement.ifcx', { type: 'application/json' });
    const held: Array<() => void> = [];
    await act(async () => loader.loadFile(file, { kind: 'federated', modelId: 'same' }, after === 'stack'
      ? { ifcxOverlays: [], holdLayerStack: ready => held.push(ready) }
      : undefined));
    assert.equal(state().error, null);
    const replacement = state().models.get('same')?.ifcDataStore;
    assert.ok(replacement && replacement !== first);
    assert.equal(state().layerStack, oldStack);
    assert.equal(state().layerStackModelId, before === 'stack' ? 'same' : null);
    assert.equal(actions.getState().draft, null);
    assert.equal(await actions.undoDraftChange(), null);
    if (after === 'stack') {
      assert.equal(held.length, 1);
      await assert.rejects(actions.changeDraft('same', [remove]), /no loaded IFCX/);
      assert.throws(() => actions.readDraft('same', [handle]), /no loaded IFCX/);
      held[0]();
      assert.notEqual(state().layerStack, oldStack);
    }
    await assert.rejects(actions.changeDraft('same', [remove]), /not in the draft or its base/);
    assert.equal(actions.getState().draft, null);
    const view = actions.readDraft('same', [handle, next]);
    assert.deepEqual(view.objects.map(object => object.deleted), [true, false]);
    const draft = await actions.changeDraft('same', [{ op: 'delete', path: next }]);
    assert.ok(draft);
    assert.equal(draft.stack, after === 'stack' ? state().layerStack : null);
    assert.equal(actions.draftOn(oldStack), null);
    assert.equal(actions.readDraft('same', [next]).objects[0].deleted, true);
  });
}

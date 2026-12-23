/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Load merged ref composes the merged stack, a primary load that closes the open models. Their
 * unexported edits went with them, without a question. The agent's layers.loadLocalRef refuses this.
 *
 * Real button after a real local merge, real layer store, real loader and composition.
 */
import '@/test/setup-dom.js';
import { afterEach, beforeEach, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { computeLayerId, setProvenance, type IfcxFile } from '@ifc-lite/ifcx';
import { cleanup, click, render, settle, waitFor } from '@/test/render.js';
import { onPreflightRead } from '@/test/preflight-read.js';
import { slowSample } from '@/test/slow-sample.js';
import { resolve } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { useIfcFederation } from '@/hooks/useIfcFederation';
import { useIfcLoader } from '@/hooks/useIfcLoader';
import { getOrCreateMutationView } from '@/sdk/adapters/mutation-view';
import { collectChangedModels, totalChangeCount } from '@/lib/export/model-changes';
import { ConfirmDialogHost } from '@/components/ui/confirm-dialog';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { DEFAULT_LOCAL_REF, getBrowserLayerStore } from '@/lib/layers/browser-store';
import { useLayerAutomationReview } from '@/lib/layers/automation-review';
import { LayerMergeSection } from './LayerMergeSection.js';

const FIRE = 'bsi::ifc::v5a::Pset_FireSafety::FireRating';

function layer(intent: string, value: string, base: string | null): IfcxFile {
  const draft: IfcxFile = {
    header: { id: '', ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: 'test', timestamp: '2026-09-20T00:00:00Z' },
    imports: [], schemas: {},
    data: [{ path: 'wall-guid-1', attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: 'u' }, [FIRE]: { type: 'IfcLabel', value } } }],
  };
  const stated = setProvenance(draft, {
    v: 1, author: { kind: 'human', principal: 'tester' }, intent, created: '2026-09-20T00:00:00Z',
    base: base === null ? null : { id: base, kind: 'layer' } as never, parents: [], scope_claim: [], identity_map: [], checks: [], merge: null, signatures: [],
  });
  return { ...stated, header: { ...stated.header, id: computeLayerId(stated) } };
}

const originalFetch = globalThis.fetch;
let reviewSeq = 0;
let hookApi: ReturnType<typeof useIfcFederation> | null = null;
function Probe(): null {
  hookApi = useIfcFederation(useIfcLoader().loadFile);
  return null;
}

beforeEach(() => {
  // The registry refuses, so the section falls back to its local target.
  localStorage.setItem('ifc-lite:collab:server-url', 'ws://registry.test');
  globalThis.fetch = async () => new Response('Unauthorized', { status: 401 });
  useViewerStore.setState({ collabSelfToken: `merged-ref-${reviewSeq}` });
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  localStorage.removeItem('ifc-lite:collab:server-url');
  useLayerAutomationReview.setState({ candidate: null });
  for (const item of getToasts()) dismiss(item.id);
  const state = useViewerStore.getState();
  state.resetViewerState();
  state.clearAllModels();
  state.clearLayerStack();
  useViewerStore.setState({ collabSelfToken: null });
});

const button = (key: Parameters<typeof resolve>[0]) =>
  [...document.querySelectorAll('button')].find((el) => el.textContent?.trim() === resolve(key).trim());

/** The model open in the viewer, a merge done into the local ref, and the button that loads it. */
async function mergedRef(): Promise<{ modelId: string; wall: number }> {
  const store = await getBrowserLayerStore();
  const n = reviewSeq++;
  const base = layer(`base ${n}`, 'REI60', null);
  const candidate = layer(`candidate ${n}`, 'REI90', base.header.id);
  store.storeLayer(base);
  store.storeLayer(candidate);
  store.setRef(DEFAULT_LOCAL_REF, { layers: [base.header.id] });
  render(<><Probe /><LayerMergeSection /><ConfirmDialogHost /></>);
  await settle();
  await act(async () => hookApi!.loadFederatedIfcx([new File([JSON.stringify(base)], 'open.ifcx', { type: 'application/json' })]));
  act(() => useLayerAutomationReview.setState({
    candidate: { id: `merged-ref-${n}`, candidateId: candidate.header.id, refName: 'main', action: 'merge', entity: '', title: '', description: '', withViewpoint: false },
  }));
  await settle();
  click(button('layersPanel.merge.previewButton')!);
  await waitFor(() => button('layersPanel.merge.mergeButton') !== undefined, 'the preview is shown');
  click(button('layersPanel.merge.mergeButton')!);
  await waitFor(() => button('layersPanel.merge.loadMergedRefButton') !== undefined, 'the merge is done');
  const state = useViewerStore.getState();
  const modelId = state.layerStackModelId;
  const wall = state.layerStackPathToId?.get('wall-guid-1');
  assert.ok(modelId && wall !== undefined, 'precondition: the open model has its wall');
  return { modelId, wall };
}

const edit = (modelId: string, wall: number, value: string) => {
  getOrCreateMutationView(useViewerStore, modelId); // as the property editor does before its first edit
  useViewerStore.getState().setProperty(modelId, wall, 'Pset_FireSafety', 'FireRating', value);
};
const unexported = () => totalChangeCount(collectChangedModels(useViewerStore.getState()));
const loadedToast = () => getToasts().some((item) => item.type === 'success' && item.message === resolve('layersPanel.merge.toastLoadedRef', { ref: DEFAULT_LOCAL_REF, count: 2 }));
const dialog = () => document.querySelector('[role="alertdialog"]');
const answer = async (label: string) => {
  const chosen = [...dialog()!.querySelectorAll('button')].find((el) => el.textContent?.trim() === label);
  assert.ok(chosen, `the dialog offers ${label}`);
  click(chosen);
  await settle();
};
const pressLoad = () => click(button('layersPanel.merge.loadMergedRefButton')!);

it('control: with nothing to lose the merged ref loads without a question', async () => {
  await mergedRef();
  pressLoad();
  await waitFor(loadedToast, 'the merged ref loaded');
  assert.equal(dialog(), null);
  assert.equal(useViewerStore.getState().layerStack.length, 2);
});

it('does not discard unexported edits without asking', async () => {
  const { modelId, wall } = await mergedRef();
  act(() => edit(modelId, wall, 'REI120'));
  assert.equal(unexported(), 1, 'precondition: one unexported change');
  pressLoad();
  await waitFor(() => loadedToast() || dialog() !== null, 'the ref loaded, or the question is shown');
  await settle();
  assert.equal(unexported(), 1, 'the unexported edit is still there');
  assert.ok(dialog(), 'the user is asked first');
});

it('keeps an edit made while the layers load', async (t: TestContext) => {
  const { modelId, wall } = await mergedRef();
  onPreflightRead(t, () => edit(modelId, wall, 'REI120'));
  pressLoad();
  await waitFor(() => getToasts().length > 0 && unexported() >= 0 && button('layersPanel.merge.loadMergedRefButton')?.disabled !== true, 'the load settled');
  await settle();
  assert.equal(unexported(), 1, 'the edit made meanwhile is still there');
  assert.equal(loadedToast(), false);
});

it('keeps the open models and the edit when the question is cancelled', async () => {
  const { modelId, wall } = await mergedRef();
  act(() => edit(modelId, wall, 'REI120'));
  const { models } = useViewerStore.getState();
  pressLoad();
  await waitFor(() => dialog() !== null, 'the question is shown');
  await answer(resolve('common.cancel'));
  assert.equal(dialog(), null);
  assert.deepEqual([...useViewerStore.getState().models.keys()], [...models.keys()]);
  assert.equal(unexported(), 1);
  assert.equal(loadedToast(), false);
  assert.equal(button('layersPanel.merge.loadMergedRefButton')?.disabled, false, 'it can be pressed again');
});

it('loads the merged ref once the user agrees to discard the edits', async () => {
  const { modelId, wall } = await mergedRef();
  act(() => edit(modelId, wall, 'REI120'));
  pressLoad();
  await waitFor(() => dialog() !== null, 'the question is shown');
  assert.ok(dialog()!.textContent?.includes(resolve('layersPanel.merge.discardEditsDescription', { ref: DEFAULT_LOCAL_REF, count: 1 })));
  await answer(resolve('layersPanel.merge.discardEditsConfirm'));
  await waitFor(loadedToast, 'the merged ref loaded');
  assert.equal(unexported(), 0);
});

it('agreeing covers the edits that were counted, not one made after the question', async (t: TestContext) => {
  const { modelId, wall } = await mergedRef();
  act(() => edit(modelId, wall, 'REI120'));
  pressLoad();
  await waitFor(() => dialog() !== null, 'the question is shown');
  onPreflightRead(t, () => edit(modelId, wall, 'REI180'));
  await answer(resolve('layersPanel.merge.discardEditsConfirm'));
  await waitFor(() => getToasts().length > 0, 'the load settled');
  assert.deepEqual(getToasts().filter((item) => item.type === 'error').map((item) => item.message), [resolve('layersPanel.merge.editedWhileLoading', { ref: DEFAULT_LOCAL_REF })]);
  assert.equal(unexported(), 1);
  assert.equal(useViewerStore.getState().models.has(modelId), true);
});

for (const when of ['before the click', 'while the layers are read'] as const) {
  it(`does not drop a model whose load starts ${when}`, async (t: TestContext) => {
    const { modelId } = await mergedRef();
    const { file, release } = slowSample('hello-wall.ifcx');
    let adding: Promise<string | null> | undefined;
    if (when === 'before the click') {
      act(() => { adding = hookApi!.addModel(file); });
      await waitFor(() => useViewerStore.getState().loading, 'the add is running');
    } else {
      const read = Blob.prototype.arrayBuffer;
      t.mock.method(Blob.prototype, 'arrayBuffer', async function (this: Blob) {
        if (!adding && this instanceof File) adding = hookApi!.addModel(file); // the first file read is a layer of the ref
        return read.call(this);
      });
    }
    pressLoad();
    await waitFor(() => getToasts().some((item) => item.type === 'error'), 'the button says why it does not load');
    assert.deepEqual(getToasts().filter((item) => item.type === 'error').map((item) => item.message), [resolve('layersPanel.merge.modelLoading')]);
    release();
    let added: string | null = null;
    await act(async () => { added = await adding!; });
    assert.ok(added, 'the model was added');
    assert.deepEqual([...useViewerStore.getState().models.keys()], [modelId, added]);
    assert.equal(loadedToast(), false);
  });
}

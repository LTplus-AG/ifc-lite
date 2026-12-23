/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12335: Flow's Publish recomposes the stack with the new layer, then clears
 * the run's pending edits and toasts "Published". A failed recomposition
 * reports on the error card and resolves, so Publish cleared the edits and
 * announced success with no layer loaded to show them.
 *
 * Real button, real local layer store, real loader and composition. The
 * failure is loadFile's preflight read of the recomposed base file, which
 * fails before the scene is replaced, so the edits are still there to keep.
 */
import '@/test/setup-dom.js';
import { afterEach, beforeEach, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createCollabSession, createEntity, setAttribute } from '@ifc-lite/collab';
import type { RunResult } from '@ifc-lite/flow';
import { newFlowDocument } from '@/lib/flow/persistence';
import { flowRegistry } from '@/lib/flow/runner';
import { useViewerStore, type FederatedModel } from '@/store';
import { useIfcFederation } from '@/hooks/useIfcFederation';
import { useIfcLoader } from '@/hooks/useIfcLoader';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { cleanup, click, render, settle, type, waitFor } from '@/test/render.js';
import { slowSample } from '@/test/slow-sample.js';
import { editAtPreflightRead, failPreflightRead, onPreflightRead } from '@/test/preflight-read.js';
import { dataMutationPermission } from '@/store/mutation-permission';
import { getOrCreateMutationView } from '@/sdk/adapters/mutation-view';
import { pendingCompositionMutations } from '@/lib/layers/pending';
import { DEFAULT_LOCAL_REF, getBrowserLayerStore } from '@/lib/layers/browser-store.js';
import { publishLocalLayerDraft } from '@/lib/layers/draft-workflow.js';
import { ViewportLoadErrorCard } from '../ViewportLoadErrorCard.js';
import { LayerDraftSection } from '../layers/LayerDraftSection.js';
import { FlowPublishButton } from './FlowPublishButton.js';

const FIRE = 'bsi::ifc::v5a::Pset_FireSafety::FireRating';
const base = {
  header: { id: 'base-layer', ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: 't', timestamp: '2026-07-11T00:00:00Z' },
  imports: [], schemas: {},
  data: [{ path: 'wall-guid-1', attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: 'u' }, [FIRE]: { type: 'IfcLabel', value: 'REI60' } } }],
};

let hookApi: ReturnType<typeof useIfcFederation> | null = null;
function Probe(): null {
  hookApi = useIfcFederation(useIfcLoader().loadFile);
  return null;
}
let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<Probe />));
});

afterEach(async () => {
  cleanup();
  for (const item of getToasts()) dismiss(item.id);
  const current = root;
  root = null;
  if (current) await act(async () => current.unmount());
  container?.remove();
  const state = useViewerStore.getState();
  state.resetViewerState();
  state.clearAllModels();
  state.clearLayerStack();
  useViewerStore.setState({ undoStacks: new Map(), dirtyModels: new Set(), flowLastRunWindow: null });
});

/** Composes the base, records a Flow run whose one edit is still pending, and mounts Publish. */
async function publishableRun(mountFlow = true): Promise<string> {
  await act(async () => hookApi!.loadFederatedIfcx([new File([JSON.stringify(base)], 'base.ifcx', { type: 'application/json' })]));
  const state = useViewerStore.getState();
  const modelId = state.layerStackModelId;
  const wall = state.layerStackPathToId?.get('wall-guid-1');
  assert.ok(modelId && wall !== undefined, 'precondition: the base composed with its wall');
  const at = Date.now();
  const edit = { id: 'run-1', type: 'UPDATE_PROPERTY', timestamp: at, modelId, entityId: wall, psetName: 'Pset_FireSafety', propName: 'FireRating', newValue: 'REI90' };
  const doc = newFlowDocument('Fire pass');
  act(() => useViewerStore.setState({
    undoStacks: new Map([[modelId, [edit as never]]]), dirtyModels: new Set([modelId]),
    flowLastRunWindow: { start: at, end: at, doc, mutationIds: new Set(['run-1']), writingNodes: [{ nodeId: 'writer', trackingKey: 'writer' }] },
  }));
  const run: RunResult = { ok: true, writes: 1, outputs: new Map(), graphOutputs: [], reports: [], log: [], review: [] };
  if (mountFlow) render(<FlowPublishButton registry={flowRegistry()} lastRun={run} lastError={null} />);
  await settle();
  return modelId;
}

/** A collaboration session with one edit since its baseline. */
async function editInSession(t: TestContext): Promise<void> {
  const session = await createCollabSession({ roomId: 'publish-retry', user: { id: 'u1', name: 'alice' }, provider: 'memory' });
  t.after(() => { useViewerStore.setState({ collabSession: null, collabDraftBaseline: null }); session.dispose(); });
  createEntity(session.doc, 'wall-guid-1', { ifcClass: 'IfcWall' });
  const baseline = session.captureDocState();
  setAttribute(session.doc, 'wall-guid-1', FIRE, 'REI90');
  await act(async () => useViewerStore.setState({ collabSession: session, collabDraftBaseline: baseline }));
}

function pressPublish(): void {
  const publish = [...document.querySelectorAll('button')].find((el) => el.textContent?.trim() === 'Publish');
  assert.ok(publish && !publish.disabled, 'Publish is enabled for the pending run edit');
  click(publish);
}
const publishedToasts = () => getToasts().filter((item) => item.type === 'success' && item.message.startsWith('Published layer'));

it('#12335 a failed recomposition keeps the run\'s edits and shows no "Published" toast', async (t: TestContext) => {
  const modelId = await publishableRun();
  failPreflightRead(t);
  pressPublish();
  await waitFor(() => useViewerStore.getState().error !== null, 'the recomposition failed');
  await settle();

  assert.deepEqual(publishedToasts().map((item) => item.message), [], 'no "Published" over the error card');
  assert.ok(getToasts().some((item) => item.type === 'error' && item.message.includes('but did not load')), 'Publish says the layer did not load');
  assert.equal(useViewerStore.getState().undoStacks.get(modelId)?.length, 1, 'the run\'s edit is still pending');
});

it('#12335 control: a recomposition that loads clears the run\'s edits and toasts "Published"', async () => {
  await publishableRun();
  pressPublish();
  await waitFor(() => publishedToasts().length > 0, 'the success toast');
  const state = useViewerStore.getState();
  assert.equal(state.layerStack.length, 2, 'the published layer is composed over the base');
  assert.equal([...state.undoStacks.values()].flat().length, 0, 'the published edits were cleared');
});

it('#12340 an edit made while Publish recomposes is refused, not dropped with the reset', async (t: TestContext) => {
  const modelId = await publishableRun();
  const wall = useViewerStore.getState().layerStackPathToId!.get('wall-guid-1')!;
  getOrCreateMutationView(useViewerStore, modelId); // as the property editor does before its first edit
  const seen = editAtPreflightRead(t, modelId, wall);
  pressPublish();
  await waitFor(() => publishedToasts().length > 0, 'the success toast');

  assert.equal(seen.late, null, 'the late edit is refused, not accepted and then dropped by the recomposition');
  assert.deepEqual(seen.permission, { allowed: false, reason: 'layer-publishing' }, 'the gate names the publish');
  const after = useViewerStore.getState();
  assert.ok(dataMutationPermission(after, after.layerStackModelId!).allowed, 'edits are allowed again once Publish finished');
  assert.deepEqual(pendingCompositionMutations(), [], 'the published run edit is not pending for the next draft');
});

for (const mode of ['flow', 'viewer', 'session'] as const) {
  it(`#12402 ${mode} publish failure leaves the error card without Retry`, async (t: TestContext) => {
    const modelId = await publishableRun(mode === 'flow');
    if (mode === 'session') await editInSession(t);

    const store = await getBrowserLayerStore();
    const refSize = store.getRef(DEFAULT_LOCAL_REF)?.layers.length ?? 0;
    const viewport = render(<ViewportLoadErrorCard />);
    failPreflightRead(t);
    if (mode === 'flow') {
      pressPublish();
    } else {
      await act(async () => assert.rejects(
        publishLocalLayerDraft(mode, 'Fire pass', 'alice', { addIfcxOverlays: hookApi!.addIfcxOverlays }),
        /re-composition did not load/,
      ));
    }
    await waitFor(() => viewport.querySelector('[role="alert"]') !== null, 'the viewport shows the failed recomposition');
    await settle();
    assert.equal(useViewerStore.getState().layerStack.length, 1, 'the published layer has not loaded');
    assert.equal(useViewerStore.getState().undoStacks.get(modelId)?.length, 1, 'the edit stays pending after failure');
    assert.equal(store.getRef(DEFAULT_LOCAL_REF)?.layers.length, refSize + 1, 'the published layer is already on the local ref');
    const hasRetry = [...viewport.querySelectorAll('button')].some((button) => button.textContent?.trim() === 'Retry');
    assert.equal(hasRetry, false, 'Retry would replay the load outside the publish workflow');
  });
}

const CLOSES_MODELS = /would close the other open models\. Export the changes .*, then close them\./;
/** #14706: refused once the layer is written, so it says that the layer is there. */
const STORED = /published onto .* but not loaded, because another model was being opened .* already in that layer; publishing them again adds a second layer\./;
const refSize = async () => (await getBrowserLayerStore()).getRef(DEFAULT_LOCAL_REF)?.layers.length ?? 0;
/** Opens an IFC model beside the composition, with a pending edit of its own unless `edited` is false. */
function openHouse(edited = true): void {
  const house = { id: 'house', name: 'house.ifc', loadedAt: 1, visible: true, collapsed: false, idOffset: 1000, maxExpressId: 10, ifcDataStore: { schemaVersion: 'IFC4' }, geometryResult: null } as unknown as FederatedModel;
  const edit = { id: 'house-1', type: 'UPDATE_PROPERTY', timestamp: 1, modelId: 'house', entityId: 5, psetName: 'P', propName: 'N', newValue: 'V' } as never;
  useViewerStore.setState((state) => ({
    models: new Map([...state.models, ['house', house]]),
    undoStacks: edited ? new Map([...state.undoStacks, ['house', [edit]]]) : state.undoStacks,
  }));
}

for (const mode of ['flow', 'viewer', 'session'] as const) {
  it(`#14632 ${mode} publish is refused before anything is written while another model is open`, async (t: TestContext) => {
    const modelId = await publishableRun(mode === 'flow');
    if (mode === 'session') await editInSession(t);
    const written = await refSize(), { collabDraftBaseline, ifcDataStore } = useViewerStore.getState();
    act(() => openHouse());
    if (mode === 'flow') {
      const publish = [...document.querySelectorAll('button')].find((el) => el.textContent?.trim() === 'Publish');
      assert.equal(publish?.disabled, true, 'Publish is disabled');
      assert.match(document.body.textContent ?? '', CLOSES_MODELS);
    } else {
      await act(async () => assert.rejects(publishLocalLayerDraft(mode, 'Fire pass', 'alice', { addIfcxOverlays: hookApi!.addIfcxOverlays }), CLOSES_MODELS));
    }
    const state = useViewerStore.getState();
    assert.deepEqual([...state.models.keys()], [modelId, 'house']);
    assert.deepEqual([...state.undoStacks].map(([id, stack]) => [id, stack.length]), [[modelId, 1], ['house', 1]], 'the draft and the edit of the other model are still pending');
    assert.equal(state.collabDraftBaseline, collabDraftBaseline, 'the session draft starts where it did');
    assert.equal(state.ifcDataStore, ifcDataStore, 'nothing was loaded again');
    assert.equal(state.layerStack.length, 1);
    assert.equal(await refSize(), written, 'no layer was written');
  });

  it(`#14632 a model added while ${mode} publish reloads the stack stays open`, async (t: TestContext) => {
    const modelId = await publishableRun(mode === 'flow');
    if (mode === 'session') await editInSession(t);
    const { collabDraftBaseline } = useViewerStore.getState();
    onPreflightRead(t, () => openHouse(false));
    if (mode === 'flow') {
      pressPublish();
      await waitFor(() => getToasts().some((item) => item.type === 'error' && STORED.test(item.message)), 'Publish says why it stopped');
    } else {
      await act(async () => assert.rejects(publishLocalLayerDraft(mode, 'Fire pass', 'alice', { addIfcxOverlays: hookApi!.addIfcxOverlays }), STORED));
    }
    const state = useViewerStore.getState();
    assert.deepEqual([...state.models.keys()], [modelId, 'house']);
    assert.equal(state.undoStacks.get(modelId)?.length, 1, 'the draft is still pending');
    assert.equal(state.collabDraftBaseline, collabDraftBaseline, 'the session draft still starts where it did');
    assert.equal(state.loading, false);
  });
}

const STILL_LOADING = /A model is still loading\. Wait until it has loaded before you publish\./;
/** Starts adding a sample whose first read waits for `release`, as a large file's does. */
function addSlowly(): { added: Promise<string | null>; release: () => void } {
  const { file, release } = slowSample('hello-wall.ifcx');
  return { added: hookApi!.addModel(file), release };
}
/** The slow add finishes beside the composition, and the draft is still there. */
async function bothStayOpen(slow: ReturnType<typeof addSlowly>, modelId: string): Promise<void> {
  slow.release();
  let added: string | null = null;
  await act(async () => { added = await slow.added; });
  const state = useViewerStore.getState();
  assert.ok(added, 'the model was added');
  assert.deepEqual([...state.models.keys()], [modelId, added]);
  assert.equal(state.undoStacks.get(modelId)?.length, 1, 'the draft is still pending');
  assert.equal(state.layerStack.length, 1);
}

for (const mode of ['flow', 'viewer', 'session'] as const) {
  it(`#14632 ${mode} publish is refused before anything is written while another model is loading`, async (t: TestContext) => {
    const modelId = await publishableRun(mode === 'flow');
    if (mode === 'session') await editInSession(t);
    const written = await refSize(), { collabDraftBaseline } = useViewerStore.getState();
    let slow!: ReturnType<typeof addSlowly>;
    act(() => { slow = addSlowly(); });
    await waitFor(() => useViewerStore.getState().loading, 'the add is running');
    await settle();
    if (mode === 'flow') {
      const publish = [...document.querySelectorAll('button')].find((el) => el.textContent?.trim() === 'Publish');
      assert.equal(publish?.disabled, true, 'Publish is disabled');
      assert.match(document.body.textContent ?? '', STILL_LOADING);
    } else {
      await act(async () => assert.rejects(publishLocalLayerDraft(mode, 'Fire pass', 'alice', { addIfcxOverlays: hookApi!.addIfcxOverlays }), STILL_LOADING));
    }
    assert.equal(await refSize(), written, 'no layer was written');
    await bothStayOpen(slow, modelId);
    assert.equal(useViewerStore.getState().collabDraftBaseline, collabDraftBaseline, 'the session draft starts where it did');
  });

  it(`#14632 a model whose load starts while ${mode} publish reads the new layer is not dropped`, async (t: TestContext) => {
    const modelId = await publishableRun(mode === 'flow');
    if (mode === 'session') await editInSession(t);
    const written = await refSize(), { collabDraftBaseline } = useViewerStore.getState();
    let slow: ReturnType<typeof addSlowly> | undefined;
    const read = Blob.prototype.arrayBuffer;
    t.mock.method(Blob.prototype, 'arrayBuffer', async function (this: Blob) {
      if (!slow && this instanceof File) slow = addSlowly(); // the published layer is the first file read
      return read.call(this);
    });
    if (mode === 'flow') {
      pressPublish();
      await waitFor(() => getToasts().some((item) => item.type === 'error' && STORED.test(item.message)), 'Publish says why it stopped');
    } else {
      await act(async () => assert.rejects(publishLocalLayerDraft(mode, 'Fire pass', 'alice', { addIfcxOverlays: hookApi!.addIfcxOverlays }), STORED));
    }
    assert.equal(await refSize(), written + 1, 'the layer is stored');
    assert.ok(slow, 'precondition: the add started during the publish');
    await bothStayOpen(slow, modelId);
    assert.equal(useViewerStore.getState().collabDraftBaseline, collabDraftBaseline, 'the session draft still starts where it did');
  });
}

it('#14632 the draft section keeps its text and can publish again once the other model is closed', async () => {
  await publishableRun(false);
  const section = render(<LayerDraftSection />);
  const publish = () => [...section.querySelectorAll('button')].find((el) => el.textContent?.trim() === 'Publish')!;
  const intent = section.querySelector('input')!;
  type(intent, 'Fire pass');
  assert.equal(publish().disabled, false);

  act(() => openHouse());
  assert.equal(publish().disabled, true);
  assert.match(section.querySelector('output')?.textContent ?? '', CLOSES_MODELS);
  act(() => useViewerStore.getState().removeModel('house'));
  await settle(); // the panels read a removal once it is complete
  assert.equal(section.querySelector('output'), null);
  act(() => useViewerStore.setState({ loading: true }));
  assert.equal(publish().disabled, true);
  assert.match(section.querySelector('output')?.textContent ?? '', STILL_LOADING);
  act(() => useViewerStore.setState({ loading: false }));
  assert.equal(publish().disabled, false);
  assert.equal(intent.value, 'Fire pass');
});

it('#14706 the draft section says that a layer refused at its load is already stored', async (t: TestContext) => {
  const modelId = await publishableRun(false);
  const section = render(<LayerDraftSection />);
  type(section.querySelector('input')!, 'Fire pass');
  const written = await refSize();
  onPreflightRead(t, () => openHouse(false));
  click([...section.querySelectorAll('button')].find((el) => el.textContent?.trim() === 'Publish')!);
  await waitFor(() => getToasts().some((item) => item.type === 'error'), 'the section says why it stopped');
  assert.match(getToasts().find((item) => item.type === 'error')!.message, STORED);
  assert.equal(await refSize(), written + 1);
  assert.equal(useViewerStore.getState().undoStacks.get(modelId)?.length, 1, 'the draft is still pending');
});

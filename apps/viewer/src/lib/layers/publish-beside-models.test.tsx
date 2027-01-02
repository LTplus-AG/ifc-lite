/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14633: publishing a layer loads the layer stack again in its place, while the other open models stay open with
 * their pending edits, visibility and position. Real loader, real composition, real local layer store. The other
 * model is a GLB, which joins the federation through the same `addModel` as an IFC file and needs no geometry engine.
 */
import '@/test/setup-dom.js';
import { afterEach, beforeEach, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createCollabSession, createEntity, setAttribute } from '@ifc-lite/collab';
import type { RunResult } from '@ifc-lite/flow';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { FlowPublishButton } from '@/components/viewer/flow/FlowPublishButton';
import { LayerDiffView } from '@/components/viewer/layers/LayerDiffView';
import { useIfcFederation } from '@/hooks/useIfcFederation';
import { useIfcLoader } from '@/hooks/useIfcLoader';
import { newFlowDocument } from '@/lib/flow/persistence';
import { startWorkflowRun } from '@/lib/flow/run-session';
import { flowRegistry } from '@/lib/flow/runner';
import { resolveEntityRef, useViewerStore } from '@/store';
import { failPreflightRead, onPreflightRead } from '@/test/preflight-read.js';
import { cleanup, click, render, settle, waitFor } from '@/test/render.js';
import { buildTriangleGlb } from '@/test/triangle-glb.js';
import { DEFAULT_LOCAL_REF, getBrowserLayerStore } from './browser-store.js';
import { publishLocalLayerDraft } from './draft-workflow.js';
import { pendingCompositionMutations } from './pending.js';

const WALL = 'wall-guid-1';
const FIRE = 'bsi::ifc::v5a::Pset_FireSafety::FireRating';
const base = {
  header: { id: 'base-layer', ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: 't', timestamp: '2026-07-11T00:00:00Z' },
  imports: [], schemas: {},
  data: [{ path: WALL, attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: 'u' }, [FIRE]: { type: 'IfcLabel', value: 'REI60' } } }],
};
const MODES = ['flow', 'viewer', 'session'] as const;
type Mode = (typeof MODES)[number];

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
  useViewerStore.setState({ undoStacks: new Map(), dirtyModels: new Set(), flowLastRunWindow: null, collabRoomModels: new Map() });
});

const store = () => useViewerStore.getState();
const refSize = async () => (await getBrowserLayerStore()).getRef(DEFAULT_LOCAL_REF)?.layers.length ?? 0;
const propertyEdit = (id: string, modelId: string, entityId: number, newValue: string, timestamp: number) =>
  ({ id, type: 'UPDATE_PROPERTY', timestamp, modelId, entityId, psetName: 'Pset_FireSafety', propName: 'FireRating', newValue }) as never;

/** The layer stack with one pending edit of a Flow run, and another model with a pending edit of its own. */
async function stackBesideHouse(): Promise<{ stack: string; house: string; run: RunResult }> {
  await act(async () => hookApi!.loadFederatedIfcx([new File([JSON.stringify(base)], 'base.ifcx', { type: 'application/json' })]));
  const { layerStackModelId: stack, layerStackPathToId } = store();
  const wall = layerStackPathToId?.get(WALL);
  assert.ok(stack && wall !== undefined, 'precondition: the base composed with its wall');
  const house = await act(async () => hookApi!.addModel(new File([buildTriangleGlb(1)], 'house.glb', { type: 'model/gltf-binary' })));
  assert.ok(house, 'precondition: the other model is open');
  const at = Date.now();
  act(() => useViewerStore.setState({
    undoStacks: new Map([[stack, [propertyEdit('run-1', stack, wall, 'REI90', at)]], [house, [propertyEdit('house-1', house, 1, 'EI30', 1)]]]),
    dirtyModels: new Set([stack, house]),
    flowLastRunWindow: { start: at, end: at, doc: newFlowDocument('Fire pass'), mutationIds: new Set(['run-1']), writingNodes: [{ nodeId: 'writer', trackingKey: 'writer' }] },
  }));
  return { stack, house, run: { ok: true, writes: 1, outputs: new Map(), graphOutputs: [], reports: [], log: [], review: [] } };
}

/** A collaboration session with one edit of the wall since its baseline. */
async function editInSession(t: TestContext): Promise<void> {
  const session = await createCollabSession({ roomId: 'publish-beside', user: { id: 'u1', name: 'alice' }, provider: 'memory' });
  t.after(() => { useViewerStore.setState({ collabSession: null, collabDraftBaseline: null }); session.dispose(); });
  createEntity(session.doc, WALL, { ifcClass: 'IfcWall' });
  const baseline = session.captureDocState();
  setAttribute(session.doc, WALL, FIRE, 'REI90');
  await act(async () => useViewerStore.setState({ collabSession: session, collabDraftBaseline: baseline }));
}

const publishDraft = (mode: 'viewer' | 'session') => publishLocalLayerDraft(mode, 'Fire pass', 'alice', { addIfcxOverlays: hookApi!.addIfcxOverlays });
/** Publishes in `mode`. The text it ends with: the toast in Flow, else the error, or '' when it completed. */
async function publish(mode: Mode, run: RunResult): Promise<string> {
  if (mode !== 'flow') {
    let refusal = '';
    await act(async () => { await publishDraft(mode).catch((error: unknown) => { refusal = String(error); }); });
    return refusal;
  }
  render(<FlowPublishButton registry={flowRegistry()} lastRun={run} lastError={null} />);
  await settle();
  const button = [...document.querySelectorAll('button')].find((el) => el.textContent?.trim() === 'Publish');
  assert.ok(button && !button.disabled, 'Publish is enabled while another model with its own edits is open');
  click(button);
  const outcome = () => getToasts().find((item) => item.type === 'error' || item.message.startsWith('Published layer'));
  await waitFor(() => outcome() !== undefined, 'Publish ends');
  await settle();
  return outcome()!.type === 'error' ? outcome()!.message : '';
}

for (const mode of MODES) {
  it(`#14633 ${mode} publish keeps the other model with its edits and stacks the layer`, async (t: TestContext) => {
    const { stack, house, run } = await stackBesideHouse();
    if (mode === 'session') await editInSession(t);
    act(() => { store().setActiveModel(house); store().setModelVisibility(house, false); store().setModelPositionLocked(house, true); });
    const houseBefore = store().models.get(house)!, houseEdits = store().undoStacks.get(house);

    assert.equal(await publish(mode, run), '');

    const after = store(), next = after.layerStackModelId;
    assert.ok(next && next !== stack, 'the stack was loaded again');
    assert.deepEqual([...after.models.keys()].sort(), [house, next].sort(), 'the other model is still open, the old stack is not');
    assert.equal(after.layerStack.length, 2, 'the published layer is on the stack');
    assert.equal(after.undoStacks.get(house), houseEdits, 'the other model keeps its pending edit');
    assert.ok(after.dirtyModels.has(house));
    assert.deepEqual([...after.undoStacks].filter(([id, edits]) => id !== house && edits.length > 0), [], 'the published edit is not pending any more');
    assert.deepEqual(pendingCompositionMutations(), []);
    const houseAfter = after.models.get(house)!;
    assert.equal(houseAfter.ifcDataStore, houseBefore.ifcDataStore, 'it was not loaded again');
    assert.equal(houseAfter.geometryResult, houseBefore.geometryResult);
    assert.equal(houseAfter.visible, false);
    assert.equal(houseAfter.collapsed, houseBefore.collapsed);
    assert.equal(after.modelPlacement.placements.get(house)?.locked, true);
    assert.equal(after.activeModelId, house);
    assert.equal(after.models.get(next)!.visible, true);
    assert.equal(after.loading, false);
  });

  it(`#14633 a ${mode} publish that cannot load the stack again leaves it open with its draft`, async (t: TestContext) => {
    const { stack, house, run } = await stackBesideHouse();
    if (mode === 'session') await editInSession(t);
    const { models, layerStack, collabDraftBaseline } = store(), written = await refSize();
    failPreflightRead(t);

    assert.match(await publish(mode, run), /did not load/);

    const after = store();
    assert.deepEqual([...after.models.keys()], [stack, house]);
    assert.equal(after.models.get(stack)!.ifcDataStore, models.get(stack)!.ifcDataStore, 'the old composition is still open');
    assert.deepEqual([...after.models.values()].map((model) => [model.visible, model.collapsed]), [...models.values()].map((model) => [model.visible, model.collapsed]));
    assert.equal(after.layerStackModelId, stack);
    assert.equal(after.layerStack, layerStack);
    assert.deepEqual([...after.undoStacks].map(([id, edits]) => [id, edits.length]), [[stack, 1], [house, 1]], 'both drafts are still pending');
    assert.equal(after.collabDraftBaseline, collabDraftBaseline, 'the session draft starts where it did');
    assert.equal(await refSize(), written + 1, 'the layer is stored');
  });
}

it('#14633 the reloaded stack keeps its own name, visibility, lock and place as the active model', async () => {
  const { stack, run } = await stackBesideHouse();
  act(() => { store().setModelName(stack, 'Design'); store().setActiveModel(stack); store().setModelVisibility(stack, false); store().setModelPositionLocked(stack, true); });
  assert.equal(await publish('viewer', run), '');
  const after = store(), next = after.layerStackModelId!, model = after.models.get(next)!;
  assert.notEqual(next, stack);
  assert.equal(model.name, 'Design');
  assert.equal(model.visible, false);
  assert.equal(after.modelPlacement.placements.get(next)?.locked, true);
  assert.equal(after.activeModelId, next);
  assert.equal(after.ifcDataStore, model.ifcDataStore);
  assert.equal(model.sourceFile, undefined, 'the base file alone is not the source of a stack');
  assert.equal(model.sourceFingerprint, undefined);
});

it('#14633 a workflow that starts while the stack loads leaves the old stack in place', async (t: TestContext) => {
  const { stack, house, run } = await stackBesideHouse();
  let started = false;
  onPreflightRead(t, () => { started = true; const workflow = startWorkflowRun(); t.after(() => workflow.release()); });
  assert.match(await publish('viewer', run), /published onto .* but not loaded, because .* a workflow was started/);
  assert.ok(started);
  const after = store();
  assert.deepEqual([...after.models.keys()], [stack, house], 'the replacement was taken out again');
  assert.equal(after.layerStackModelId, stack);
  assert.equal(after.layerStack.length, 1);
  assert.equal(after.undoStacks.get(stack)?.length, 1);
});

it('#14633 closing the stack while it is loaded again does not bring it back', async (t: TestContext) => {
  const { stack, house, run } = await stackBesideHouse();
  onPreflightRead(t, () => store().removeModel(stack));
  assert.match(await publish('viewer', run), /did not load/);
  const after = store();
  assert.deepEqual([...after.models.keys()], [house]);
  assert.equal(after.layerStack.length, 0);
  assert.equal(after.undoStacks.get(house)?.length, 1);
});

it('#14633 a second publish beside the other model stacks a third layer, and a change selects the stack\'s own wall', async () => {
  const { house, run } = await stackBesideHouse();
  assert.equal(await publish('viewer', run), '');
  const first = store(), wall = first.layerStackPathToId!.get(WALL)!;
  act(() => useViewerStore.setState({ undoStacks: new Map([...first.undoStacks, [first.layerStackModelId!, [propertyEdit('second', first.layerStackModelId!, wall, 'REI120', 2)]]]) }));
  assert.equal(await publish('viewer', run), '');
  const after = store(), stack = after.layerStackModelId!;
  assert.equal(after.layerStack.length, 3);
  assert.deepEqual([...after.models.keys()].sort(), [house, stack].sort());
  assert.ok(after.models.get(stack)!.idOffset > 0, 'precondition: the reloaded stack has ids of its own');

  const view = render(<LayerDiffView entry={after.layerStack[2]} diff={{ added: [WALL], deleted: [], modified: [] }} />);
  click(view.querySelector(`button[title="${WALL}"]`)!);
  const [selected] = store().selectedEntityIds;
  assert.deepEqual(resolveEntityRef(selected), { modelId: stack, expressId: after.layerStackPathToId!.get(WALL)! });
});

it('#14633 a session that shares the other model too is not frozen into the stack', async (t: TestContext) => {
  const { stack, house, run } = await stackBesideHouse();
  await editInSession(t);
  act(() => useViewerStore.setState({ collabRoomModels: new Map([[stack, { slotId: 'm0', pathPrefix: '/m0' }], [house, { slotId: 'm1', pathPrefix: '/m1' }]]) }));
  const written = await refSize(), { collabDraftBaseline } = store();
  assert.match(await publish('session', run), /shares other open models too/);
  assert.equal(await refSize(), written, 'no layer was written');
  assert.equal(store().collabDraftBaseline, collabDraftBaseline);
  assert.deepEqual([...store().models.keys()], [stack, house]);
});

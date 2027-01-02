/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12217: a session-mode layer draft recomposes through loadFile, which can now
 * refuse at its commit when a workflow starts during its preflight read. The
 * draft must not have cleared its pending edits before that refusal: they stay
 * until the layer holding them has loaded. The collab baseline still moves
 * before the load, as on main: the layer on the local ref holds those edits.
 *
 * Real loader, real composition, real memory collab session.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createCollabSession, createEntity, setAttribute, type CollabSession } from '@ifc-lite/collab';
import { useViewerStore } from '@/store';
import { startWorkflowRun } from '@/lib/flow/run-session';
import { useIfcFederation } from '@/hooks/useIfcFederation';
import { bindLoadRecovery } from '@/hooks/loadRecoveryActions';
import { useIfcLoader } from '@/hooks/useIfcLoader';
import { editAtPreflightRead, failPreflightRead, onPreflightRead } from '@/test/preflight-read.js';
import { dataMutationPermission, type MutationDenialReason } from '@/store/mutation-permission';
import { useMutationDenialReason } from '@/hooks/useMutationDenialReason';
import { getOrCreateMutationView } from '@/sdk/adapters/mutation-view';
import { installProductLayers, productRecovery } from '../product/install.js';
import { extractStackState } from '@ifc-lite/merge';
import { publishCollabDraft } from './publish.js';
import { pendingCompositionMutations } from './pending.js';
import { publishLocalLayerDraft } from './draft-workflow.js';
import { DEFAULT_LOCAL_REF, getBrowserLayerStore } from './browser-store.js';

function ifcxFile(name: string): File {
  const json = { header: { id: 'h', ifcxVersion: 'ifcx-alpha', dataVersion: '1', author: 't', timestamp: '' }, imports: [], schemas: {}, data: [] };
  return new File([JSON.stringify(json)], name, { type: 'application/json' });
}

let hookApi: ReturnType<typeof useIfcFederation> | null = null;
function Probe(): null {
  hookApi = useIfcFederation(useIfcLoader().loadFile);
  return null;
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let session: CollabSession | null = null;
const cleanups: Array<() => void> = [];

beforeEach(async () => {
  useViewerStore.getState().resetViewerState();
  useViewerStore.getState().clearAllModels();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<Probe />));
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  useViewerStore.setState({ collabSession: null, collabDraftBaseline: null, undoStacks: new Map(), dirtyModels: new Set() } as never);
  session?.dispose();
  session = null;
  const current = root;
  root = null;
  if (current) await act(async () => current.unmount());
  container?.remove();
});

it('a session draft refused at loadFile\'s commit keeps its pending edits', async (t: TestContext) => {
  await act(async () => hookApi!.loadFederatedIfcx([ifcxFile('base.ifcx')]));
  assert.equal(useViewerStore.getState().layerStack.length, 1, 'precondition: a composed stack');

  session = await createCollabSession({ roomId: 'draft-room', user: { id: 'u1', name: 'alice' }, provider: 'memory' });
  createEntity(session.doc, 'wall-guid-1', { ifcClass: 'IfcWall' });
  const baseline = session.captureDocState();
  setAttribute(session.doc, 'wall-guid-1', 'bsi::ifc::v5a::Pset_FireSafety::FireRating', 'REI90');
  const [modelId] = useViewerStore.getState().models.keys();
  const pending = { id: 'pending', type: 'UPDATE_ATTRIBUTE', timestamp: 1, modelId, entityId: 1, attributeName: 'Name', newValue: 'W' };
  useViewerStore.setState({
    collabSession: session, collabDraftBaseline: baseline, collabPeers: [],
    undoStacks: new Map([[modelId, [pending]]]), dirtyModels: new Set([modelId]),
  } as never);

  // A workflow starts during loadFile's preflight head read (a Blob slice), after every entry check.
  let started = false;
  onPreflightRead(t, () => { started = true; const run = startWorkflowRun(); cleanups.push(() => run.release()); });

  await act(async () => assert.rejects(publishLocalLayerDraft('session', 'fire pass', 'alice', { addIfcxOverlays: hookApi!.addIfcxOverlays }), /published onto .* but not loaded, because .* a workflow was started/));
  assert.ok(started, 'the workflow started during the recomposition\'s preflight read');
  const after = useViewerStore.getState();
  assert.equal(after.undoStacks.get(modelId)?.length, 1, 'the pending edit survives the refusal');
  assert.ok(after.dirtyModels.has(modelId));
});

it('#14706 a peer\'s edit made while a refused layer loads is pending, but not in that layer', async (t: TestContext) => {
  await act(async () => hookApi!.loadFederatedIfcx([ifcxFile('base.ifcx')]));
  session = await createCollabSession({ roomId: 'draft-room-peer', user: { id: 'u1', name: 'alice' }, provider: 'memory' });
  createEntity(session.doc, 'wall-guid-1', { ifcClass: 'IfcWall' });
  const baseline = session.captureDocState();
  setAttribute(session.doc, 'wall-guid-1', 'bsi::ifc::v5a::Pset_FireSafety::FireRating', 'REI90');
  useViewerStore.setState({ collabSession: session, collabDraftBaseline: baseline, collabPeers: [], collabPeersSinceBaseline: false } as never);
  let endRun = () => {};
  onPreflightRead(t, () => {
    setAttribute(session!.doc, 'wall-guid-1', 'bsi::ifc::v5a::Pset_FireSafety::Compartment', 'peer');
    const run = startWorkflowRun();
    endRun = () => run.release();
    cleanups.push(endRun);
  });
  const publish = (addIfcxOverlays: NonNullable<typeof hookApi>['addIfcxOverlays']) => publishLocalLayerDraft('session', 'fire pass', 'alice', { addIfcxOverlays });
  const newestLayer = async () => {
    const store = await getBrowserLayerStore();
    return JSON.stringify(store.loadLayer(store.getRef(DEFAULT_LOCAL_REF)!.layers.at(-1)!)!.data);
  };

  await act(async () => assert.rejects(publish(hookApi!.addIfcxOverlays), /The published edits stay pending and are already in that layer/));
  const refused = await newestLayer();
  assert.match(refused, /REI90/);
  assert.doesNotMatch(refused, /peer/);

  endRun();
  await act(async () => publish(async () => 'loaded'));
  const next = await newestLayer();
  assert.match(next, /REI90/, 'the published edit is in a second layer');
  assert.match(next, /peer/, 'the peer\'s edit was still pending');
});

it('a session draft that loads moves the baseline to before the load and clears its edits', async () => {
  await act(async () => hookApi!.loadFederatedIfcx([ifcxFile('base.ifcx')]));
  session = await createCollabSession({ roomId: 'draft-room-2', user: { id: 'u1', name: 'alice' }, provider: 'memory' });
  createEntity(session.doc, 'wall-guid-1', { ifcClass: 'IfcWall' });
  const baseline = session.captureDocState();
  setAttribute(session.doc, 'wall-guid-1', 'bsi::ifc::v5a::Pset_FireSafety::FireRating', 'REI90');
  const [modelId] = useViewerStore.getState().models.keys();
  useViewerStore.setState({
    collabSession: session, collabDraftBaseline: baseline, collabPeers: [], collabPeersSinceBaseline: false,
    undoStacks: new Map([[modelId, [{ id: 'pending', type: 'UPDATE_ATTRIBUTE', timestamp: 1, modelId, entityId: 1, attributeName: 'Name', newValue: 'W' }]]]),
  } as never);
  const forkPoint = session.captureDocState();

  let remoteDuringLoad = false;
  const outcome = await act(async () => publishLocalLayerDraft('session', 'fire pass', 'alice', {
    addIfcxOverlays: async (files) => {
      // A peer joins and edits while the recomposition runs: that edit belongs to the next draft,
      // and the next draft is hybrid.
      setAttribute(session!.doc, 'wall-guid-1', 'bsi::ifc::v5a::Pset_FireSafety::FireRating', 'REI120');
      useViewerStore.setState({ collabPeersSinceBaseline: true });
      remoteDuringLoad = true;
      return hookApi!.addIfcxOverlays(files);
    },
  }));

  assert.equal(outcome.state, 'completed');
  assert.ok(remoteDuringLoad);
  const after = useViewerStore.getState();
  assert.deepEqual([...(after.collabDraftBaseline ?? [])], [...forkPoint], 'the baseline is the doc state captured before the load');
  assert.equal(after.collabPeersSinceBaseline, true, 'a peer seen during the load still marks the next draft hybrid');
  assert.equal(after.undoStacks.get(modelId), undefined, 'the published edits were cleared');
});

for (const replaced of [false, true]) {
  it(`a session draft whose recomposition fails ${replaced ? 'after' : 'before'} the scene is replaced ${replaced ? 'starts after the published edits' : 'keeps its edits in the next draft'}`, async (t: TestContext) => {
    await act(async () => hookApi!.loadFederatedIfcx([ifcxFile('base.ifcx')]));
    session = await createCollabSession({ roomId: `draft-room-fails-${replaced}`, user: { id: 'u1', name: 'alice' }, provider: 'memory' });
    createEntity(session.doc, 'wall-guid-1', { ifcClass: 'IfcWall' });
    const baseline = session.captureDocState();
    setAttribute(session.doc, 'wall-guid-1', 'bsi::ifc::v5a::Pset_FireSafety::FireRating', 'REI90');
    useViewerStore.setState({ collabSession: session, collabDraftBaseline: baseline, collabPeers: [], collabPeersSinceBaseline: false } as never);
    const published = session.captureDocState();
    if (!replaced) failPreflightRead(t);
    let reset = false;

    await act(async () => assert.rejects(publishLocalLayerDraft('session', 'fire pass', 'alice', {
      addIfcxOverlays: async (files, options) => {
        useViewerStore.setState({ collabPeersSinceBaseline: true }); // a peer joins during the load
        return hookApi!.addIfcxOverlays(files, {
          ...options,
          onPrimaryReset: () => { reset = true; options?.onPrimaryReset?.(); throw new Error('failed after the reset'); },
        });
      },
    }), /re-composition did not load/));

    const after = useViewerStore.getState();
    assert.equal(reset, replaced, 'precondition: the failure came where the case says');
    assert.deepEqual([...(after.collabDraftBaseline ?? [])], [...(replaced ? published : baseline)]);
    assert.equal(after.collabPeersSinceBaseline, true, 'the peer still marks the next draft hybrid');
  });
}

it('#12335 a viewer draft whose recomposition fails keeps its pending edits', async (t: TestContext) => {
  const FIRE = 'bsi::ifc::v5a::Pset_FireSafety::FireRating';
  const base = { header: { id: 'base-layer', ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: 't', timestamp: '' }, imports: [], schemas: {},
    data: [{ path: 'wall-guid-1', attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: 'u' }, [FIRE]: { type: 'IfcLabel', value: 'REI60' } } }] };
  await act(async () => hookApi!.loadFederatedIfcx([new File([JSON.stringify(base)], 'base.ifcx', { type: 'application/json' })]));
  const { layerStackModelId: modelId, layerStackPathToId } = useViewerStore.getState();
  const wall = layerStackPathToId?.get('wall-guid-1');
  assert.ok(modelId && wall !== undefined, 'precondition: the base composed with its wall');
  const pending = { id: 'pending', type: 'UPDATE_PROPERTY', timestamp: 1, modelId, entityId: wall, psetName: 'Pset_FireSafety', propName: 'FireRating', newValue: 'REI90' };
  useViewerStore.setState({ undoStacks: new Map([[modelId, [pending]]]), dirtyModels: new Set([modelId]) } as never);

  failPreflightRead(t); // the recomposed base is unreadable, before the scene is replaced
  await act(async () => assert.rejects(publishLocalLayerDraft('viewer', 'fire pass', 'alice', { addIfcxOverlays: hookApi!.addIfcxOverlays }), /re-composition did not load it/));
  assert.ok(useViewerStore.getState().error, 'the card says why');
  assert.equal(useViewerStore.getState().undoStacks.get(modelId)?.length, 1, 'the pending edit survives the failed recomposition');
});

const LATE_FIRE = 'bsi::ifc::v5a::Pset_FireSafety::FireRating';
/** #12340: composes a base whose wall can take a native edit, and optionally seeds one pending edit on it. */
async function composeWall(seed = true): Promise<{ modelId: string; wall: number }> {
  const base = { header: { id: 'base-layer', ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: 't', timestamp: '' }, imports: [], schemas: {},
    data: [{ path: 'wall-guid-1', attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: 'u' }, [LATE_FIRE]: { type: 'IfcLabel', value: 'REI60' } } }] };
  await act(async () => hookApi!.loadFederatedIfcx([new File([JSON.stringify(base)], 'base.ifcx', { type: 'application/json' })]));
  const { layerStackModelId: modelId, layerStackPathToId } = useViewerStore.getState();
  const wall = layerStackPathToId?.get('wall-guid-1');
  assert.ok(modelId && wall !== undefined, 'precondition: the base composed with its wall');
  getOrCreateMutationView(useViewerStore, modelId); // as the property editor does before its first edit
  if (seed) assert.ok(useViewerStore.getState().setProperty(modelId, wall, 'Pset_FireSafety', 'FireRating', 'REI90'), 'precondition: the wall takes a native edit');
  return { modelId, wall };
}

// #14827: undo is local even when the layer reached the ref before reload failed.
for (const failure of ['unreadable', 'busy'] as const) {
  it(`#14827 local undo leaves the stored edit and a later peer edit intact after a ${failure} reload`, async (t: TestContext) => {
    const { modelId, wall } = await composeWall(false);
    const view = getOrCreateMutationView(useViewerStore, modelId);
    assert.ok(view);
    const mark = () => view.getForEntity(wall).find(set => set.name === 'Pset_FireSafety')
      ?.properties.find(row => row.name === 'Mark')?.value;
    const store = await getBrowserLayerStore();
    const layers = () => store.getRef(DEFAULT_LOCAL_REF)?.layers ?? [];
    const start = layers().length;
    const base = useViewerStore.getState().layerStack.map(entry => entry.file);
    assert.ok(useViewerStore.getState().setProperty(modelId, wall, 'Pset_FireSafety', 'Mark', 'A'));
    assert.equal(mark(), 'A');
    if (failure === 'unreadable') failPreflightRead(t);
    else onPreflightRead(t, () => {
      const run = startWorkflowRun();
      cleanups.push(() => run.release());
    });
    await act(async () => assert.rejects(
      publishLocalLayerDraft('viewer', 'add mark', 'alice', { addIfcxOverlays: hookApi!.addIfcxOverlays }),
      /Undo in this session does not remove edits from the stored layer/,
    ));
    if (failure === 'busy') cleanups.pop()!();
    assert.equal(layers().length, start + 1);
    assert.equal(pendingCompositionMutations().length, 1);
    const stored = store.loadLayer(layers()[start]!);
    const key = 'bsi::ifc::v5a::Pset_FireSafety::Mark';
    const label = { type: 'IfcLabel', value: 'A' };
    const component = (files: typeof base) => extractStackState(files).get('wall-guid-1')?.components.get('pset:Pset_FireSafety');
    assert.deepEqual(component([...base, stored])?.[key], label);

    session = await createCollabSession({ roomId: 'stored-undo', user: { id: 'u2', name: 'bob' }, provider: 'memory' });
    createEntity(session.doc, 'wall-guid-1', { ifcClass: 'IfcWall' });
    const baseline = session.captureDocState();
    setAttribute(session.doc, 'wall-guid-1', LATE_FIRE, 'REI120');
    await publishCollabDraft({ store, doc: session.doc, baseline, stackFiles: [...base, stored],
      intent: 'peer rating', authorPrincipal: 'bob', hybrid: false, refName: DEFAULT_LOCAL_REF });

    await act(async () => { useViewerStore.getState().undo(modelId); });
    assert.equal(mark(), undefined);
    assert.equal(pendingCompositionMutations().length, 0);
    const appended = layers().slice(start).map(id => store.loadLayer(id));
    assert.equal(appended.length, 2);
    const saved = component([...base, ...appended]);
    assert.deepEqual(saved?.[key], label);
    assert.equal(saved?.[LATE_FIRE], 'REI120');
  });
}

let denial: MutationDenialReason | null | undefined;
function DenialProbe(): null { denial = useMutationDenialReason(); return null; }

it('#12340 a viewer draft refuses an edit made while its recomposition runs, instead of dropping it', async (t: TestContext) => {
  const { modelId, wall } = await composeWall();
  const seen = editAtPreflightRead(t, modelId, wall);

  const outcome = await act(async () => publishLocalLayerDraft('viewer', 'fire pass', 'alice', { addIfcxOverlays: hookApi!.addIfcxOverlays }));
  assert.equal(outcome.state, 'completed');
  assert.equal(seen.late, null, 'the late edit is refused, not accepted and then dropped by the recomposition');
  assert.deepEqual(seen.permission, { allowed: false, reason: 'layer-publishing' }, 'the gate names the publish');

  // The gate reopens, and the next draft holds only the next edit: the published one is not pending twice.
  const after = useViewerStore.getState();
  assert.equal(after.layerStack.length, 2, 'the published layer is composed over the base');
  assert.ok(dataMutationPermission(after, after.layerStackModelId!).allowed, 'edits are allowed again once the publish finished');
  getOrCreateMutationView(useViewerStore, after.layerStackModelId!);
  const next = after.setProperty(after.layerStackModelId!, after.layerStackPathToId!.get('wall-guid-1')!, 'Pset_FireSafety', 'FireRating', 'REI180');
  assert.ok(next);
  assert.deepEqual(pendingCompositionMutations().map((m) => m.id), [next.id], 'the next draft holds the next edit alone');
});

it('#12340 a session draft refuses an edit made while its recomposition runs', async (t: TestContext) => {
  const { modelId, wall } = await composeWall();
  session = await createCollabSession({ roomId: 'draft-room-late', user: { id: 'u1', name: 'alice' }, provider: 'memory' });
  createEntity(session.doc, 'wall-guid-1', { ifcClass: 'IfcWall' });
  const baseline = session.captureDocState();
  setAttribute(session.doc, 'wall-guid-1', LATE_FIRE, 'REI90');
  useViewerStore.setState({ collabSession: session, collabDraftBaseline: baseline, collabPeers: [], collabPeersSinceBaseline: false } as never);
  const seen = editAtPreflightRead(t, modelId, wall);

  const outcome = await act(async () => publishLocalLayerDraft('session', 'fire pass', 'alice', { addIfcxOverlays: hookApi!.addIfcxOverlays }));
  assert.equal(outcome.state, 'completed');
  assert.equal(seen.late, null, 'the late edit is refused, not accepted and then dropped');
  assert.deepEqual(seen.permission, { allowed: false, reason: 'layer-publishing' });
  const after = useViewerStore.getState();
  assert.ok(dataMutationPermission(after, after.layerStackModelId!).allowed, 'edits are allowed again once the publish finished');
  assert.equal([...after.undoStacks.values()].flat().length, 0, 'the published edits were cleared after the load');
});

it('#12340 a draft whose recomposition fails releases the edit gate and keeps its edits', async (t: TestContext) => {
  const { modelId } = await composeWall();
  useViewerStore.setState({ editEnabled: true });
  await act(async () => root!.render(<><Probe /><DenialProbe /></>));
  failPreflightRead(t);
  await act(async () => assert.rejects(publishLocalLayerDraft('viewer', 'fire pass', 'alice', { addIfcxOverlays: hookApi!.addIfcxOverlays }), /re-composition did not load it/));
  assert.ok(dataMutationPermission(useViewerStore.getState(), modelId).allowed, 'a failed publish does not leave edits locked');
  assert.notEqual(denial, 'layer-publishing', 'a mounted edit control is told the publish ended');
  assert.equal(useViewerStore.getState().undoStacks.get(modelId)?.length, 1, 'the pending edit survives');
});

// #13347: the displayed model still owns the selection during another load's admission.
it('guarded Apply and Undo cannot supersede a primary load during the layer read', async () => {
  await act(async () => hookApi!.loadFederatedIfcx([ifcxFile('base.ifcx')]));
  const owner = useViewerStore.getState().ifcDataStore;
  assert.ok(owner);
  for (const overlay of [true, false]) {
    const file = ifcxFile('edit.ifcx');
    const read = file.arrayBuffer.bind(file);
    file.arrayBuffer = async () => {
      const bytes = await read();
      useViewerStore.getState().setLoading(true);
      useViewerStore.getState().setLastLoadRetry(() => assert.fail('stale Retry'));
      return bytes;
    };
    const guard = () => assert.equal(useViewerStore.getState().ifcDataStore, owner);
    await act(async () => {
      try {
        await assert.rejects(overlay
          ? hookApi!.addIfcxOverlays([file], { beforePrimaryReset: guard, requireIdle: true, offerRetry: false })
          : hookApi!.loadFederatedIfcx([file], guard, undefined, false, { requireIdle: true }), /load in progress/);
        assert.equal(useViewerStore.getState().ifcDataStore, owner);
        assert.equal(useViewerStore.getState().loading, true);
        assert.equal(useViewerStore.getState().lastLoadRetry, null);
      } finally {
        useViewerStore.getState().setLoading(false);
      }
    });
  }
});

it('#13347 guarded coordination loads retain primary replacement unless they request idle admission', async () => {
  const file = ifcxFile('coordination.ifcx');
  const read = file.arrayBuffer.bind(file);
  file.arrayBuffer = async () => {
    const bytes = await read();
    useViewerStore.getState().setLoading(true);
    return bytes;
  };
  let guarded = false;
  const outcome = await act(async () => hookApi!.loadFederatedIfcx([file], () => { guarded = true; }));
  assert.equal(outcome, 'loaded');
  assert.ok(guarded);
});

// #13347 Retry must still wait for idle admission and report the actual reset.
for (const source of ['preflight', 'workflow', 'missing base']) for (const busy of [true, false]) {
  it(`#13347 ${source} Retry preserves replacement options when ${busy ? 'busy' : 'idle'}`, async (t) => {
    const file = ifcxFile('replacement.ifcx');
    let resets = 0;
    const replacement = { requireIdle: true, onPrimaryReset: () => { resets++; } };
    const load = () => hookApi!.loadFederatedIfcx([file], undefined, undefined, true, replacement);
    if (source === 'missing base') {
      assert.equal(await act(async () => hookApi!.addIfcxOverlays([file], replacement)), 'failed');
    } else {
      await composeWall(false);
      if (source === 'workflow') {
        const run = startWorkflowRun();
        try { await act(async () => assert.rejects(load(), /workflow is running/)); }
        finally { run.release(); }
      } else {
        failPreflightRead(t);
        assert.equal(await act(load), 'failed');
      }
    }
    assert.equal(resets, 0);
    const retry = useViewerStore.getState().lastLoadRetry;
    assert.ok(retry);
    if (source === 'missing base') await composeWall(false);
    const owner = useViewerStore.getState().ifcDataStore;
    assert.ok(owner);
    const read = file.arrayBuffer.bind(file);
    let retried = false;
    file.arrayBuffer = async () => {
      const bytes = await read();
      retried = true;
      if (busy) useViewerStore.getState().setLoading(true);
      return bytes;
    };
    try {
      // Loading a missing base retires its original card, so exercise the
      // captured operation there and the actual Retry button in both other cases.
      const action = source === 'missing base' ? retry : bindLoadRecovery().retry;
      await act(async () => { action(); });
      assert.ok(retried);
      assert.equal(useViewerStore.getState().ifcDataStore === owner, busy);
      assert.equal(resets, busy ? 0 : 1);
      if (busy) {
        assert.equal(useViewerStore.getState().lastLoadRetry, null);
        assert.equal(useViewerStore.getState().error, null);
      }
    } finally {
      useViewerStore.getState().setLoading(false);
    }
  });
}

it('#13347 an unexpected Retry read error still gets a card even with the same message', async (t) => {
  const file = ifcxFile('unreadable.ifcx');
  failPreflightRead(t);
  assert.equal(await act(async () => hookApi!.loadFederatedIfcx([file])), 'failed');
  const card = bindLoadRecovery();
  assert.equal(card.unavailable('retry'), null);
  file.arrayBuffer = async () => { throw new Error('Another load in progress'); };
  await act(async () => { card.retry(); });
  assert.equal(useViewerStore.getState().error, 'Another load in progress');
  assert.equal(bindLoadRecovery().unavailable('retry'), null);
});

it('#13347 workflow refusal respects offerRetry even without a guard', async () => {
  const run = startWorkflowRun();
  cleanups.push(() => run.release());
  for (const retry of [true, false]) {
    await act(async () => assert.rejects(
      hookApi!.loadFederatedIfcx([ifcxFile('valid.ifcx')], undefined, undefined, retry),
      /workflow is running/,
    ));
    assert.equal(Boolean(useViewerStore.getState().lastLoadRetry), retry);
  }
});

for (const revert of [false, true]) {
  for (const late of [false, true]) {
    it(`#13347 product ${revert ? 'Undo' : 'Apply'} preserves a native edit ${late ? 'during preflight' : 'before loading'}`, async (t) => {
      const { modelId, wall } = await composeWall(!late);
      const owner = useViewerStore.getState().ifcDataStore;
      const target = [await ifcxFile('replacement.ifcx').text()];
      const seen = late ? editAtPreflightRead(t, modelId, wall) : undefined;
      let entered = false;
      await act(async () => assert.rejects(
        installProductLayers(hookApi!, target, revert, () => { entered = true; }),
        /pending viewer edits/,
      ));
      if (late) assert.ok(seen?.late, 'a native property edit landed during the read');
      else assert.equal(entered, false, 'refused before starting the replacement');
      assert.equal(useViewerStore.getState().ifcDataStore, owner);
      assert.deepEqual(pendingCompositionMutations().map(m => m.newValue), [late ? 'REI120' : 'REI90']);
      assert.equal(useViewerStore.getState().lastLoadRetry, null);
    });
  }
}

for (const revert of [false, true]) {
  it(`#13347 ${revert ? 'Undo' : 'Apply'} refuses an unpublished collaboration-only edit`, async () => {
    await composeWall(false);
    const owner = useViewerStore.getState().ifcDataStore;
    session = await createCollabSession({ roomId: 'product-edit', user: { id: 'u1', name: 'alice' }, provider: 'memory' });
    createEntity(session.doc, 'wall-guid-1', { ifcClass: 'IfcWall' });
    const baseline = session.captureDocState();
    setAttribute(session.doc, 'wall-guid-1', LATE_FIRE, 'REI90');
    const edited = session.captureDocState();
    assert.notDeepEqual(edited, baseline);
    useViewerStore.setState({ collabSession: session, collabDraftBaseline: baseline });
    assert.deepEqual(pendingCompositionMutations(), []);
    const target = [await ifcxFile('replacement.ifcx').text()];
    await act(async () => assert.rejects(
      installProductLayers(hookApi!, target, revert, () => assert.fail('unpublished edit reached reset')),
      /collaboration/,
    ));
    assert.equal(useViewerStore.getState().ifcDataStore, owner);
    assert.deepEqual(session.captureDocState(), edited);
  });
}

it('#13347 Undo preflight does not claim a user close as its own reset', async () => {
  await composeWall(false);
  const target = [await ifcxFile('replacement.ifcx').text()];
  let reset = false;
  let checked = 0;
  await act(async () => assert.rejects(
    installProductLayers(hookApi!, target, true, () => {
      if (++checked === 1) {
        useViewerStore.setState({ models: new Map(), ifcDataStore: null, selectedEntityId: null });
        return;
      }
      throw new Error('Selection or model changed');
    }, () => { reset = true; }),
    /Selection or model changed/,
  ));
  assert.equal(checked, 2);
  assert.equal(reset, false);
  assert.equal(productRecovery(reset, false), 'retain');
});

it('#13347 product Apply and Undo can replace a clean composition', async () => {
  await composeWall(false);
  const target = [await ifcxFile('replacement.ifcx').text()];
  for (const revert of [false, true]) {
    const previous = useViewerStore.getState().ifcDataStore;
    let checked = false;
    let resets = 0;
    const outcome = await act(async () => installProductLayers(hookApi!, target, revert, () => { checked = true; }, () => {
      assert.equal(useViewerStore.getState().models.size, 0);
      resets++;
    }));
    assert.equal(resets, 1);
    assert.equal(outcome, 'loaded');
    assert.ok(checked);
    assert.notEqual(useViewerStore.getState().ifcDataStore, previous);
  }
});

it('#13347 rejects an over-limit Apply before replacing a readable model', async () => {
  await composeWall(false);
  const owner = useViewerStore.getState().ifcDataStore;
  const layer = await ifcxFile('delta.ifcx').text();
  const guard = () => assert.fail('over-limit replacement reached the loader');
  await act(async () => assert.rejects(
    installProductLayers(hookApi!, Array(33).fill(layer), false, guard), /stack full/,
  ));
  assert.equal(useViewerStore.getState().ifcDataStore, owner);
  assert.equal(await act(async () => installProductLayers(hookApi!, Array(32).fill(layer), false, () => {})), 'loaded');
});

it('#13347 interrupted Undo retains a snapshot while a competing load still exposes the old store', async () => {
  await composeWall(false);
  const owner = useViewerStore.getState().ifcDataStore;
  const unchanged = () => useViewerStore.getState().ifcDataStore === owner;
  assert.equal(productRecovery(true, unchanged()), 'none');
  await act(async () => {
    useViewerStore.getState().setLoading(true);
    try {
      assert.ok(unchanged());
      assert.equal(productRecovery(true, unchanged()), 'retain');
      assert.equal(productRecovery(false, unchanged()), 'retain');
    } finally {
      useViewerStore.getState().setLoading(false);
    }
  });
});

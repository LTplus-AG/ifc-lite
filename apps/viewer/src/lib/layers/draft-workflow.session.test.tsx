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
import { useIfcLoader } from '@/hooks/useIfcLoader';
import { publishLocalLayerDraft } from './draft-workflow.js';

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
  const realArrayBuffer = Blob.prototype.arrayBuffer;
  t.mock.method(Blob.prototype, 'arrayBuffer', async function (this: Blob) {
    if (!started && !(this instanceof File)) { started = true; const run = startWorkflowRun(); cleanups.push(() => run.release()); }
    return realArrayBuffer.call(this);
  });

  await act(async () => assert.rejects(publishLocalLayerDraft('session', 'fire pass', 'alice', { addIfcxOverlays: hookApi!.addIfcxOverlays }), /workflow is running/));
  assert.ok(started, 'the workflow started during the recomposition\'s preflight read');
  const after = useViewerStore.getState();
  assert.equal(after.undoStacks.get(modelId)?.length, 1, 'the pending edit survives the refusal');
  assert.ok(after.dirtyModels.has(modelId));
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

  // loadFile's preflight read (a Blob slice) of the recomposed base fails before the scene is replaced.
  const realArrayBuffer = Blob.prototype.arrayBuffer;
  t.mock.method(Blob.prototype, 'arrayBuffer', async function (this: Blob) {
    if (!(this instanceof File)) throw new DOMException('gone', 'NotReadableError');
    return realArrayBuffer.call(this);
  });
  await act(async () => assert.rejects(publishLocalLayerDraft('viewer', 'fire pass', 'alice', { addIfcxOverlays: hookApi!.addIfcxOverlays }), /re-composition did not load it/));
  assert.ok(useViewerStore.getState().error, 'the card says why');
  assert.equal(useViewerStore.getState().undoStacks.get(modelId)?.length, 1, 'the pending edit survives the failed recomposition');
});

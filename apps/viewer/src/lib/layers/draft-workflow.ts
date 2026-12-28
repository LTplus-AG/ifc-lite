/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { useViewerStore, type ViewerState } from '@/store';
import { stringifyIfcx } from '@ifc-lite/ifcx';
import type { Mutation } from '@ifc-lite/mutations';
import { getBrowserLayerStore, DEFAULT_LOCAL_REF, type BrowserLayerStore } from './browser-store';
import { publishCollabDraft, publishViewerDraft } from './publish';
import { compositionModelIds, pendingCompositionMutations } from './pending';
import type { NativeCompositionHost } from '@/services/coordination-loader';
import { assertWorkflowOwner } from '@/lib/flow/run-session';
import { whileLayerPublishes } from '@/lib/layers/publish-lock';
import { clearPublishedEdits, publishBlocker } from '@/lib/layers/publish-scope';
import { asLayerNotLoaded } from '@/lib/layers/layer-not-loaded';
type Host = Pick<NativeCompositionHost, 'addIfcxOverlays'>;
const BLOCKED = {
  'layersPanel.draft.otherModels': 'Publishing reloads the layer stack and would close the other open models. Export the changes to keep in them, then close them.',
  'layersPanel.draft.modelLoading': 'A model is still loading. Wait until it has loaded before you publish.',
};
const SHARES_OTHERS = 'This session shares other open models too, and a session layer would take their edits into the layer stack. Publish the pending edits of the layer stack as a draft instead.';
/** Publishing cannot start as the viewer is now, and no layer was written. */
export class PublishUnavailable extends Error {}
function refuseToStart(mode: 'viewer' | 'session') {
  const state = useViewerStore.getState(), blocker = publishBlocker(state);
  if (blocker) throw new PublishUnavailable(BLOCKED[blocker]);
  // The session is frozen whole, whichever of its models an edit belongs to.
  if (mode === 'session' && [...state.collabRoomModels.keys()].some((id) => id !== state.layerStackModelId && state.models.has(id))) throw new PublishUnavailable(SHARES_OTHERS);
}
// Other models stay open (#14633). `requireIdle` covers one whose load began meanwhile: it is not open yet.
const RECOMPOSE = { offerRetry: false, requireIdle: true, keepOtherModels: true };
/** Native local draft publication and re-composition, shared by the panel and operation. */
export async function publishLocalLayerDraft(mode: 'viewer' | 'session', intent: string, author: string, host: Host) {
  // The recomposition below refuses while a workflow runs (#12217); refuse before any edits are cleared.
  assertWorkflowOwner();
  const state = useViewerStore.getState(), trimmedIntent = intent.trim(), principal = author.trim() || 'viewer-user';
  if (!trimmedIntent || state.layerStack.length === 0) throw new Error('A loaded IFCX layer stack and nonempty intent are required.');
  refuseToStart(mode);
  const mutations = pendingCompositionMutations(), store = await getBrowserLayerStore();
  const live = useViewerStore.getState(); if (live.models !== state.models || live.layerStack !== state.layerStack || live.mutationVersion !== state.mutationVersion) throw new Error('Composition changed during native draft preparation.');
  assertWorkflowOwner(); // again before the layer is written: a workflow may have started during the await
  refuseToStart(mode); // and so may the load of another model
  window.localStorage.setItem('ifc-lite:layer-author', principal);
  // An edit made while the layer recomposes would be in no layer and lost with the scene reset, so edits wait (#12340).
  return whileLayerPublishes(useViewerStore, () => publishCaptured({ mode, host, state, mutations, store, trimmedIntent, principal }));
}

type Captured = { mode: 'viewer' | 'session'; host: Host; state: ViewerState; mutations: Mutation[]; store: BrowserLayerStore; trimmedIntent: string; principal: string };
async function publishCaptured({ mode, host, state, mutations, store, trimmedIntent, principal }: Captured) {
  if (mode === 'viewer') {
    const idToPath = new Map<number, string>(); for (const [path, id] of state.layerStackPathToId ?? []) idToPath.set(id, path);
    const result = publishViewerDraft({ store, stackFiles: state.layerStack.map(entry => entry.file), mutations, pathOf: id => idToPath.get(id), intent: trimmedIntent, authorPrincipal: principal, refName: DEFAULT_LOCAL_REF });
    if (result.unresolved.length || result.skippedCount) return { state: 'partial' as const, mode, result, durability: 'native-best-effort' as const };
    const name = `${trimmedIntent.slice(0, 40).replace(/[^\w-]+/g, '-') || 'layer'}.ifcx`;
    // Clear the pending edits only once the layer holding them is loaded, as FlowPublishButton does:
    // a recomposition refused before its scene reset (#12217) then leaves them in place.
    if (await host.addIfcxOverlays([new File([stringifyIfcx(result.file, false)], name, { type: 'application/json' })], RECOMPOSE).catch((refusal: unknown) => { throw asLayerNotLoaded(refusal); }) !== 'loaded') throw new Error('The layer is in the native local store, but re-composition did not load it. Undo in this session does not remove edits from the stored layer.');
    clearPublishedEdits(useViewerStore.getState());
    return { state: 'completed' as const, mode, result, durability: 'native-best-effort' as const };
  }
  if (!state.collabSession || !state.collabDraftBaseline) throw new Error('A live native collaboration baseline is required.');
  const result = await publishCollabDraft({ store, doc: state.collabSession.doc, baseline: state.collabDraftBaseline, stackFiles: state.layerStack.map(entry => entry.file), intent: trimmedIntent, authorPrincipal: principal, hybrid: state.collabPeers.length > 0 || state.collabPeersSinceBaseline, refName: DEFAULT_LOCAL_REF, modelIds: compositionModelIds(state) });
  // The layer holds the captured session's edits; a session swapped in during the await keeps its own baseline and edits.
  if (useViewerStore.getState().collabSession !== state.collabSession) throw new Error('The collaboration session changed during publication; the layer is in the native local store but was not loaded.');
  // The baseline moves before the load, as it always did: the layer on the local ref now holds these
  // CRDT edits, and a peer's edit during the load belongs to the next draft.
  useViewerStore.getState().resetCollabDraftBaseline();
  const name = `${trimmedIntent.slice(0, 40).replace(/[^\w-]+/g, '-') || 'session-layer'}.ifcx`;
  let sceneReplaced = false;
  // A reload refused or failed before it replaced the scene leaves it without the layer, so the edits stay part of the draft.
  const putDraftBack = () => {
    const now = useViewerStore.getState();
    if (!sceneReplaced && now.collabSession === state.collabSession) useViewerStore.setState({ collabDraftBaseline: state.collabDraftBaseline, collabPeersSinceBaseline: state.collabPeersSinceBaseline || now.collabPeersSinceBaseline });
  };
  const load = await host.addIfcxOverlays([new File([stringifyIfcx(result.file, false)], name, { type: 'application/json' })], { ...RECOMPOSE, onPrimaryReset: () => { sceneReplaced = true; } }).catch((refusal: unknown) => { putDraftBack(); throw asLayerNotLoaded(refusal); });
  if (load !== 'loaded') {
    putDraftBack();
    throw new Error('The layer is in the native local store, but re-composition did not load it. Undo in this session does not remove edits from the stored layer.');
  }
  // The pending edits clear only once the layer holding them loaded: a recomposition refused at
  // loadFile's commit (#12217) leaves them in place. A session swapped in keeps its own, as above.
  if (useViewerStore.getState().collabSession === state.collabSession) clearPublishedEdits(useViewerStore.getState());
  return { state: 'completed' as const, mode, result, durability: 'native-best-effort' as const };
}

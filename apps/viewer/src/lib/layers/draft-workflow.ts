/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { useViewerStore } from '@/store';
import { getBrowserLayerStore, DEFAULT_LOCAL_REF } from './browser-store';
import { publishCollabDraft, publishViewerDraft } from './publish';
import { pendingCompositionMutations } from './pending';
import type { NativeCompositionHost } from '@/services/coordination-loader';
import { assertWorkflowOwner } from '@/lib/flow/run-session';
/** Native local draft publication and re-composition, shared by the panel and operation. */
export async function publishLocalLayerDraft(mode: 'viewer' | 'session', intent: string, author: string, host: Pick<NativeCompositionHost, 'addIfcxOverlays'>) {
  // The recomposition below refuses while a workflow runs (#12217); refuse before any edits are cleared.
  assertWorkflowOwner();
  const state = useViewerStore.getState(), trimmedIntent = intent.trim(), principal = author.trim() || 'viewer-user';
  if (!trimmedIntent || state.layerStack.length === 0) throw new Error('A loaded IFCX layer stack and nonempty intent are required.');
  const mutations = pendingCompositionMutations(), store = await getBrowserLayerStore();
  const live = useViewerStore.getState(); if (live.models !== state.models || live.layerStack !== state.layerStack || live.mutationVersion !== state.mutationVersion) throw new Error('Composition changed during native draft preparation.');
  assertWorkflowOwner(); // again before the layer is written: a workflow may have started during the await
  window.localStorage.setItem('ifc-lite:layer-author', principal);
  if (mode === 'viewer') {
    const idToPath = new Map<number, string>(); for (const [path, id] of state.layerStackPathToId ?? []) idToPath.set(id, path);
    const result = publishViewerDraft({ store, stackFiles: state.layerStack.map(entry => entry.file), mutations, pathOf: id => idToPath.get(id), intent: trimmedIntent, authorPrincipal: principal, refName: DEFAULT_LOCAL_REF });
    if (result.unresolved.length || result.skippedCount) return { state: 'partial' as const, mode, result, durability: 'native-best-effort' as const };
    const name = `${trimmedIntent.slice(0, 40).replace(/[^\w-]+/g, '-') || 'layer'}.ifcx`;
    // Clear the pending edits only once the layer holding them is loaded, as FlowPublishButton does:
    // a recomposition refused before its scene reset (#12217) then leaves them in place.
    await host.addIfcxOverlays([new File([JSON.stringify(result.file)], name, { type: 'application/json' })]);
    if (!useViewerStore.getState().layerStack.some(entry => entry.file.header?.id === result.layerId)) throw new Error('The layer is in the native local store, but re-composition did not load it.');
    useViewerStore.getState().clearAllMutations();
    return { state: 'completed' as const, mode, result, durability: 'native-best-effort' as const };
  }
  if (!state.collabSession || !state.collabDraftBaseline) throw new Error('A live native collaboration baseline is required.');
  const result = await publishCollabDraft({ store, doc: state.collabSession.doc, baseline: state.collabDraftBaseline, stackFiles: state.layerStack.map(entry => entry.file), intent: trimmedIntent, authorPrincipal: principal, hybrid: state.collabPeers.length > 0 || state.collabPeersSinceBaseline, refName: DEFAULT_LOCAL_REF });
  // The layer holds the captured session's edits; a session swapped in during the await keeps its own baseline and edits.
  if (useViewerStore.getState().collabSession !== state.collabSession) throw new Error('The collaboration session changed during publication; the layer is in the native local store but was not loaded.');
  // Capture the new baseline before the load (a peer's edit during it belongs to the next draft), but
  // apply it and clear the edits only once the layer holding them loaded: a recomposition refused at
  // loadFile's commit (#12217) leaves both in place.
  const baseline = state.collabSession.captureDocState(), peersSinceBaseline = state.collabPeers.length > 0;
  const name = `${trimmedIntent.slice(0, 40).replace(/[^\w-]+/g, '-') || 'session-layer'}.ifcx`;
  await host.addIfcxOverlays([new File([JSON.stringify(result.file)], name, { type: 'application/json' })]);
  if (!useViewerStore.getState().layerStack.some(entry => entry.file.header?.id === result.layerId)) throw new Error('The layer is in the native local store, but re-composition did not load it.');
  // A session swapped in during the load keeps its own baseline and edits, as above.
  if (useViewerStore.getState().collabSession === state.collabSession) {
    useViewerStore.setState({ collabDraftBaseline: baseline, collabPeersSinceBaseline: peersSinceBaseline });
    useViewerStore.getState().clearAllMutations();
  }
  return { state: 'completed' as const, mode, result, durability: 'native-best-effort' as const };
}

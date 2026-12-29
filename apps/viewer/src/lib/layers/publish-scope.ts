/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Mutation } from '@ifc-lite/mutations';
import type { ViewerState } from '@/store';

/** Whether more than one model is open. */
export function otherModelsOpen(state: Pick<ViewerState, 'models'>): boolean {
  return state.models.size > 1;
}

/**
 * Why publishing has to wait, as the text that says so. A layer stack is loaded again in its place, beside the other
 * open models (#14633). An IFCX file opened without a stack has no such place: it is loaded again as the only model,
 * which would close the others and drop their pending edits (#14632). A model that is still loading is not in `models`
 * yet, and the reload would supersede its load without a word. Only for a check before publishing starts: once the
 * reload runs, `loading` is its own.
 */
export function publishBlocker(state: Pick<ViewerState, 'models' | 'loading' | 'layerStackModelId'>): 'layersPanel.draft.otherModels' | 'layersPanel.draft.modelLoading' | undefined {
  if (otherModelsOpen(state) && !state.models.has(state.layerStackModelId ?? '')) return 'layersPanel.draft.otherModels';
  return state.loading ? 'layersPanel.draft.modelLoading' : undefined;
}

/**
 * The pending edits a publish of the layer stack takes with it: its own, and those of no open model. Edits of the
 * other open models stay as they are, so they neither count nor block. Without a stack every edit counts.
 */
export function stackPendingEdits(state: Pick<ViewerState, 'models' | 'layerStackModelId' | 'undoStacks' | 'georefMutations'>): { mutations: Mutation[]; georef: number } {
  const own = (id: string) => state.layerStackModelId === null || id === state.layerStackModelId || !state.models.has(id);
  return {
    mutations: [...state.undoStacks].flatMap(([id, stack]) => (own(id) ? stack : [])),
    georef: [...state.georefMutations.keys()].filter(own).length,
  };
}

/** Clear the edits the published layer now holds, and none of another open model. */
export function clearPublishedEdits(state: Pick<ViewerState, 'models' | 'layerStackModelId' | 'clearMutations' | 'clearAllMutations'>): void {
  if (otherModelsOpen(state) && state.layerStackModelId !== null) state.clearMutations(state.layerStackModelId);
  else state.clearAllMutations();
}

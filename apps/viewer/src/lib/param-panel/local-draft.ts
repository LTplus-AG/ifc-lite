/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ParametricScene } from '@ifc-lite/ifcx';
import { useViewerStore } from '@/store';
import type { createViewerDraftActions } from '../param-draft/viewer.js';
import type { ParamDraft } from '../param-draft/state.js';
import type { Values } from './definition.js';
import { selectedParametricScene } from './selected-scene.js';

export interface PanelDraft {
  saved(): Values | undefined;
  canUndo(): boolean;
  apply(inputs: Values, own: Values, signal: AbortSignal, current: () => boolean): Promise<void>;
  undo(): Promise<void>;
}

type Applied = { path: string; own: Values; previous?: Applied };
const stale = () => new Error('The selection, model or draft changed. Reopen Parameters.');

// Undo reinstalls the earlier layer by identity. Its values can be collected
// with the layer when the model closes, even if the panel is already gone.
const history = new WeakMap<ParamDraft['layer'], Applied>();

export function openPanelDraft(
  actions: ReturnType<typeof createViewerDraftActions>, modelId: string, expressId: number, scene: ParametricScene,
): PanelDraft | undefined {
  const occurrence = scene.occurrence(expressId);
  const local = () => {
    const state = useViewerStore.getState();
    const selected = state.selectedEntity;
    return !state.collabSession && !state.collabRoomModels.has(modelId)
      && selected?.modelId === modelId && selected.expressId === expressId
      && selectedParametricScene(selected, state.models, undefined) === scene;
  };
  if (!occurrence || occurrence.fault || !local()) return undefined;
  const { path } = occurrence;
  // A foreign draft blocks writes in changeDraft, but closing its model must
  // not invalidate a preview made over this model's unchanged file.
  const ownDraft = () => {
    const { draft } = actions.getState();
    return draft?.modelId === modelId ? draft : null;
  };
  let baseline = ownDraft();
  const last = () => baseline ? history.get(baseline.layer) : undefined;
  const current = () => local() && ownDraft() === baseline;
  return {
    saved() {
      for (let edit = last(); edit; edit = edit.previous) if (edit.path === path) return edit.own;
      return undefined;
    },
    canUndo: () => last()?.path === path,
    async apply(inputs, own, signal, valid) {
      if (!current() || actions.getState().busy) throw stale();
      const previous = last();
      const values = Object.fromEntries(Object.entries(inputs).map(([id, value]) => [id, value ?? null]));
      const draft = await actions.changeDraft(modelId, [{ op: 'set_inputs', path, inputs: values }], {
        signal, current: () => current() && valid(),
      });
      if (!draft) throw stale();
      history.set(draft.layer, { path, own, previous });
      baseline = draft;
    },
    async undo() {
      if (!current() || !this.canUndo()) throw stale();
      baseline = await actions.undoDraftChange();
    },
  };
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcxNode, IfcxSchema, ParamDraftView } from '@ifc-lite/ifcx';
import type { LayerStackEntry } from '@/store/slices/layerStackSlice';

export interface DraftContent {
  layer: readonly IfcxNode[];
  schemas: Readonly<Record<string, IfcxSchema>>;
  paths: readonly string[];
}

export interface ParamDraft extends DraftContent {
  modelId: string;
  stack: readonly LayerStackEntry[];
  /** Objects stay path-keyed until a viewport assigns display ids. */
  view: ParamDraftView;
  past: readonly DraftContent[];
}

export interface DraftState {
  draft: ParamDraft | null;
  busy: boolean;
}

/** Only retain the data needed to undo a change, never previous previews or history chains. */
export function contentOf(draft: ParamDraft | null): DraftContent {
  if (!draft) return { layer: [], schemas: {}, paths: [] };
  const { layer, paths, schemas } = draft;
  return { layer, paths, schemas };
}

type Store = { schemaVersion: string };

export interface DraftSource {
  getState(): {
    models: ReadonlyMap<string, { ifcDataStore?: Store | null }>;
    layerStack: readonly LayerStackEntry[];
    layerStackModelId: string | null;
    loading: boolean;
    undoStacks: ReadonlyMap<string, readonly unknown[]>;
    mutationViews: ReadonlyMap<string, { getMutationRevision(): number }>;
    georefMutations: ReadonlyMap<string, unknown>;
  };
  subscribe(listener: () => void): () => void;
  denied(modelId: string): string | undefined;
}

/** Only the canonical loader owns the stack. Never synthesize one from another model's source bytes. */
export function ownerOf(source: DraftSource, modelId: string) {
  const state = source.getState();
  const store = state.models.get(modelId)?.ifcDataStore;
  if (store?.schemaVersion !== 'IFC5' || state.layerStackModelId !== modelId || !state.layerStack.length) {
    throw new Error('The model has no loaded IFCX layer stack');
  }
  return { modelId, store, stack: state.layerStack };
}

export type Owner = ReturnType<typeof ownerOf>;

export function currentOwner(source: DraftSource, owner: Owner): boolean {
  const state = source.getState();
  return owner.store.schemaVersion === 'IFC5' && state.layerStack === owner.stack && state.layerStackModelId === owner.modelId
    && state.models.get(owner.modelId)?.ifcDataStore === owner.store;
}

/** Other open models may be edited independently. Include aliases of the composition's store. */
export function pendingRevision(source: DraftSource, owner: Owner): () => boolean {
  const start = source.getState();
  const pending = new Map([...start.models].filter(([, model]) => model.ifcDataStore === owner.store)
    .map(([id]) => {
      const view = start.mutationViews.get(id);
      const edits = start.undoStacks.get(id);
      return [id, { edits, count: edits?.length, geo: start.georefMutations.get(id), view, revision: view?.getMutationRevision() }] as const;
    }));
  return () => {
    const state = source.getState();
    let count = 0;
    for (const [id, model] of state.models) {
      if (model.ifcDataStore !== owner.store) continue;
      count++;
      const prior = pending.get(id);
      const edits = state.undoStacks.get(id);
      const view = state.mutationViews.get(id);
      if (!prior || prior.geo !== state.georefMutations.get(id) || prior.edits !== edits || prior.count !== edits?.length
        || prior.view !== view || prior.revision !== view?.getMutationRevision()) return false;
    }
    return count === pending.size;
  };
}

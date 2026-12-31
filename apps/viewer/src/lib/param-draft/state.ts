/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcxFile, IfcxNode, IfcxSchema, ParamDraftView } from '@ifc-lite/ifcx';
import type { LayerStackEntry } from '@/store/slices/layerStackSlice';
import type { LoadedSource, Store } from './loaded-source.js';

export interface DraftContent {
  layer: readonly IfcxNode[];
  schemas: Readonly<Record<string, IfcxSchema>>;
  paths: readonly string[];
}

export interface ParamDraft extends DraftContent {
  modelId: string;
  /** Single files have no viewer layer stack. */
  stack: readonly LayerStackEntry[] | null;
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
  loadedSource(store: Store): LoadedSource | undefined;
  subscribe(listener: () => void): () => void;
  denied(modelId: string): string | undefined;
}

export interface Owner {
  modelId: string;
  store: Store;
  stack: ParamDraft['stack'];
  files: readonly IfcxFile[];
}

/** Only a stack's own model can draft over it. An ordinary file remains separate
 * even while another model owns the Layers panel. */
export function ownerOf(source: DraftSource, modelId: string): Owner {
  const state = source.getState();
  const store = state.models.get(modelId)?.ifcDataStore;
  if (store?.schemaVersion === 'IFC5') {
    const loaded = source.loadedSource(store);
    if (loaded?.kind === 'single') return { modelId, store, stack: null, files: loaded.files };
    // Publication copies the array, keeping its entries. Until the new stack is
    // published the panel can still name this id with the previous store's layers.
    const stack = state.layerStack;
    if (loaded && state.layerStackModelId === modelId && stack.length && stack.length === loaded.files.length
      && stack.every((entry, i) => entry.file === loaded.files[i])) {
      return { modelId, store, stack, files: loaded.files };
    }
  }
  throw new Error('The model has no loaded IFCX layer stack or parametric source');
}

export function currentOwner(source: DraftSource, owner: Owner): boolean {
  const state = source.getState();
  if (owner.store.schemaVersion !== 'IFC5' || state.models.get(owner.modelId)?.ifcDataStore !== owner.store) return false;
  // Check the registered source as well as the panel's publication identity.
  return source.loadedSource(owner.store)?.files === owner.files
    && (!owner.stack || (state.layerStack === owner.stack && state.layerStackModelId === owner.modelId));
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

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { registerModelWithRetainedEdits } from '@/utils/mutation-view-bookkeeping';
import { refreshModelOverlayCapacity } from '../overlay-capacity.js';

/**
 * Model state slice: FederationRegistry offsets keep model global IDs unique.
 */

import type { StateCreator } from 'zustand';
import type { FederatedModel } from '../types.js';
import { federationRegistry, type GlobalIdLookup } from '@ifc-lite/renderer/core';
import type { ViewerState } from '../index.js';
import { localIdInParseRange, localIdInOverlay } from '../globalId.js';
import { scheduleAfterRegistering } from './schedule-owner.js';
import { markupTransitionPatch } from './drawing2DSlice.markupTransition.js';
import { clearAllModelsFromState, removeModelFromState } from './modelSlice.lifecycle.js';
import { isolateModelsPatch, modelFieldPatch, modelsVisibilityPatch } from './modelSlice.visibility.js';
import { upsertModelPatch } from './modelSlice.upsert.js';
import { toPublishedGlobalIdFromState } from '../federation-overlay-publication.js';

export interface ModelSlice {
  // State
  /** Map of all loaded models by ID */
  models: Map<string, FederatedModel>;
  /** ID of the currently active model (for property panel focus) */
  activeModelId: string | null;
  /** Bumped by every teardown that ends the model session an analysis run read
   *  (`modelSlice.teardown.ts`); runs end themselves on it (`hooks/analysisRunGuard.ts`). */
  analysisRunGeneration: number;

  // Actions
  /** Add a new model to the federation */
  addModel: (model: FederatedModel) => void;
  /** Add or merge a model in place */
  upsertModel: (model: FederatedModel) => void;
  /** Update an existing model with partial fields */
  updateModel: (modelId: string, patch: Partial<FederatedModel>) => void;
  /** Remove a model from the federation */
  removeModel: (modelId: string) => void;
  /** Clear all models */
  clearAllModels: () => void;
  /** Set the active model for property panel focus */
  setActiveModel: (modelId: string | null) => void;
  /** Toggle model visibility */
  setModelVisibility: (modelId: string, visible: boolean) => void;
  /** Set visibility on many models in ONE write (`modelSlice.visibility.ts`, #4215). */
  setModelsVisibility: (modelIds: Iterable<string>, visible: boolean) => void;
  /** Show exactly `modelIds`, hide every other loaded model, in one write (#4215). */
  isolateModels: (modelIds: Iterable<string>) => void;
  /** Toggle model collapsed state in hierarchy */
  setModelCollapsed: (modelId: string, collapsed: boolean) => void;
  /** Rename a model */
  setModelName: (modelId: string, name: string) => void;
  /** Get a model by ID */
  getModel: (modelId: string) => FederatedModel | undefined;
  /** Get the currently active model */
  getActiveModel: () => FederatedModel | undefined;
  /** Get all visible models */
  getAllVisibleModels: () => FederatedModel[];
  /** Check if any models are loaded */
  hasModels: () => boolean;

  // Federation Registry helpers (wraps the singleton for convenience)
  /**
   * Register a model with the federation registry and get its offset
   * Call this BEFORE adding meshes, passing the max expressId in the model
   */
  registerModelOffset: (modelId: string, maxExpressId: number) => number;
  /** Convert local expressId to globalId */
  toGlobalId: (modelId: string, expressId: number) => number;
  /** Convert globalId back to (modelId, expressId) */
  fromGlobalId: (globalId: number) => GlobalIdLookup | null;
  /** Find which model contains a globalId */
  findModelForGlobalId: (globalId: number) => string | null;
  /** Get the offset for a model */
  getModelOffset: (modelId: string) => number | null;

  /**
   * BULLETPROOF: Resolve globalId using model store data instead of singleton registry
   * This is more reliable because it uses Zustand state which is always in sync with React
   */
  resolveGlobalIdFromModels: (globalId: number) => GlobalIdLookup | null;

  /**
   * The same resolution as {@link resolveGlobalIdFromModels}, SCOPED to one
   * named model: "does this model own this global id, and as which local
   * express id?".
   *
   * For a caller that already knows the owner — a clash ref carries the model
   * it was gathered from — searching every model is not just wasted work, it is
   * wrong: two models' ranges can overlap (a collab room model and a normally
   * loaded one both sit at offset 0), and the search answers with whichever it
   * reaches first. Scoping removes that ambiguity.
   *
   * It shares the range and overlay predicates with the unscoped resolver
   * above, so the two cannot drift — a private range check in a caller is how
   * this codebase produced two resolvers that disagreed about the same id space
   * (#2697). Those predicates (`localIdInParseRange` / `localIdInOverlay`) live
   * in `store/globalId.ts`, the same functions `teardown-scope.ts`'s
   * `modelRemovedScope` calls for its survivor check (#3343).
   *
   * Not the only spelling in the repo, and this doc must not claim otherwise:
   * `store/globalId.ts` `fromGlobalIdFromModels` holds an independent copy that
   * deliberately differs — it does not sort by `idOffset`, and it has a
   * single-model fallback that answers any id above the model's parse range
   * (where overlay allocations land) when the range check misses, for legacy
   * single-store behaviour; an id below the model's offset gets no answer
   * (#11527). Unifying them is a separate change with its own risk; what
   * this pair guarantees is that the SCOPED and UNSCOPED resolvers on this
   * slice always agree.
   */
  resolveGlobalIdInModel: (modelId: string, globalId: number) => GlobalIdLookup | null;
}

/**
 * `localIdInParseRange` / `localIdInOverlay` live in `store/globalId.ts` now
 * (#3343) — that is the cycle-free home for the "does a surviving model own
 * this global id" rule shared with `teardown-scope.ts`'s `modelRemovedScope`.
 * They used to be defined here; keep this pointer so a reader who remembers
 * that lands in the right file.
 */

/** The mutation views registered on the store, if the owning slice is present. */
function mutationViewsOf(
  state: unknown,
): Map<string, { getNewEntity: (id: number) => unknown }> | undefined {
  return (state as { mutationViews?: Map<string, { getNewEntity: (id: number) => unknown }> }).mutationViews;
}

/**
 * The model slice, typed over the WHOLE store.
 *
 * There used to be a `ModelCrossSliceState` here: sixteen fields owned by
 * `dataSlice`, `selectionSlice`, `visibilitySlice` and `pinboardSlice`,
 * declared on this slice purely so `removeModel` and `clearAllModels` could
 * type-check their reach into all of them. Teardown no longer reaches: it returns a patch composed by the owning slices
 * (`store/teardown-registry.ts`), so the interface is gone.
 *
 * What is left is real and is not teardown: `addModel`, `upsertModel`,
 * `updateModel` and `setActiveModel` keep `dataSlice`'s `ifcDataStore` /
 * `geometryResult` pointed at the ACTIVE model, in the same `set` that moves
 * the model map. `ViewerState` — the same generic `collabSlice` uses — is how
 * that is declared now: the store's own type, not a hand-listed shadow of five
 * other slices that could silently drift from them.
 */
export const createModelSlice: StateCreator<ViewerState, [], [], ModelSlice> = (set, get) => ({
  // Initial state
  models: new Map(),
  activeModelId: null,
  analysisRunGeneration: 0,

  // Actions
  addModel: (model) => set((state) => {
    const newModels = new Map(state.models);
    newModels.set(model.id, model);

    // If first model, make it active
    // If adding more models, collapse all existing by default
    if (state.models.size === 0) {
      // #4159 bug 3: this branch also moves `activeModelId` (null -> model.id)
      // and goes through the same choke point `setActiveModel` uses — see
      // `drawing2DSlice.markupTransition.ts`'s doc. Fresh session ->
      // `defaultMarkupPatch()`, restating the fields' own defaults: no-op.
      const markupPatch = { ...markupTransitionPatch(state, model.id), ...scheduleAfterRegistering(state, model) };
      return {
        models: newModels,
        activeModelId: model.id,
        ifcDataStore: model.ifcDataStore ?? null,
        geometryResult: model.geometryResult ?? null,
        ...markupPatch,
      };
    } else {
      // Collapse existing models when adding new ones
      for (const [id, m] of newModels) {
        if (id !== model.id) {
          newModels.set(id, { ...m, collapsed: true });
        }
      }
      // A failed federation slot can be the active model when its Retry adds it again.
      return model.id === state.activeModelId
        ? { models: newModels, ifcDataStore: model.ifcDataStore ?? null, geometryResult: model.geometryResult ?? null }
        : { models: newModels };
    }
  }),

  // #4159 bug 6: routed through `markupTransitionPatch` — see
  // `modelSlice.upsert.ts`'s doc for why this is a sibling module rather
  // than inline (this slice is at its module-size budget) and for the
  // shape of the bug this closes.
  upsertModel: (model) => set((state) => upsertModelPatch(state, model)),

  updateModel: (modelId, patch) => set((state) => {
    const model = state.models.get(modelId);
    if (!model) return {};

    const merged = { ...model, ...patch };
    const updatedModel = patch.ifcDataStore !== undefined || patch.maxExpressId !== undefined
      ? refreshModelOverlayCapacity(merged, state.mutationViews.get(modelId)) : merged;
    const newModels = new Map(state.models);
    newModels.set(modelId, updatedModel);

    return {
      models: newModels,
      ifcDataStore: state.activeModelId === modelId ? updatedModel.ifcDataStore : state.ifcDataStore,
      geometryResult: state.activeModelId === modelId ? updatedModel.geometryResult : state.geometryResult,
    };
  }),

  removeModel: (modelId) => removeModelFromState(get, set, modelId),

  clearAllModels: () => clearAllModelsFromState(get, set),

  setActiveModel: (modelId) => set((state) => {
    const activeModel = modelId ? state.models.get(modelId) : null;
    // 2D drawing markup (#4159): `measure2DResults` and friends are flat,
    // federation-wide fields — not scoped per model — so an `activeModelId`
    // swap must carry them along in this SAME atomic patch. Delegated to
    // `markupTransitionPatch` (drawing2DSlice.markupTransition.ts), the one
    // function `drawing2DSlice.teardown.ts`'s `'model-removed'` arm ALSO
    // calls (that arm fires when `removeModel` moves `activeModelId` via
    // `modelSlice.teardown.ts`'s own contribution) — see that module's doc
    // for why a second, independent implementation here is exactly what kept
    // re-breaking this. A no-op (`{}`) when the id is not actually changing,
    // so re-selecting the already-active model touches nothing.
    const markupPatch = markupTransitionPatch(state, modelId);
    return {
      activeModelId: modelId,
      ifcDataStore: activeModel?.ifcDataStore ?? null,
      geometryResult: activeModel?.geometryResult ?? null,
      ...markupPatch,
    };
  }),

  setModelVisibility: (modelId, visible) => set((state) => modelFieldPatch(state, modelId, { visible })),
  setModelsVisibility: (modelIds, visible) => set((state) => modelsVisibilityPatch(state, modelIds, visible)),
  isolateModels: (modelIds) => set((state) => isolateModelsPatch(state, modelIds)),
  setModelCollapsed: (modelId, collapsed) => set((state) => modelFieldPatch(state, modelId, { collapsed })),
  setModelName: (modelId, name) => set((state) => modelFieldPatch(state, modelId, { name })),

  // Getters (synchronous access via get())
  getModel: (modelId) => get().models.get(modelId),

  getActiveModel: () => {
    const state = get();
    return state.activeModelId ? state.models.get(state.activeModelId) : undefined;
  },

  getAllVisibleModels: () => {
    return Array.from(get().models.values()).filter(m => m.visible);
  },

  hasModels: () => get().models.size > 0,

  // Federation Registry helpers
  registerModelOffset: (modelId, maxExpressId) => registerModelWithRetainedEdits(get, modelId, maxExpressId),

  toGlobalId: (modelId: string, expressId: number) => toPublishedGlobalIdFromState(federationRegistry, get(), modelId, expressId),

  fromGlobalId: (globalId: number) => {
    return federationRegistry.fromGlobalId(globalId);
  },

  findModelForGlobalId: (globalId: number) => {
    return federationRegistry.getModelForGlobalId(globalId);
  },

  getModelOffset: (modelId: string) => {
    return federationRegistry.getOffset(modelId);
  },

  /**
   * BULLETPROOF: Resolve globalId using model store data instead of singleton registry
   * This iterates through all models and checks if the globalId falls within their range.
   * More reliable than the singleton because it uses Zustand state which is always in sync.
   */
  resolveGlobalIdFromModels: (globalId: number) => {
    const models = get().models;
    const mutationViews = mutationViewsOf(get());

    // Sort models by offset for correct range checking
    const sortedModels = Array.from(models.values()).sort((a, b) => a.idOffset - b.idOffset);

    // Find the model that contains this globalId.
    //
    // First pass — parse-time range (`localIdInParseRange`). The fast path
    // covering 99% of selections.
    //
    // Second pass — overlay-allocated ids (`localIdInOverlay`). Kept a
    // SEPARATE pass, not folded into a per-model "parse-range or overlay"
    // test: every model's parse range must be tried before any model's
    // overlay, or an overlay id of the first model could shadow a plain
    // parse-time id of the second.
    for (const model of sortedModels) {
      const localId = localIdInParseRange(model, globalId);
      if (localId !== null) return { modelId: model.id, expressId: localId };
    }

    for (const model of sortedModels) {
      const localId = localIdInOverlay(model, globalId, mutationViews?.get(model.id));
      if (localId !== null) return { modelId: model.id, expressId: localId };
    }

    return null;
  },

  resolveGlobalIdInModel: (modelId: string, globalId: number) => {
    const model = get().models.get(modelId);
    if (!model) return null;
    // Same two rules as the unscoped resolver, in the same order — there is
    // only one model to try, so the two passes collapse into two calls.
    const parsed = localIdInParseRange(model, globalId);
    if (parsed !== null) return { modelId, expressId: parsed };
    const overlay = localIdInOverlay(model, globalId, mutationViewsOf(get())?.get(modelId));
    if (overlay !== null) return { modelId, expressId: overlay };
    return null;
  },
});

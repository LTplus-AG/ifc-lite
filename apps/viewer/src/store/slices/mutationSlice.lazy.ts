/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cold-boot shell for `MutationSlice`.
 *
 * Holds the complete initial state and every read-only / lifecycle / reset
 * method with zero static imports of `@ifc-lite/create`, `@ifc-lite/sdk`,
 * `@ifc-lite/mutations`, `@ifc-lite/parser`, or `@ifc-lite/export`. When the
 * user loads a model, enters the Model workspace, opens an editing/collab/SDK
 * surface, or calls `ensureMutationAuthoringRuntime()`, the full
 * `mutationSlice.ts` authoring implementation is dynamically imported and
 * hydrated onto the live store in place, preserving all existing state.
 */

import type { StateCreator, StoreApi } from 'zustand';
import type { ViewerState } from '../index.js';
import type { MutationSlice } from './mutationSlice.js';
import type { TranslationKey } from '@/i18n';
import { getLegacySourceMutationView, isLegacySourceRef, LEGACY_MUTATION_MODEL_IDS } from '@/sdk/adapters/model-compat';
import { hasPendingScheduleEdits } from './pending-outside-view.js';
import { isGeorefMutation, pruneMutationHistory } from './mutation-history-prune.js';

type MutationModule = typeof import('./mutationSlice.js');
type StoreBinding = {
  set: Parameters<StateCreator<ViewerState, [], [], MutationSlice>>[0];
  get: Parameters<StateCreator<ViewerState, [], [], MutationSlice>>[1];
  api: StoreApi<ViewerState>;
};

let loadedModule: MutationModule | null = null;
let loadingPromise: Promise<void> | null = null;
const activeBindings = new Set<StoreBinding>();

function notLoaded(action: string): never {
  throw new Error(
    `Mutation authoring runtime is not loaded yet (${action}). Call ensureMutationAuthoringRuntime() before editing.`,
  );
}

function hydrateBinding(mod: MutationModule, binding: StoreBinding): void {
  const full = mod.createMutationSlice(binding.set, binding.get, binding.api);
  // Preserve every live state field while swapping in the full authoring actions.
  const {
    mutationViews: _mutationViews,
    storeEditors: _storeEditors,
    removedNewEntities: _removedNewEntities,
    removedMeshes: _removedMeshes,
    changeSets: _changeSets,
    activeChangeSetId: _activeChangeSetId,
    undoStacks: _undoStacks,
    redoStacks: _redoStacks,
    mutationBatchTags: _mutationBatchTags,
    mutationMeshTranslations: _mutationMeshTranslations,
    dirtyModels: _dirtyModels,
    mutationVersion: _mutationVersion,
    georefMutations: _georefMutations,
    ...actions
  } = full;
  binding.set(actions);
}

export function isMutationAuthoringRuntimeLoaded(): boolean {
  return loadedModule !== null;
}

export function ensureMutationAuthoringRuntime(): Promise<void> {
  if (loadedModule) {
    for (const binding of activeBindings) hydrateBinding(loadedModule, binding);
    return Promise.resolve();
  }
  if (!loadingPromise) {
    loadingPromise = import('./mutationSlice.js').then(
      (mod) => {
        loadedModule = mod;
        for (const binding of activeBindings) hydrateBinding(mod, binding);
      },
      (error: unknown) => {
        loadingPromise = null;
        throw error;
      },
    );
  }
  return loadingPromise;
}

export const createMutationSlice: StateCreator<
  ViewerState,
  [],
  [],
  MutationSlice
> = (set, get, api) => {
  if (loadedModule) {
    return loadedModule.createMutationSlice(set, get, api);
  }

  const binding: StoreBinding = { set, get, api };
  activeBindings.add(binding);

  return {
    // Initial state — identical to mutationSlice.ts
    mutationViews: new Map(),
    storeEditors: new Map(),
    removedNewEntities: new Map(),
    removedMeshes: new Map(),
    changeSets: new Map(),
    activeChangeSetId: null,
    undoStacks: new Map(),
    redoStacks: new Map(),
    mutationBatchTags: new Map(),
    mutationMeshTranslations: new Map(),
    dirtyModels: new Set(),
    mutationVersion: 0,
    georefMutations: new Map(),

    // Read-only & lifecycle methods available on cold boot
    getGeorefMutations: (modelId) => get().georefMutations.get(modelId),

    getMutationView: (modelId) => {
      const state = get();
      const view = isLegacySourceRef(state, modelId)
        ? getLegacySourceMutationView(state)
        : state.mutationViews.get(modelId);
      return view ?? null;
    },

    registerMutationView: (modelId, view) => {
      set((state) => {
        const next = new Map(state.mutationViews);
        next.set(modelId, view);
        return { mutationViews: next, mutationVersion: state.mutationVersion + 1 };
      });
      void ensureMutationAuthoringRuntime().catch((error: unknown) => {
        console.warn('[mutationSlice] Failed to load authoring runtime on view registration:', error);
      });
    },

    clearMutationView: (modelIds, options) => {
      set((initial) => {
        const mutationViews = new Map(initial.mutationViews);
        const storeEditors = new Map(initial.storeEditors);
        const dirtyModels = new Set(initial.dirtyModels);
        let history = {
          undoStacks: initial.undoStacks,
          redoStacks: initial.redoStacks,
          mutationBatchTags: initial.mutationBatchTags,
          mutationMeshTranslations: initial.mutationMeshTranslations,
        };
        const requestedIds = typeof modelIds === 'string' ? [modelIds] : modelIds;
        const clearedIds = new Set(requestedIds.flatMap((modelId) =>
          isLegacySourceRef(initial, modelId)
            ? LEGACY_MUTATION_MODEL_IDS.filter((id) => isLegacySourceRef(initial, id))
            : [modelId]));
        for (const modelId of clearedIds) {
          const stillUnsaved = hasPendingScheduleEdits(initial, modelId)
            || (options?.keepGeoref === true && initial.georefMutations.has(modelId));
          mutationViews.delete(modelId);
          storeEditors.delete(modelId);
          if (!stillUnsaved) dirtyModels.delete(modelId);
          const undo = history.undoStacks.get(modelId) ?? [];
          const redo = history.redoStacks.get(modelId) ?? [];
          const keepGeoref = options?.keepGeoref === true && [...undo, ...redo].some(isGeorefMutation);
          if (!keepGeoref) {
            history = pruneMutationHistory(
              modelId,
              history.undoStacks,
              history.redoStacks,
              history.mutationBatchTags,
              history.mutationMeshTranslations,
            );
          }
        }
        return { mutationViews, storeEditors, dirtyModels, ...history };
      });
    },

    canUndo: (modelId) => (get().undoStacks.get(modelId)?.length ?? 0) > 0,
    canRedo: (modelId) => (get().redoStacks.get(modelId)?.length ?? 0) > 0,

    getActiveChangeSet: () => {
      const state = get();
      if (!state.activeChangeSetId) return null;
      return state.changeSets.get(state.activeChangeSetId) ?? null;
    },

    setActiveChangeSet: (id) => {
      if (id !== null && !get().changeSets.has(id)) return;
      set({ activeChangeSetId: id });
    },

    renameChangeSet: (id, name) => set((state) => {
      const changeSet = state.changeSets.get(id);
      return changeSet ? { changeSets: new Map(state.changeSets).set(id, { ...changeSet, name }) } : {};
    }),

    deleteChangeSet: (id) => set((state) => {
      if (!state.changeSets.has(id)) return {};
      const changeSets = new Map(state.changeSets);
      changeSets.delete(id);
      return { changeSets, activeChangeSetId: state.activeChangeSetId === id ? null : state.activeChangeSetId };
    }),

    exportChangeSet: (id) => {
      const changeSet = get().changeSets.get(id);
      if (!changeSet) return null;
      return JSON.stringify({ version: 1, changeSet, exportedAt: Date.now() }, null, 2);
    },

    hasChanges: (modelId) => {
      const state = get();
      if (state.dirtyModels.has(modelId)) return true;
      return hasPendingScheduleEdits(state, modelId);
    },

    getMutationsForModel: (modelId) => {
      const view = get().getMutationView(modelId);
      return view ? view.getMutations() : [];
    },

    getModifiedEntityCount: () => {
      const state = get();
      let count = 0;
      for (const view of state.mutationViews.values()) {
        count += view.getModifiedEntityCount();
      }
      for (const [modelId, gm] of state.georefMutations) {
        const hasGeoref = (gm.projectedCRS && Object.keys(gm.projectedCRS).length > 0)
          || (gm.mapConversion && Object.keys(gm.mapConversion).length > 0);
        if (hasGeoref && !state.mutationViews.has(modelId)) count += 1;
      }
      const tasks = state.scheduleData?.tasks;
      let hasGenerated = false;
      if (tasks) {
        for (const t of tasks) {
          if (!t.expressId || t.expressId <= 0) {
            count++;
            hasGenerated = true;
          }
        }
      }
      if (state.scheduleIsEdited && !hasGenerated) count++;
      return count;
    },

    clearMutations: (modelId) => {
      const state = get();
      if (state.scheduleSourceModelId === modelId) {
        state.clearGeneratedSchedule();
      }
      set((s) => {
        const nextUndo = new Map(s.undoStacks);
        nextUndo.delete(modelId);
        const nextRedo = new Map(s.redoStacks);
        nextRedo.delete(modelId);
        const nextDirty = new Set(s.dirtyModels);
        nextDirty.delete(modelId);
        const nextGeoref = new Map(s.georefMutations);
        nextGeoref.delete(modelId);
        const nextEditors = new Map(s.storeEditors);
        nextEditors.delete(modelId);
        return {
          undoStacks: nextUndo,
          redoStacks: nextRedo,
          dirtyModels: nextDirty,
          georefMutations: nextGeoref,
          storeEditors: nextEditors,
          mutationVersion: s.mutationVersion + 1,
        };
      });
    },

    clearAllMutations: () => {
      get().clearGeneratedSchedule();
      set((s) => ({
        undoStacks: new Map(),
        redoStacks: new Map(),
        dirtyModels: new Set(),
        georefMutations: new Map(),
        removedNewEntities: new Map(),
        removedMeshes: new Map(),
        storeEditors: new Map(),
        mutationVersion: s.mutationVersion + 1,
      }));
    },

    bumpMutationVersion: () => set((s) => ({ mutationVersion: s.mutationVersion + 1 })),

    markModelsDirty: (modelIds) => {
      if (modelIds.length === 0) return;
      set((s) => {
        const nextDirty = new Set(s.dirtyModels);
        const nextRedo = new Map(s.redoStacks);
        for (const id of modelIds) {
          nextDirty.add(id);
          nextRedo.set(id, []);
        }
        return { dirtyModels: nextDirty, redoStacks: nextRedo, mutationVersion: s.mutationVersion + 1 };
      });
    },

    // Cold read-only edit queries before a model / authoring runtime is loaded
    readEntityRotation: () => null,
    readEntityPosition: () => null,
    readSplitTarget: () => ({ ok: false as const, reasonKey: 'split.unsupported' as TranslationKey }),
    readWallEndpoints: () => null,
    readWallSplitProjection: () => null,
    readLinearElementSplitProjection: () => null,
    readSlabFootprint: () => null,

    // Write / authoring actions — hydrated before any model finishes loading or editor opens
    pushCreateEntityUndo: () => notLoaded('pushCreateEntityUndo'),
    markCostRelationshipMutation: () => notLoaded('markCostRelationshipMutation'),
    setGeorefField: () => notLoaded('setGeorefField'),
    setGeorefFields: () => notLoaded('setGeorefFields'),
    setProperty: () => notLoaded('setProperty'),
    deleteProperty: () => notLoaded('deleteProperty'),
    createPropertySet: () => notLoaded('createPropertySet'),
    deletePropertySet: () => notLoaded('deletePropertySet'),
    setQuantity: () => notLoaded('setQuantity'),
    createQuantitySet: () => notLoaded('createQuantitySet'),
    setAttribute: () => notLoaded('setAttribute'),
    setEntityType: () => notLoaded('setEntityType'),
    setPositionalAttribute: () => notLoaded('setPositionalAttribute'),
    setPositionalAttributesBatch: () => notLoaded('setPositionalAttributesBatch'),
    tagMutationBatch: () => notLoaded('tagMutationBatch'),
    recordMutationBatch: () => notLoaded('recordMutationBatch'),
    removeEntity: () => notLoaded('removeEntity'),
    recordAuthoredElement: () => notLoaded('recordAuthoredElement'),
    recordEntityRemoval: () => notLoaded('recordEntityRemoval'),
    translateEntity: () => notLoaded('translateEntity'),
    setEntityPosition: () => notLoaded('setEntityPosition'),
    rotateEntity: () => notLoaded('rotateEntity'),
    resizeWall: () => notLoaded('resizeWall'),
    refreshWallMesh: () => notLoaded('refreshWallMesh'),
    splitWallAtDistance: () => notLoaded('splitWallAtDistance'),
    splitLinearElementAtDistance: () => notLoaded('splitLinearElementAtDistance'),
    splitSlabByLine: () => notLoaded('splitSlabByLine'),
    addColumn: () => notLoaded('addColumn'),
    addWall: () => notLoaded('addWall'),
    addSlab: () => notLoaded('addSlab'),
    addBeam: () => notLoaded('addBeam'),
    addDoor: () => notLoaded('addDoor'),
    addWindow: () => notLoaded('addWindow'),
    addHostedFill: () => notLoaded('addHostedFill'),
    addSpace: () => notLoaded('addSpace'),
    addRoof: () => notLoaded('addRoof'),
    addPlate: () => notLoaded('addPlate'),
    addMember: () => notLoaded('addMember'),
    generateSpacesFromWalls: () => notLoaded('generateSpacesFromWalls'),
    duplicateEntity: () => notLoaded('duplicateEntity'),
    undo: () => notLoaded('undo'),
    redo: () => notLoaded('redo'),
    invalidateHistoryForEntity: () => notLoaded('invalidateHistoryForEntity'),
    createChangeSet: () => notLoaded('createChangeSet'),
    importChangeSet: () => notLoaded('importChangeSet'),
  };
};

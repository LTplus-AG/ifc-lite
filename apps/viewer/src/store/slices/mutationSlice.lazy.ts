/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cold-boot shell for `MutationSlice`: holds initial state and read/lifecycle
 * methods with zero static imports of `@ifc-lite/create`, `@ifc-lite/sdk`,
 * `@ifc-lite/mutations`, `@ifc-lite/parser`, or `@ifc-lite/export`. Hydrates
 * the full `mutationSlice.ts` in place via `ensureMutationAuthoringRuntime()`.
 */

import type { StateCreator, StoreApi } from 'zustand';
import type { ChangeSet, Mutation } from '@ifc-lite/mutations';
import type { ViewerState } from '../index.js';
import type { MutationSlice } from './mutationSlice.js';
import type { StoreApi as AdapterStoreApi } from '@/sdk/adapters/types';
import { getLegacySourceMutationView, isLegacySourceRef, LEGACY_MUTATION_MODEL_IDS } from '@/sdk/adapters/model-compat';
import { hasPendingScheduleEdits } from './pending-outside-view.js';
import { isGeorefMutation, pruneMutationHistory } from './mutation-history-prune.js';
import { invalidateHistoryPatch } from './mutation-redo-remote-guard.js';
import { hydrateMutationRuntimeBridge, isMutationRuntimeBridgeLoaded, onMutationRuntimeBridgeHydrated } from '@/store/slices/mutationRuntimeBridge.entry';
import { hydrateSnapSolve } from '@/lib/commands/modeling/snap-solve.entry';
import { forgetGoneElements } from './mutation-room-gone.js';

type MutationModule = typeof import('./mutationSlice.js');
type MutationViewModule = typeof import('@/sdk/adapters/mutation-view');
type StoreBinding = {
  set: Parameters<StateCreator<ViewerState, [], [], MutationSlice>>[0];
  get: Parameters<StateCreator<ViewerState, [], [], MutationSlice>>[1];
  api: StoreApi<ViewerState>;
  bridgeVersionBumped: boolean;
};

let loadedModule: MutationModule | null = null;
let loadedViewModule: MutationViewModule | null = null;
let loadingPromise: Promise<void> | null = null;
const activeBindings = new Set<StoreBinding>();

function notLoaded(action: string): never {
  throw new Error(`Mutation authoring runtime is not loaded yet (${action}). Call ensureMutationAuthoringRuntime() before reading or editing.`);
}

function pruneModelKeys<T>(map: Map<string, T>, modelId: string): Map<string, T> {
  const next = new Map(map);
  const prefix = `${modelId}:`;
  for (const key of next.keys()) if (key.startsWith(prefix)) next.delete(key);
  return next;
}

function dropChangeSetIds(
  changeSets: Map<string, ChangeSet>,
  discarded: ReadonlySet<string>,
): { changeSets?: Map<string, ChangeSet> } {
  if (discarded.size === 0) return {};
  let next: Map<string, ChangeSet> | null = null;
  for (const entry of changeSets.values()) {
    if (!entry.mutations.some((mutation) => discarded.has(mutation.id))) continue;
    next ??= new Map(changeSets);
    next.set(entry.id, { ...entry, mutations: entry.mutations.filter((mutation) => !discarded.has(mutation.id)) });
  }
  return next ? { changeSets: next } : {};
}

function hasPendingOverlayState(current: ViewerState): boolean {
  // Never key off `mutationVersion > 0`: lifecycle clears (`clearMutations` /
  // `clearAllMutations` during demo/model replacement) advance `mutationVersion`
  // with zero pending edits, and a second bump on lazy hydration would falsely
  // stale an in-flight/just-finished Compare or Clash analysis (#15338).
  if (current.georefMutations.size > 0 || current.dirtyModels.size > 0 || current.storeEditors.size > 0) return true;
  for (const view of current.mutationViews.values()) {
    if (view.hasPendingChanges()) return true;
  }
  return false;
}

function hydrateBinding(mod: MutationModule, binding: StoreBinding): void {
  const {
    mutationViews: _mv, storeEditors: _se, removedNewEntities: _rne, removedMeshes: _rm,
    changeSets: _cs, activeChangeSetId: _acs, undoStacks: _us, redoStacks: _rs,
    mutationBatchTags: _mbt, mutationMeshTranslations: _mmt, dirtyModels: _dm,
    mutationVersion: _ver, georefMutations: _gm, ...actions
  } = mod.createMutationSlice(binding.set, binding.get, binding.api);
  const current = binding.get();
  // Only bump mutationVersion when pending overlay state exists; bumping on an
  // unedited model corrupts mutationRevision (0 -> 1) and falsely marks saved
  // clash reports / comparisons as unverified (#15338).
  binding.set(hasPendingOverlayState(current) && !binding.bridgeVersionBumped
    ? { ...actions, mutationVersion: current.mutationVersion + 1 }
    : actions);
}

function hydratePendingBindings(mod: MutationModule): void {
  for (const binding of activeBindings) hydrateBinding(mod, binding);
  activeBindings.clear();
}

export function isMutationAuthoringRuntimeLoaded(): boolean { return loadedModule !== null; }

export function ensureMutationAuthoringRuntime(): Promise<void> {
  if (loadedModule) {
    hydratePendingBindings(loadedModule);
    return Promise.resolve();
  }
  loadingPromise ??= Promise.all([
    import('./mutationSlice.js'),
    import('@/sdk/adapters/mutation-view'),
    import('@/lib/commands/modeling/transaction'),
    hydrateMutationRuntimeBridge(),
    hydrateSnapSolve(),
  ]).then(
    ([mod, viewMod]) => { loadedModule = mod; loadedViewModule = viewMod; hydratePendingBindings(mod); },
    (error: unknown) => { loadingPromise = null; throw error; },
  );
  return loadingPromise;
}

export function ensureModelMutationView(store: AdapterStoreApi, modelId: string): void {
  loadedViewModule?.getOrCreateMutationView(store, modelId);
}

type MutationActionKey = {
  [K in keyof MutationSlice]: MutationSlice[K] extends (...args: never[]) => unknown ? K : never;
}[keyof MutationSlice];

const coldWrite = <K extends MutationActionKey>(name: K): MutationSlice[K] =>
  ((() => notLoaded(String(name))) as MutationSlice[K]);

export const createMutationSlice: StateCreator<ViewerState, [], [], MutationSlice> = (set, get, api) => {
  if (loadedModule) return loadedModule.createMutationSlice(set, get, api);
  const binding: StoreBinding = { set, get, api, bridgeVersionBumped: false };
  activeBindings.add(binding);
  if (!isMutationRuntimeBridgeLoaded()) {
    onMutationRuntimeBridgeHydrated(() => {
      const current = get();
      if (hasPendingOverlayState(current)) {
        binding.bridgeVersionBumped = true;
        set((s) => ({ mutationVersion: s.mutationVersion + 1 }));
      }
    });
  }

  return {
    mutationViews: new Map(), storeEditors: new Map(), removedNewEntities: new Map(),
    removedMeshes: new Map(), changeSets: new Map(), activeChangeSetId: null,
    undoStacks: new Map(), redoStacks: new Map(), mutationBatchTags: new Map(),
    mutationMeshTranslations: new Map(), dirtyModels: new Set(), mutationVersion: 0,
    georefMutations: new Map(),

    getGeorefMutations: (modelId) => get().georefMutations.get(modelId),

    getMutationView: (modelId) => {
      const state = get();
      return (isLegacySourceRef(state, modelId) ? getLegacySourceMutationView(state) : state.mutationViews.get(modelId)) ?? null;
    },

    registerMutationView: (modelId, view) => {
      set((state) => ({ mutationViews: new Map(state.mutationViews).set(modelId, view) }));
      void ensureMutationAuthoringRuntime().catch((error: unknown) => {
        console.warn('[mutationSlice] Failed to load authoring runtime on view registration:', error);
      });
    },

    // Without the authoring runtime nothing can have been edited.
    rebuildRoomModel: (modelId, install) => {
      get().clearMutationView(modelId, { keepGeoref: true });
      install();
      forgetGoneElements(api, modelId);
      return [];
    },

    clearMutationView: (modelIds, options) => {
      set((initial) => {
        const mutationViews = new Map(initial.mutationViews);
        const storeEditors = new Map(initial.storeEditors);
        const dirtyModels = new Set(initial.dirtyModels);
        const retainGeoref = options?.keepGeoref === true;
        const georefMutations = retainGeoref ? initial.georefMutations : new Map(initial.georefMutations);
        let removedNewEntities = initial.removedNewEntities;
        let removedMeshes = initial.removedMeshes;
        let history = {
          undoStacks: initial.undoStacks, redoStacks: initial.redoStacks,
          mutationBatchTags: initial.mutationBatchTags, mutationMeshTranslations: initial.mutationMeshTranslations,
        };
        const discarded = new Set<string>();
        const requestedIds = typeof modelIds === 'string' ? [modelIds] : modelIds;
        const clearedIds = new Set(requestedIds.flatMap((modelId) =>
          isLegacySourceRef(initial, modelId)
            ? LEGACY_MUTATION_MODEL_IDS.filter((id) => isLegacySourceRef(initial, id))
            : [modelId]));
        for (const modelId of clearedIds) {
          const undo = history.undoStacks.get(modelId) ?? [];
          const redo = history.redoStacks.get(modelId) ?? [];
          const keepGeoref = retainGeoref && [...undo, ...redo].some(isGeorefMutation);
          const stillUnsaved = hasPendingScheduleEdits(initial, modelId)
            || (retainGeoref && initial.georefMutations.has(modelId));
          mutationViews.delete(modelId);
          if (!retainGeoref) georefMutations.delete(modelId);
          storeEditors.delete(modelId);
          if (!stillUnsaved) dirtyModels.delete(modelId);
          removedNewEntities = pruneModelKeys(removedNewEntities, modelId);
          removedMeshes = pruneModelKeys(removedMeshes, modelId);
          for (const mutation of undo) if (!(keepGeoref && isGeorefMutation(mutation))) discarded.add(mutation.id);
          if (keepGeoref) {
            const { collabGeometryNotice: _notice, ...kept } = invalidateHistoryPatch(
              history.undoStacks, history.redoStacks, history.mutationBatchTags, history.mutationMeshTranslations,
              modelId, (mutation: Mutation) => !isGeorefMutation(mutation),
            );
            history = { ...history, ...kept };
          } else {
            history = pruneMutationHistory(modelId, history.undoStacks, history.redoStacks, history.mutationBatchTags, history.mutationMeshTranslations);
          }
        }
        return {
          mutationViews, storeEditors, dirtyModels, georefMutations, removedNewEntities, removedMeshes, ...history,
          ...dropChangeSetIds(initial.changeSets, discarded),
        };
      });
    },

    canUndo: (modelId) => (get().undoStacks.get(modelId)?.length ?? 0) > 0,
    canRedo: (modelId) => (get().redoStacks.get(modelId)?.length ?? 0) > 0,
    getActiveChangeSet: () => { const s = get(); return s.activeChangeSetId ? (s.changeSets.get(s.activeChangeSetId) ?? null) : null; },
    setActiveChangeSet: (id) => { if (id === null || get().changeSets.has(id)) set({ activeChangeSetId: id }); },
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
      return changeSet ? JSON.stringify({ version: 1, changeSet, exportedAt: Date.now() }, null, 2) : null;
    },
    hasChanges: (modelId) => get().dirtyModels.has(modelId) || hasPendingScheduleEdits(get(), modelId),
    getMutationsForModel: (modelId) => get().getMutationView(modelId)?.getMutations() ?? [],

    getModifiedEntityCount: () => {
      const state = get();
      let count = 0;
      for (const view of state.mutationViews.values()) count += view.getModifiedEntityCount();
      for (const [modelId, gm] of state.georefMutations) {
        const hasGeoref = (gm.projectedCRS && Object.keys(gm.projectedCRS).length > 0)
          || (gm.mapConversion && Object.keys(gm.mapConversion).length > 0);
        if (hasGeoref && !state.mutationViews.has(modelId)) count += 1;
      }
      let hasGenerated = false;
      for (const t of state.scheduleData?.tasks ?? []) {
        if (!t.expressId || t.expressId <= 0) { count++; hasGenerated = true; }
      }
      if (state.scheduleIsEdited && !hasGenerated) count++;
      return count;
    },

    clearMutations: (modelId) => {
      const state = get();
      state.mutationViews.get(modelId)?.clear();
      if (state.scheduleSourceModelId === modelId) state.clearGeneratedSchedule();
      set((s) => {
        const dirtyModels = new Set(s.dirtyModels); dirtyModels.delete(modelId);
        const georefMutations = new Map(s.georefMutations); georefMutations.delete(modelId);
        const storeEditors = new Map(s.storeEditors); storeEditors.delete(modelId);
        const removedNewEntities = pruneModelKeys(s.removedNewEntities, modelId);
        const removedMeshes = pruneModelKeys(s.removedMeshes, modelId);
        const discarded = new Set((s.undoStacks.get(modelId) ?? []).map((mutation) => mutation.id));
        const history = pruneMutationHistory(modelId, s.undoStacks, s.redoStacks, s.mutationBatchTags, s.mutationMeshTranslations);
        return {
          dirtyModels, georefMutations, storeEditors, removedNewEntities, removedMeshes,
          ...history, ...dropChangeSetIds(s.changeSets, discarded), mutationVersion: s.mutationVersion + 1,
        };
      });
    },

    clearAllMutations: () => {
      for (const view of get().mutationViews.values()) view.clear();
      get().clearGeneratedSchedule();
      set((s) => {
        const discarded = new Set([...s.undoStacks.values()].flat().map((mutation) => mutation.id));
        return {
          undoStacks: new Map(), redoStacks: new Map(), dirtyModels: new Set(), georefMutations: new Map(),
          mutationBatchTags: new Map(), mutationMeshTranslations: new Map(),
          removedNewEntities: new Map(), removedMeshes: new Map(), storeEditors: new Map(),
          ...dropChangeSetIds(s.changeSets, discarded), mutationVersion: s.mutationVersion + 1,
        };
      });
    },

    bumpMutationVersion: () => set((s) => ({ mutationVersion: s.mutationVersion + 1 })),

    markModelsDirty: (modelIds) => {
      if (modelIds.length === 0) return;
      set((s) => {
        const dirtyModels = new Set(s.dirtyModels);
        const redoStacks = new Map(s.redoStacks);
        for (const id of modelIds) { dirtyModels.add(id); redoStacks.set(id, []); }
        return { dirtyModels, redoStacks, mutationVersion: s.mutationVersion + 1 };
      });
    },

    readEntityRotation: coldWrite('readEntityRotation'),
    readEntityPosition: coldWrite('readEntityPosition'),
    readSplitTarget: coldWrite('readSplitTarget'),
    readWallEndpoints: coldWrite('readWallEndpoints'),
    readWallSplitProjection: coldWrite('readWallSplitProjection'),
    readLinearElementSplitProjection: coldWrite('readLinearElementSplitProjection'),
    readSlabFootprint: coldWrite('readSlabFootprint'),

    pushCreateEntityUndo: coldWrite('pushCreateEntityUndo'),
    markCostRelationshipMutation: coldWrite('markCostRelationshipMutation'),
    editTogether: (action) => action(),
    setGeorefField: coldWrite('setGeorefField'),
    setGeorefFields: coldWrite('setGeorefFields'),
    setProperty: coldWrite('setProperty'),
    deleteProperty: coldWrite('deleteProperty'),
    createPropertySet: coldWrite('createPropertySet'),
    deletePropertySet: coldWrite('deletePropertySet'),
    setQuantity: coldWrite('setQuantity'),
    createQuantitySet: coldWrite('createQuantitySet'),
    setAttribute: coldWrite('setAttribute'),
    setEntityType: coldWrite('setEntityType'),
    setPositionalAttribute: coldWrite('setPositionalAttribute'),
    setPositionalAttributesBatch: coldWrite('setPositionalAttributesBatch'),
    tagMutationBatch: coldWrite('tagMutationBatch'),
    recordMutationBatch: coldWrite('recordMutationBatch'),
    removeEntity: coldWrite('removeEntity'),
    recordAuthoredElement: coldWrite('recordAuthoredElement'),
    recordEntityRemoval: coldWrite('recordEntityRemoval'),
    translateEntity: coldWrite('translateEntity'),
    setEntityPosition: coldWrite('setEntityPosition'),
    rotateEntity: coldWrite('rotateEntity'),
    resizeWall: coldWrite('resizeWall'),
    refreshWallMesh: coldWrite('refreshWallMesh'),
    splitWallAtDistance: coldWrite('splitWallAtDistance'),
    splitLinearElementAtDistance: coldWrite('splitLinearElementAtDistance'),
    splitSlabByLine: coldWrite('splitSlabByLine'),
    addColumn: coldWrite('addColumn'),
    addWall: coldWrite('addWall'),
    addSlab: coldWrite('addSlab'),
    addBeam: coldWrite('addBeam'),
    addDoor: coldWrite('addDoor'),
    addWindow: coldWrite('addWindow'),
    addHostedFill: coldWrite('addHostedFill'),
    addSpace: coldWrite('addSpace'),
    addRoof: coldWrite('addRoof'),
    addPlate: coldWrite('addPlate'),
    addMember: coldWrite('addMember'),
    generateSpacesFromWalls: coldWrite('generateSpacesFromWalls'),
    duplicateEntity: coldWrite('duplicateEntity'),
    undo: coldWrite('undo'),
    redo: coldWrite('redo'),
    invalidateHistoryForEntity: coldWrite('invalidateHistoryForEntity'),
    createChangeSet: coldWrite('createChangeSet'),
    importChangeSet: coldWrite('importChangeSet'),
  };
};

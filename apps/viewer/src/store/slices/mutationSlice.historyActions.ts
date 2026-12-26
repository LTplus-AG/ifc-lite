/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The history and bookkeeping actions of `mutationSlice`: undo / redo,
 * peer-edit invalidation, change sets, the pending-changes queries the
 * export badge reads, and the reset actions.
 */

import type { Mutation } from '@ifc-lite/mutations';
import { pruneStashByModel } from './mutation-mesh-stash.js';
import { movedEntityOf } from './mutation-room-history.js';
import { invalidateHistoryPatch } from './mutation-redo-remote-guard.js';
import { collabNotice } from '@/lib/collab/collab-notices';
import { noteHistoryInvalidatedForStore } from '@/lib/collab/owner-local-edits';
import { clearViewAndTypeOverrides } from './mutation-history-apply.js';
import { replayHistory } from './mutation-history-replay.js';
import { dropFromChangeSets, newChangeSet, parseChangeSetFile } from './mutation-history-record.js';
import type { MutationSlice } from './mutationSlice.types.js';
import type { MutationApi, MutationGet, MutationSet } from './mutationSlice.editor.js';
import type { ViewerState } from '../index.js';

type HistoryActions = Pick<MutationSlice,
  | 'undo' | 'redo' | 'canUndo' | 'canRedo' | 'invalidateHistoryForEntity' | 'createChangeSet'
  | 'getActiveChangeSet' | 'setActiveChangeSet' | 'renameChangeSet' | 'deleteChangeSet' | 'exportChangeSet'
  | 'importChangeSet' | 'hasChanges' | 'getMutationsForModel' | 'getModifiedEntityCount' | 'clearMutations'
  | 'clearAllMutations' | 'bumpMutationVersion' | 'markModelsDirty'>;

export const createHistoryActions = (set: MutationSet, get: MutationGet, api: MutationApi): HistoryActions => ({
  // Undo/Redo
  undo: (modelId) => replayHistory(get, set, api, modelId, 'undo'),

  redo: (modelId) => replayHistory(get, set, api, modelId, 'redo'),

  canUndo: (modelId) => {
    const stack = get().undoStacks.get(modelId);
    return stack ? stack.length > 0 : false;
  },

  canRedo: (modelId) => {
    const stack = get().redoStacks.get(modelId);
    return stack ? stack.length > 0 : false;
  },

  invalidateHistoryForEntity: (modelId, entityId) => set((s) => {
    // A move's mutation is its placement point's, so a recorded move of this entity goes too, with the rest of its
    // batch: an undo of half a move would revert its regenerated rooms or refits and leave the element moved (#10810).
    // So does a batch that adds or deletes records: undoing what is left of an add would take the placement and shape
    // out from under the element the peer changed (#14700). Any other batch keeps the members the peer did not touch.
    const hit = (m: Mutation) => m.entityId === entityId || movedEntityOf(m) === entityId;
    const stacks = [...(s.undoStacks.get(modelId) ?? []), ...(s.redoStacks.get(modelId) ?? [])];
    const isWhole = (m: Mutation) => movedEntityOf(m) !== undefined || m.type === 'CREATE_ENTITY' || m.type === 'DELETE_ENTITY';
    const whole = new Set(stacks.filter(isWhole).map((m) => s.mutationBatchTags.get(m.id)));
    const batches = new Set(stacks.filter(hit).map((m) => s.mutationBatchTags.get(m.id)).filter((tag) => tag !== undefined && whole.has(tag)));
    const matches = (m: Mutation) => hit(m) || batches.has(s.mutationBatchTags.get(m.id) ?? '');
    const dropsLinkedOthers = stacks.some((m) => !hit(m) && matches(m));
    const notice = dropsLinkedOthers ? collabNotice.elementBatchHistoryCleared() : collabNotice.elementHistoryCleared();
    const patch = invalidateHistoryPatch(s.undoStacks, s.redoStacks, s.mutationBatchTags, s.mutationMeshTranslations, modelId, matches, notice);
    // Whatever the patch removed from this model's undo stack also leaves its change sets.
    if (!patch.undoStacks) return patch;
    const kept = new Set((patch.undoStacks.get(modelId) ?? []).map((m) => m.id));
    const dropped = (s.undoStacks.get(modelId) ?? []).filter((m) => !kept.has(m.id));
    const store = s.models.get(modelId)?.ifcDataStore;
    if (store && dropped.length > 0) noteHistoryInvalidatedForStore(store, dropped.map((m) => m.id));
    return { ...patch, ...dropFromChangeSets(s, dropped) };
  }),
  // Change Sets (#6232 D4). Edits are filed by `recordHistory`.
  createChangeSet: (name) => {
    const changeSet = newChangeSet(name);
    set((state) => ({ changeSets: new Map(state.changeSets).set(changeSet.id, changeSet), activeChangeSetId: changeSet.id }));
    return changeSet.id;
  },

  getActiveChangeSet: () => {
    const state = get();
    if (!state.activeChangeSetId) return null;
    return state.changeSets.get(state.activeChangeSetId) || null;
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

    return JSON.stringify({
      version: 1,
      changeSet,
      exportedAt: Date.now(),
    }, null, 2);
  },

  importChangeSet: (json) => {
    const changeSet = parseChangeSetFile(json);
    if (!changeSet) return null;
    set((state) => ({ changeSets: new Map(state.changeSets).set(changeSet.id, changeSet) }));
    return changeSet.id;
  },

  // Query
  hasChanges: (modelId) => {
    if (get().dirtyModels.has(modelId)) return true;
    // Schedule-only case: a generated schedule OR an edited parsed
    // schedule counts as a pending edit even if the user hasn't touched
    // any properties.
    const { scheduleSourceModelId, scheduleIsEdited, scheduleData } = get();
    if (scheduleSourceModelId !== modelId) return false;
    if (scheduleIsEdited) return true;
    const tasks = scheduleData?.tasks;
    if (!tasks) return false;
    for (const t of tasks) if (!t.expressId || t.expressId <= 0) return true;
    return false;
  },

  getMutationsForModel: (modelId) => {
    const view = get().getMutationView(modelId);
    return view ? view.getMutations() : [];
  },

  getModifiedEntityCount: () => {
    let count = 0;
    for (const view of get().mutationViews.values()) {
      count += view.getModifiedEntityCount();
    }
    // Include models with georef-only edits
    for (const [modelId, gm] of get().georefMutations) {
      const hasGeoref = (gm.projectedCRS && Object.keys(gm.projectedCRS).length > 0)
        || (gm.mapConversion && Object.keys(gm.mapConversion).length > 0);
      if (hasGeoref && !get().mutationViews.has(modelId)) {
        count += 1; // count the model as having modifications
      }
    }
    // Include generated schedule tasks — these are spliced into the STEP
    // export just like property mutations are, so they belong in the same
    // "pending changes" count the export badge reads.
    //
    // Edited parsed schedules: if the schedule has been edited (any task
    // renamed / rescheduled / deleted / etc.) count +1 to surface the
    // badge, even when no generated tasks exist. Users need some signal
    // that "edits are pending export"; a single +1 keeps the count
    // honest without inflating for every individual field change.
    const { scheduleData, scheduleIsEdited } = get();
    const tasks = scheduleData?.tasks;
    let hasGenerated = false;
    if (tasks) {
      for (const t of tasks) {
        if (!t.expressId || t.expressId <= 0) {
          count++;
          hasGenerated = true;
        }
      }
    }
    if (scheduleIsEdited && !hasGenerated) count++;
    return count;
  },

  // Reset
  clearMutations: (modelId) => {
    clearViewAndTypeOverrides(get, modelId);

    // Also discard pending schedule edits owned by this model. Done via
    // the schedule slice's own action so its invariants (range, playback,
    // expanded rows) stay consistent.
    const cross: Partial<ViewerState> = get(); // a store of this slice alone has no schedule
    if (cross.scheduleSourceModelId === modelId) cross.clearGeneratedSchedule?.();

    set((state) => {
      const newUndoStacks = new Map(state.undoStacks);
      newUndoStacks.delete(modelId);

      const newRedoStacks = new Map(state.redoStacks);
      newRedoStacks.delete(modelId);

      const newDirty = new Set(state.dirtyModels);
      newDirty.delete(modelId);

      const newGeorefMuts = new Map(state.georefMutations);
      newGeorefMuts.delete(modelId);

      const newRemoved = pruneStashByModel(state.removedNewEntities, modelId);
      const newRemovedMeshes = pruneStashByModel(state.removedMeshes, modelId);

      const newEditors = new Map(state.storeEditors);
      newEditors.delete(modelId);

      return {
        undoStacks: newUndoStacks,
        redoStacks: newRedoStacks,
        dirtyModels: newDirty,
        georefMutations: newGeorefMuts,
        removedNewEntities: newRemoved,
        removedMeshes: newRemovedMeshes,
        storeEditors: newEditors,
        mutationVersion: state.mutationVersion + 1,
        ...dropFromChangeSets(state, state.undoStacks.get(modelId) ?? []),
      };
    });
  },

  clearAllMutations: () => {
    for (const modelId of get().mutationViews.keys()) clearViewAndTypeOverrides(get, modelId);

    // Schedule slice handles its own state transitions.
    const cross: Partial<ViewerState> = get(); // a store of this slice alone has no schedule
    cross.clearGeneratedSchedule?.();

    set((state) => ({
      ...dropFromChangeSets(state, [...state.undoStacks.values()].flat()),
      undoStacks: new Map(),
      redoStacks: new Map(),
      dirtyModels: new Set(),
      georefMutations: new Map(),
      removedNewEntities: new Map(),
      removedMeshes: new Map(),
      storeEditors: new Map(),
      mutationVersion: state.mutationVersion + 1,
    }));
  },

  bumpMutationVersion: () => {
    set((state) => ({
      mutationVersion: state.mutationVersion + 1,
    }));
  },

  markModelsDirty: (modelIds) => {
    if (modelIds.length === 0) return;
    set((state) => {
      const newDirty = new Set(state.dirtyModels);
      // A bulk edit invalidates the redo branch just like a single edit.
      const newRedo = new Map(state.redoStacks);
      for (const id of modelIds) {
        newDirty.add(id);
        newRedo.set(id, []);
      }
      return {
        dirtyModels: newDirty,
        redoStacks: newRedo,
        mutationVersion: state.mutationVersion + 1,
      };
    });
  },
});

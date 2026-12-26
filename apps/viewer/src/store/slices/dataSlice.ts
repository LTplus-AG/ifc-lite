/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { StateCreator } from 'zustand';
import { releaseCpuMeshBuffers } from '@/lib/geometry-cpu-release';
import { recordMeshMoveEdit, recordMeshReplaceEdit, recordMeshTurnEdit, type MeshEditSource } from '@/lib/collab/owner-local-edits.js';
import { noteEditWhileLoading } from '@/lib/remesh/edited-while-loading';
import { pruneMeshesFromGeometry } from './data-mesh-prune.js';
import { replaceEntityMeshesPatch, type PendingMeshEdits } from './data-mesh-replace.js';
import { dropElementMovesPatch, dropTurnsPatch, queueTranslationsPatch, type ElementEdit } from './data-pending-translations.js';
import type { PreAlignmentMeshBaseline } from './data-mesh-prealign.js';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { GeometryResult, CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import type { FederatedModel } from '../types.js';
import type { AppliedEntityLevelOffsets } from './levelDisplaySlice.js';
import { appendGeometryBatchPatch } from './dataSlice.appendGeometryBatch.js';
import { scheduleAfterFileChange } from './schedule-owner.js';
import { backupWithout, modelDataPatch, modelGeometry, recolouredGeometry, recolouredModelsPatch } from './dataSlice.modelWrites.js';

/**
 * Cross-slice state that dataSlice reads/writes via the combined store.
 *
 * Data updaters sync `ifcDataStore` / `geometryResult` into the per-model
 * entry inside the ModelSlice `models` map so that federation stays
 * consistent.  The types below describe the minimal ModelSlice surface
 * that dataSlice accesses through the merged Zustand state.
 */
export interface DataCrossSliceState {
  activeModelId: string | null;
  models: Map<string, FederatedModel>;
}

export interface DataSlice {
  // State
  ifcDataStore: IfcDataStore | null;
  geometryResult: GeometryResult | null;
  geometryUpdateTick: number;
  /**
   * Monotonic counter bumped whenever existing mesh vertex/normal data has
   * been mutated in-place (e.g. by `realignFederation`). Length/visibility
   * triggers don't catch in-place mutation, so this is a separate signal that
   * the merged-geometry cache and the renderer's GPU buffers both subscribe
   * to in order to force a re-process.
   */
  geometryContentVersion: number;
  /** How many of those bumps only turned models: repeated shapes, which hold no heading, stay as they were. */ geometryTurns: number;
  boundedGeometryMode: boolean;
  /** Transient overlay colors (lens/IDS/sdk overlays). */
  pendingColorUpdates: Map<number, [number, number, number, number]> | null;
  /** Monotonic durable revision of renderer color deliveries (clearing the queue does not bump it). */ colorPresentationRevision: number;
  /** Persistent mesh color updates (IFC deferred style/material colors). */
  pendingMeshColorUpdates: Map<number, [number, number, number, number]> | null;
  /**
   * Pre-override colors for every entity an *overriding* `updateMeshColors`
   * call has baked over, keyed by expressId — what `resetMeshColors` restores.
   * First write per entity wins, so successive overrides never clobber the
   * ORIGINAL color with an intermediate one. Null when nothing is overridden.
   *
   * Only `overrideMeshColors` records here. The loader's own deferred IFC
   * style/material pass goes through `updateMeshColors`, precisely so a later
   * reset restores the model's IFC colors rather than stripping them back to
   * the pre-style defaults.
   */
  meshColorBackup: Map<number, [number, number, number, number]> | null;

  // Actions
  /**
   * Give a model its data. `modelId` is the model the data was read from, never "the active one"
   * (#14847); `null` only in a store without models. Data of a removed model is dropped.
   */
  setIfcDataStore: (modelId: string | null, result: IfcDataStore | null) => void;
  setGeometryResult: (modelId: string | null, result: GeometryResult | null) => void;
  setBoundedGeometryMode: (enabled: boolean) => void;
  /**
   * Append newly created meshes to the geometry of the model that OWNS
   * them — `modelId` is required and never inferred (#4922). See
   * `appendGeometryBatchPatch` in `dataSlice.appendGeometryBatch.ts` for the
   * routing contract.
   */
  appendGeometryBatch: (modelId: string, meshes: GeometryResult['meshes'], coordinateInfo?: CoordinateInfo) => void;
  /** Signal that mesh positions/normals have been mutated in place — see
   *  `geometryContentVersion` for why this is separate from setGeometryResult. */
  bumpGeometryContentVersion: (onlyTurned?: boolean) => void;
  releaseGeometryMemory: () => void;
  /**
   * Persist the colors of a model's own IFC styles and materials in its
   * geometryResult. They ARE the model's colors, so they are not backed up: a
   * later reset must not strip the model's styling.
   */
  updateMeshColors: (modelId: string | null, updates: Map<number, [number, number, number, number]>) => void;
  /**
   * Put temporary colors on top of whatever the meshes show (the embed API's
   * `SET_COLORS`), in every model that has one of the elements (#14917). The
   * displaced colors are captured in `meshColorBackup`, so `resetMeshColors`
   * can put them back.
   */
  overrideMeshColors: (updates: Map<number, [number, number, number, number]>) => void;
  /**
   * Pending mesh removals for the renderer. Authoring actions (split, delete)
   * push globalIds here; `useGeometryStreaming` flushes them on the next frame
   * via `scene.removeMeshesForEntities`, then calls `pruneGeometryMeshes` to
   * drop the matching meshes out of `geometryResult.meshes` so picking and
   * bounds recomputation stay consistent.
   *
   * A Set on the slice rather than a transient ref, so tests and headless
   * workflows can observe it directly.
   */
  pendingMeshRemovals: Set<number> | null;
  setPendingMeshRemovals: (ids: Set<number>) => void;
  clearPendingMeshRemovals: () => void;
  pruneGeometryMeshes: (ids: Set<number>) => void;
  /**
   * Swap the meshes of `modelId`'s entities (GLOBAL ids) for re-meshed ones in
   * one update, queueing them on `pendingMeshEdits` for `useMeshEditDrain`.
   * See `data-mesh-replace.ts`.
   */
  replaceEntityMeshes: (
    modelId: string,
    byGlobalId: ReadonlyMap<number, readonly MeshData[]>,
    preAligned: ReadonlyMap<number, readonly PreAlignmentMeshBaseline[]> | undefined,
    source: MeshEditSource,
    causeId?: string,
  ) => void;
  pendingMeshEdits: PendingMeshEdits | null;
  clearPendingMeshEdits: () => void;
  /**
   * Pending per-entity translations for the renderer. Authoring
   * actions (translateEntity, setEntityPosition, gizmo drag) push
   * `globalId → [dx, dy, dz]` in *renderer* frame (Y-up). The
   * streaming hook drains via `scene.translateMeshesForEntities`
   * on the next frame, which mutates vertex positions in place
   * and marks the affected buckets for re-batch.
   *
   * The delta is renderer-frame; the IFC → renderer conversion
   * lives in the action that produces the entry.
   */
  pendingMeshTranslations: Map<number, [number, number, number]> | null;
  /** The Exploded lifts the scene still holds while new ones wait in `pendingMeshTranslations`; null when none wait. Read by `sceneLevelY`. */
  levelOffsetsBeforePending: AppliedEntityLevelOffsets | null;
  /** `edit`: the element edit this shows, so that its share of the queue is known (`pendingElementMoves`). */
  setPendingMeshTranslations: (updates: Map<number, [number, number, number]>, edit: ElementEdit | undefined, source: MeshEditSource) => void;
  /** Queue the moves from the lifts `before` to newly recorded ones. */
  queueLevelMoves: (moves: Map<number, [number, number, number]>, before: AppliedEntityLevelOffsets) => void;
  /**
   * The part of `pendingMeshTranslations` that comes from edits, not from
   * Exploded lifts. The stored copies a heading or alignment starts from hold
   * these moves already, so they must reach the drawn meshes before it rebuilds
   * them (`settle-moves.ts`, #14907).
   */
  pendingElementMoves: Map<number, { modelId: string; delta: [number, number, number]; inModel: [number, number, number]; /** The same until all of it is drawn, also when moves are added. */ wait: object }> | null;
  /** Take the edits' share of these elements out of both queues: the caller has drawn it. */
  dropPendingElementMoves: (ids: Iterable<number>) => void;
  clearPendingMeshTranslations: () => void;
  /**
   * Pending per-entity yaw rotations for the renderer. `globalId → {angle
   * (radians, renderer +Y axis), pivot (renderer world, Y-up)}`. Drained by
   * the streaming hook via `scene.rotateMeshesForEntities`, which rotates
   * vertices + normals in place. Angles accumulate across calls (one combined
   * rotation per entity per frame); the latest pivot wins.
   */
  pendingMeshRotations: Map<number, { angle: number; pivot: [number, number, number]; wait?: object }> | null;
  setPendingMeshRotations: (updates: Map<number, { angle: number; pivot: [number, number, number] }>, source: MeshEditSource) => void;
  /** Take the turns of these elements out of the queue: their new meshes have them. */
  dropPendingMeshRotations: (ids: Iterable<number>) => void;
  clearPendingMeshRotations: () => void;
  /** Set pending color updates for the renderer without cloning mesh data.
   *  Use this for transient overlays (lens, IDS) where the source-of-truth
   *  mesh colors should remain unchanged. */
  setPendingColorUpdates: (updates: Map<number, [number, number, number, number]>) => void;
  clearPendingColorUpdates: () => void;
  clearPendingMeshColorUpdates: () => void;
  /**
   * Undo every overriding `updateMeshColors` bake since the backup was last
   * empty: restores `geometryResult.meshes[].color` from `meshColorBackup`,
   * re-queues those restored colors on `pendingMeshColorUpdates` so the
   * renderer re-uploads them, and clears the backup.
   *
   * Deliberately does NOT touch `pendingColorUpdates`. That is a different
   * channel with different owners — the lens, IDS, clash and schedule overlays
   * each install and release their own state there — and clearing it from here
   * would destroy a claim this subsystem never made.
   */
  resetMeshColors: () => void;
  updateCoordinateInfo: (modelId: string | null, coordinateInfo: CoordinateInfo) => void;
}

export const createDataSlice: StateCreator<DataSlice & DataCrossSliceState, [], [], DataSlice> = (set, get) => ({
  // Initial state
  ifcDataStore: null,
  geometryResult: null,
  geometryUpdateTick: 0,
  geometryContentVersion: 0, geometryTurns: 0,
  boundedGeometryMode: false,
  pendingColorUpdates: null,
  colorPresentationRevision: 0,
  pendingMeshColorUpdates: null,
  meshColorBackup: null,
  pendingMeshRemovals: null,
  pendingMeshEdits: null,
  pendingMeshTranslations: null,
  levelOffsetsBeforePending: null,
  pendingElementMoves: null,
  pendingMeshRotations: null,

  // Actions
  setIfcDataStore: (modelId, ifcDataStore) => set((state) => {
    const patch = modelDataPatch(state, modelId, { ifcDataStore });
    if (!patch) return {};
    return modelId === null || !state.models.has(modelId)
      ? { ...patch, ...scheduleAfterFileChange(state, ifcDataStore) }
      : patch;
  }),

  setGeometryResult: (modelId, geometryResult) => set((state) => {
    const patch = modelDataPatch(state, modelId, { geometryResult });
    if (!patch) return {};
    // Replacing the geometry invalidates the model's part of the colour backup: the incoming meshes
    // can reuse its ids for different elements, and a reset would then paint the old colours on them.
    // Keyed on IDENTITY, not on every call: a redundant set of the same object changes nothing, and
    // dropping the backup there would destroy a live undo for no gain.
    const meshColorBackup = backupWithout(state.meshColorBackup, modelGeometry(state, modelId), geometryResult);

    return { ...patch, geometryUpdateTick: state.geometryUpdateTick + 1, meshColorBackup };
  }),

  setBoundedGeometryMode: (boundedGeometryMode) => set({ boundedGeometryMode }),

  bumpGeometryContentVersion: (onlyTurned = false) => set((state) => ({
    geometryContentVersion: state.geometryContentVersion + 1, geometryTurns: state.geometryTurns + (onlyTurned ? 1 : 0),
  })),

  appendGeometryBatch: (modelId, meshes, coordinateInfo) => set((state) => (
    appendGeometryBatchPatch(state, modelId, meshes, coordinateInfo)
  )),
  releaseGeometryMemory: () => set((state) => {
    if (!state.geometryResult || !state.boundedGeometryMode) {
      return {};
    }

    const meshes = state.geometryResult.meshes;
    releaseCpuMeshBuffers(meshes);

    const geometryResult = {
      ...state.geometryResult,
      meshes,
    };
    return { ...modelDataPatch(state, state.activeModelId, { geometryResult }), geometryUpdateTick: state.geometryUpdateTick + 1 };
  }),

  updateMeshColors: (modelId, updates) => set((state) => {
    const geometry = modelGeometry(state, modelId);
    if (geometry === undefined) return {}; // the model is gone, and with it what these colors are for
    // Clone the Map to prevent external mutation
    const pendingMeshColorUpdates = new Map(updates);
    // No geometry in the store yet: still queue the renderer's recoloring.
    if (!geometry) return { pendingMeshColorUpdates };
    return { ...modelDataPatch(state, modelId, { geometryResult: recolouredGeometry(geometry, updates) }), pendingMeshColorUpdates };
  }),

  overrideMeshColors: (updates) => set((state) => {
    // First write wins, so repeated overrides don't clobber the ORIGINAL color with an intermediate one.
    const backup = new Map(state.meshColorBackup ?? []);
    const patch = recolouredModelsPatch(state, updates, (id, color) => { if (!backup.has(id)) backup.set(id, color); });
    return { ...patch, pendingMeshColorUpdates: new Map(updates), meshColorBackup: backup.size > 0 ? backup : null };
  }),

  setPendingColorUpdates: (updates) => set((state) => ({ pendingColorUpdates: new Map(updates), colorPresentationRevision: state.colorPresentationRevision + 1 })),

  clearPendingColorUpdates: () => set({ pendingColorUpdates: null }),

  clearPendingMeshColorUpdates: () => set({ pendingMeshColorUpdates: null }),

  resetMeshColors: () => set((state) => {
    const backup = state.meshColorBackup;
    if (!backup || backup.size === 0) {
      // Nothing was overridden — and nothing to clear either. Leaving
      // `pendingMeshColorUpdates` alone matters: the loader's deferred IFC
      // style pass queues there, and a reset arriving mid-load must not drop
      // the model's own colors before the renderer has drained them.
      return {};
    }

    return { ...recolouredModelsPatch(state, backup), pendingMeshColorUpdates: new Map(backup), meshColorBackup: null };
  }),

  setPendingMeshRemovals: (ids) => set((state) => {
    // Accumulate across calls — the streaming loop drains in one
    // pass per frame, but split / delete actions may fire several
    // times between frames.
    const merged = new Set<number>(state.pendingMeshRemovals ?? []);
    for (const id of ids) merged.add(id);
    return { pendingMeshRemovals: merged };
  }),

  clearPendingMeshRemovals: () => set({ pendingMeshRemovals: null }),
  pruneGeometryMeshes: (ids) => set((state) => pruneMeshesFromGeometry(state, ids)),
  replaceEntityMeshes: (modelId, byGlobalId, preAligned, source, causeId) =>
    set((state) => {
      recordMeshReplaceEdit(state, modelId, byGlobalId.keys(), source, causeId);
      return replaceEntityMeshesPatch(state, modelId, byGlobalId, preAligned);
    }),
  clearPendingMeshEdits: () => set({ pendingMeshEdits: null }),

  setPendingMeshTranslations: (updates, edit, source) => set((state) => {
    if (edit) {
      noteEditWhileLoading(state, edit.modelId, updates.keys()); // the first file: its ids are global ids
      recordMeshMoveEdit(state, edit.modelId, updates.keys(), edit.move, source);
    } else if (source !== 'view') {
      for (const [id, delta] of updates) recordMeshMoveEdit(state, undefined, [id], delta, source);
    }
    return queueTranslationsPatch(state, updates, edit);
  }),
  dropPendingElementMoves: (ids) => set((state) => dropElementMovesPatch(state, ids)),
  queueLevelMoves: (moves, before) => {
    set((state) => ({ levelOffsetsBeforePending: state.levelOffsetsBeforePending ?? before }));
    get().setPendingMeshTranslations(moves, undefined, 'view');
  },
  clearPendingMeshTranslations: () => set({ pendingMeshTranslations: null, pendingElementMoves: null, levelOffsetsBeforePending: null }),

  setPendingMeshRotations: (updates, source) => set((state) => {
    recordMeshTurnEdit(state, updates, source);
    // Accumulate angles across calls (a drag may bump rotateEntity many times
    // before the streaming hook drains); the latest pivot wins, and `wait` stays
    // the same until the entry is drained or dropped (#14913).
    const merged = new Map<number, { angle: number; pivot: [number, number, number]; wait?: object }>(
      state.pendingMeshRotations ?? [],
    );
    for (const [id, { angle, pivot }] of updates) {
      const existing = merged.get(id);
      merged.set(id, { angle: (existing?.angle ?? 0) + angle, pivot, wait: existing?.wait ?? {} });
    }
    return { pendingMeshRotations: merged };
  }),

  dropPendingMeshRotations: (ids) => set((state) => dropTurnsPatch(state, ids)),
  clearPendingMeshRotations: () => set({ pendingMeshRotations: null }),

  updateCoordinateInfo: (modelId, coordinateInfo) => set((state) => {
    const geometry = modelGeometry(state, modelId);
    if (!geometry) return {};
    return { ...modelDataPatch(state, modelId, { geometryResult: { ...geometry, coordinateInfo } }), geometryUpdateTick: state.geometryUpdateTick + 1 };
  }),
});

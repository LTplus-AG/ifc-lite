/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Store-level mesh stash for the inverse of a `CREATE_ENTITY` / `DELETE_ENTITY`
 * mutation (#4925): delete/undo-of-create must remove a mesh from
 * `geometryResult`, undo-of-delete/redo-of-create must bring it back.
 *
 * Two invariants: only stash meshes `pruneGeometryMeshes` actually removes
 * (`!hostsOtherEntities`, or a colour-merged mesh duplicates), and stash the
 * PRISTINE frame (`modelRotationBaker.inModelFrame`) so a rotated model
 * doesn't get the mesh turned twice on restore.
 */

import { hostsOtherEntities } from '@ifc-lite/renderer/core';
import { copyLiftedPositions } from '@/lib/held-lift';
import { liveEntityConforms } from '@ifc-lite/create';
import { remeshAuthoredElement } from './authoredFallbackMesh.js';
import { getInheritanceChainAcrossSchemas } from '@ifc-lite/parser';
import type { MeshData } from '@ifc-lite/geometry';
import type { ViewerState } from '../index.js';
import type { EffectiveEntity } from '../../lib/effective-entity.js';
import { toGlobalIdFromModels } from '../globalId.js';
import { modelRotationBaker } from '../../lib/model-placement/rotation-bake.js';
import { correctPreAlignmentTail, type PreAlignmentMeshBaseline } from './data-mesh-prealign.js';
import { syncAuthoredTreeEntry } from './authoredTreeEntry.js';
import type { NewEntity } from '@ifc-lite/mutations';

type Get = () => ViewerState;
type Set = (partial: Partial<ViewerState> | ((s: ViewerState) => Partial<ViewerState>)) => void;

/** Complete a committed deletion without recording a second history entry. */
export function completeEntityRemoval(get: Get, set: Set, modelId: string, expressId: number, record: NewEntity | null | undefined): void {
  syncAuthoredTreeEntry(get(), modelId, expressId, record, false);
  if (!stashAndPruneEntityMesh(get, set, modelId, expressId)) {
    get().hideEntities([toGlobalIdFromModels(get().models, modelId, expressId)]);
  }
}

export interface RedoDeletionMeshItem {
  readonly expressId: number;
  readonly mayHaveMesh: boolean;
  readonly mayBeDrawn: boolean;
}

/** Batch counterpart of {@link completeEntityRemoval} for multi-element deletions: one mesh scan and one store update. */
export function completeEntitiesRemoval(
  get: Get,
  set: Set,
  modelId: string,
  items: ReadonlyArray<{ expressId: number; record: NewEntity | null | undefined; mayBeDrawn: boolean }>,
): void {
  if (items.length === 0) return;
  const state = get();
  const batch: RedoDeletionMeshItem[] = [];
  for (const { expressId, record, mayBeDrawn: drawn } of items) {
    syncAuthoredTreeEntry(state, modelId, expressId, record, false);
    batch.push({ expressId, mayHaveMesh: true, mayBeDrawn: drawn });
  }
  applyBatchMeshRemovals(get, set, modelId, batch, false);
}

/** Single-scan mesh pruning and hiding for a batch of redone DELETE_ENTITY mutations. */
export function completeRedoBatchMeshes(
  get: Get,
  set: Set,
  modelId: string,
  items: readonly RedoDeletionMeshItem[],
): void {
  applyBatchMeshRemovals(get, set, modelId, items, true);
}

function applyBatchMeshRemovals(
  get: Get,
  set: Set,
  modelId: string,
  items: readonly RedoDeletionMeshItem[],
  usePublishedHideId: boolean,
): void {
  if (items.length === 0) return;
  const state = get();
  const model = state.models.get(modelId);
  const allMeshes = model?.geometryResult?.meshes ?? [];
  const entries: Array<{ expressId: number; globalId: number; mayHaveMesh: boolean; mayBeDrawn: boolean }> = [];
  const pruneByGlobalId = new Map<number, number>();
  const seenIds = new Set<number>();

  for (const item of items) {
    if ((!item.mayHaveMesh && !item.mayBeDrawn) || seenIds.has(item.expressId)) continue;
    seenIds.add(item.expressId);
    const globalId = toGlobalIdFromModels(state.models, modelId, item.expressId);
    entries.push({ expressId: item.expressId, globalId, mayHaveMesh: item.mayHaveMesh, mayBeDrawn: item.mayBeDrawn });
    if (item.mayHaveMesh) pruneByGlobalId.set(globalId, item.expressId);
  }
  if (entries.length === 0) return;

  const removableByGlobalId = new Map<number, { meshes: MeshData[]; indices: number[] }>();
  const sharedGlobalIds = new Set<number>();
  if (pruneByGlobalId.size > 0) {
    for (let i = 0; i < allMeshes.length; i++) {
      const mesh = allMeshes[i];
      if (hostsOtherEntities(mesh)) {
        if (mesh.entityIds) {
          for (let j = 0; j < mesh.entityIds.length; j++) {
            const gid = mesh.entityIds[j];
            if (pruneByGlobalId.has(gid)) sharedGlobalIds.add(gid);
          }
        }
        continue;
      }
      if (!pruneByGlobalId.has(mesh.expressId)) continue;
      let bucket = removableByGlobalId.get(mesh.expressId);
      if (!bucket) { bucket = { meshes: [], indices: [] }; removableByGlobalId.set(mesh.expressId, bucket); }
      bucket.meshes.push(mesh);
      bucket.indices.push(i);
    }
  }

  const snap = model?.preAlignment;
  const stashedEntries: Array<[string, RemovedMeshStash]> = [];
  const prunedGlobalIds = new Set<number>();
  const toHide: Array<{ expressId: number; globalId: number }> = [];
  const cross: Partial<ViewerState> = state;
  const hideIdFor = (expressId: number, globalId: number) =>
    usePublishedHideId && cross.toGlobalId ? cross.toGlobalId(modelId, expressId) : globalId;

  for (const { expressId, globalId, mayHaveMesh, mayBeDrawn: drawn } of entries) {
    const bucket = mayHaveMesh ? removableByGlobalId.get(globalId) : undefined;
    if (bucket && bucket.meshes.length > 0) {
      const pristine = bucket.meshes.map((m) => modelRotationBaker.inModelFrame(m));
      const preAlignment: (PreAlignmentMeshBaseline | undefined)[] | undefined = snap
        ? bucket.indices.map((idx): PreAlignmentMeshBaseline | undefined => {
          if (idx < 0 || idx >= snap.positions.length) return undefined;
          const origin = snap.origins[idx];
          return {
            positions: copyLiftedPositions(snap.positions[idx]),
            normals: snap.normals[idx] ? new Float32Array(snap.normals[idx]!) : undefined,
            origin: origin ? [...origin] : undefined,
            geometryAabb: snap.geometryAabbs[idx],
          };
        })
        : undefined;
      stashedEntries.push([`${modelId}:${expressId}`, { meshes: pristine, preAlignment }]);
      prunedGlobalIds.add(globalId);
      if (drawn && sharedGlobalIds.has(globalId)) toHide.push({ expressId, globalId });
    } else if (drawn) {
      toHide.push({ expressId, globalId });
    }
  }

  if (stashedEntries.length > 0) {
    set((s) => {
      const next = new Map(s.removedMeshes);
      for (const [key, entry] of stashedEntries) next.set(key, entry);
      return { removedMeshes: next };
    });
    get().pruneGeometryMeshes(prunedGlobalIds);
    get().setPendingMeshRemovals(prunedGlobalIds);
  }
  if (toHide.length > 0) {
    const hiddenGlobalIds = toHide.map(({ expressId, globalId }) => hideIdFor(expressId, globalId));
    if (cross.hideEntities) cross.hideEntities(hiddenGlobalIds);
    else if (cross.hideEntity) for (const gid of hiddenGlobalIds) cross.hideEntity(gid);
  }
}

/** `Representation` of an IfcProduct, in every schema. */
const REPRESENTATION_SLOT = 6;

/**
 * Whether the scene may draw `entity`: an IfcProduct, unless its attributes state that it has no Representation. In
 * doubt the answer is yes, as a deleted element must not stay on screen; a wrong count of hidden elements does less harm.
 */
export function mayBeDrawn({ type, attributes }: EffectiveEntity): boolean {
  return attributes[REPRESENTATION_SLOT] !== null && getInheritanceChainAcrossSchemas(type).includes('IfcProduct');
}

/** What `removedMeshes` holds per stashed entity: the pristine (unrotated)
 *  mesh bytes to re-append, plus — when the model was federation-aligned at
 *  delete time — that mesh's true `preAlignment` baseline (#4970): `inModelFrame`
 *  only reverses the placement-rotation bake, not alignment, so the bytes
 *  above are still in the aligned frame and cannot double as their own
 *  baseline the way a freshly-authored mesh's can. */
export interface RemovedMeshStash {
  meshes: MeshData[];
  preAlignment?: (PreAlignmentMeshBaseline | undefined)[];
}

/**
 * Stash the entity's mesh(es) into `removedMeshes` (keyed by
 * `${modelId}:${expressId}`) and prune them from `geometryResult` — shared
 * by `removeEntity` and `CREATE_ENTITY` undo. Returns false when the entity
 * may still be drawn (it had no mesh of its own to prune, or has a part in a
 * colour-merged mesh too) so the caller can fall back to hiding instead.
 */
export function stashAndPruneEntityMesh(
  get: Get,
  set: Set,
  modelId: string,
  expressId: number,
): boolean {
  const state = get();
  const globalId = toGlobalIdFromModels(state.models, modelId, expressId);
  const model = state.models.get(modelId);
  const allMeshes = model?.geometryResult?.meshes ?? [];
  // Mirror pruneGeometryMeshes' own removal predicate exactly — stashing a
  // mesh it declines to remove (because other entities still host on it)
  // would duplicate it in geometryResult on restore.
  const removable = allMeshes.filter((m) => m.expressId === globalId && !hostsOtherEntities(m));
  if (removable.length === 0) return false;

  // Stash the PRISTINE (unrotated) frame, not the live vertices: a rotated
  // model's live mesh already has the current heading baked in, and
  // appendGeometryBatch would bake it a second time on restore.
  const pristine = removable.map((m) => modelRotationBaker.inModelFrame(m));

  // #4970: capture each removed mesh's TRUE preAlignment slot before
  // pruneGeometryMeshes's prunePreAlignment drops it below — this is the
  // exact value a later restore needs, not a guess from the (possibly still
  // aligned) pristine bytes above.
  const snap = model?.preAlignment;
  const preAlignment: (PreAlignmentMeshBaseline | undefined)[] | undefined = snap
    ? removable.map((m): PreAlignmentMeshBaseline | undefined => {
      const idx = allMeshes.indexOf(m);
      if (idx < 0 || idx >= snap.positions.length) return undefined;
      const origin = snap.origins[idx];
      return {
        positions: copyLiftedPositions(snap.positions[idx]),
        normals: snap.normals[idx] ? new Float32Array(snap.normals[idx]!) : undefined,
        origin: origin ? [...origin] : undefined,
        geometryAabb: snap.geometryAabbs[idx],
      };
    })
    : undefined;

  set((s) => {
    const next = new Map(s.removedMeshes);
    next.set(`${modelId}:${expressId}`, { meshes: pristine, preAlignment });
    return { removedMeshes: next };
  });
  get().pruneGeometryMeshes(new Set([globalId]));
  get().setPendingMeshRemovals(new Set([globalId]));
  return !allMeshes.some((m) => hostsOtherEntities(m) && m.entityIds!.includes(globalId));
}

/**
 * A restored overlay record that can have a mesh of its own: an IfcProduct. The
 * points, profiles, representations and relationships a builder or a join
 * writes around an element come back with it and have nothing to mesh.
 */
function isRestoredProduct(state: ViewerState, modelId: string, expressId: number): boolean {
  const view = state.mutationViews.get(modelId);
  const dataStore = state.models.get(modelId)?.ifcDataStore;
  if (!view?.getNewEntity(expressId) || !dataStore) return false;
  // IFC5 / IFCX models have no IFC class hierarchy to ask; they keep the plain "restored record" rule.
  const schema = String(dataStore.schemaVersion ?? 'IFC4').toUpperCase();
  return !['IFC2X3', 'IFC4', 'IFC4X3'].includes(schema) || liveEntityConforms(dataStore, expressId, 'IfcProduct', view);
}

/**
 * Inverse of `stashAndPruneEntityMesh`: pop the stashed mesh(es), if any,
 * re-append them via `appendGeometryBatch`, correct their `preAlignment`
 * slots with the baseline stashed at delete time (#4970 — see
 * `RemovedMeshStash`), then cancel any still-queued `pendingMeshRemovals`
 * entry for the same id so a same-frame drain can't wipe the mesh right
 * back out.
 */
export function restoreStashedEntityMesh(
  get: Get,
  set: Set,
  modelId: string,
  expressId: number,
): void {
  const key = `${modelId}:${expressId}`;
  const stash = get().removedMeshes.get(key);
  if (!stash || stash.meshes.length === 0) {
    // An element created and undone before its re-mesh landed (#6232) left
    // nothing to stash; mesh it now from the restored record, which also
    // gives the room the geometry its re-created entity arrived without.
    if (isRestoredProduct(get(), modelId, expressId)) void remeshAuthoredElement(get, modelId, expressId);
    return;
  }

  set((s) => {
    const next = new Map(s.removedMeshes);
    next.delete(key);
    return { removedMeshes: next };
  });
  get().appendGeometryBatch(modelId, stash.meshes);
  if (stash.preAlignment) {
    const count = stash.meshes.length;
    const known = stash.preAlignment;
    set((s) => {
      const model = s.models.get(modelId);
      if (!model?.preAlignment) return {};
      const nextModels = new Map(s.models);
      nextModels.set(modelId, {
        ...model,
        preAlignment: correctPreAlignmentTail(model.preAlignment, count, known),
      });
      return { models: nextModels };
    });
  }

  const globalId = toGlobalIdFromModels(get().models, modelId, expressId);
  set((s) => {
    if (!s.pendingMeshRemovals || !s.pendingMeshRemovals.has(globalId)) return {};
    const nextPending = new Set(s.pendingMeshRemovals);
    nextPending.delete(globalId);
    return { pendingMeshRemovals: nextPending.size > 0 ? nextPending : null };
  });
}

/**
 * Drop every `${modelId}:...` key out of a stash map. Shared by
 * `clearMutationView` / `clearMutations` for both `removedNewEntities`
 * and `removedMeshes` so a model's leftover undo payloads don't leak
 * into a future mutation view reusing the same id.
 */
export function pruneStashByModel<T>(map: Map<string, T>, modelId: string): Map<string, T> {
  const next = new Map(map);
  const prefix = `${modelId}:`;
  for (const key of next.keys()) {
    if (key.startsWith(prefix)) next.delete(key);
  }
  return next;
}

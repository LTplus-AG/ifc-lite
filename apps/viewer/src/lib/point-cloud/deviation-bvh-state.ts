/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { hostsOtherEntities } from '@ifc-lite/renderer/core';
import {
  keepsFlatMeshesStored,
  ModelShapesChangedError,
} from '@/lib/geometry-backing/stored-flat-meshes';
import { storeGeometryOwners } from '@/lib/geometry-backing/store-geometry-owners';
import { getOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import type { FederatedModel, ViewerState } from '@/store';
import {
  instancedModelRangeOf,
  withInstancedMeshes,
  type ReleasedExportContext,
} from '@/utils/instancedExport';
import { placementSnapshot, placementSnapshotIsCurrent } from '../model-placement/placement-snapshot';

/** Monotonic identity tokens keyed weakly so BVH cache metadata never retains unloaded stores or geometries. */
const identityTokens = new WeakMap<object, number>();
let nextIdentityToken = 1;

export function identityToken(value: unknown): number {
  if (!value || (typeof value !== 'object' && typeof value !== 'function')) return 0;
  let token = identityTokens.get(value);
  if (token === undefined) { token = nextIdentityToken++; identityTokens.set(value, token); }
  return token;
}

export interface DeviationOwner {
  readonly id: string;
  readonly name: string;
  readonly model?: FederatedModel;
  readonly ifcDataStore: ViewerState['ifcDataStore'];
  readonly geometryResult: GeometryResult;
  readonly maxExpressId?: number;
}

/**
 * Canonical geometry owners participating in deviation, including the supported
 * top-level `__legacy__` store when `models` is empty (#14770).
 */
export function deviationOwners(state: ViewerState): DeviationOwner[] {
  const owners: DeviationOwner[] = [];
  for (const { modelId, geometryResult } of storeGeometryOwners(state)) {
    if (!geometryResult) continue;
    const model = state.models.get(modelId);
    if (model) {
      owners.push({
        id: model.id,
        name: model.name,
        model,
        ifcDataStore: model.ifcDataStore,
        geometryResult,
        maxExpressId: model.maxExpressId,
      });
    } else {
      owners.push({
        id: modelId,
        name: '',
        ifcDataStore: state.ifcDataStore,
        geometryResult,
      });
    }
  }
  return owners;
}

export interface BvhModelSnapshot {
  readonly id: string;
  readonly name: string;
  readonly storeToken: number;
  readonly backingToken: number;
  readonly geometryToken: number;
  readonly meshCount: number;
  readonly coordinateToken: number;
  readonly editsViewToken: number;
  readonly editsCount: number;
}

export interface ActiveDeviationBvh {
  readonly modelsSnapshot: readonly BvhModelSnapshot[];
  readonly pendingBeforeToken: number;
  readonly placement: ReturnType<typeof placementSnapshot>;
  readonly geometryContentVersion: number;
  readonly dispatchSeq: number;
  revision: number;
}

/** The exact model-set, edit, placement and geometry state each renderer's live BVH was built from. */
export const activeDeviationBvh = new WeakMap<object, ActiveDeviationBvh>();

/** Monotonic dispatch sequence per renderer: raised before every GPU dispatch that mutates BVH/deviation buffers. */
const latestDispatchSeq = new WeakMap<object, number>();
const inFlightDispatches = new WeakMap<object, { count: number; promise: Promise<void>; resolve: () => void }>();
let nextDispatchSeq = 1;

export function beginDeviationDispatch(renderer: object): { seq: number; finish: () => void } {
  const seq = nextDispatchSeq++;
  latestDispatchSeq.set(renderer, seq);
  let entry = inFlightDispatches.get(renderer);
  if (!entry) {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => { resolve = r; });
    entry = { count: 0, promise, resolve };
    inFlightDispatches.set(renderer, entry);
  }
  entry.count += 1;
  let done = false;
  return {
    seq,
    finish: () => {
      if (done) return;
      done = true;
      const current = inFlightDispatches.get(renderer);
      if (!current) return;
      current.count -= 1;
      if (current.count <= 0) {
        inFlightDispatches.delete(renderer);
        current.resolve();
      }
    },
  };
}

export function activeDeviationDispatch(renderer: object): Promise<void> | undefined {
  return inFlightDispatches.get(renderer)?.promise;
}

export function isLatestDeviationDispatch(renderer: object, seq: number): boolean {
  return latestDispatchSeq.get(renderer) === seq;
}

/**
 * Capture every loaded model with geometry — hidden ones included, matching
 * `collectAllSceneMeshes(scene)` on first opening so hiding the building to
 * inspect the coloured scan keeps both parity and the live heat map intact.
 */
export function captureBvhModels(state: ViewerState): BvhModelSnapshot[] {
  return deviationOwners(state).map((owner) => {
    const view = state.getMutationView(owner.id);
    const backing = owner.ifcDataStore ? getOpfsAnalysisBacking(owner.ifcDataStore) : undefined;
    return {
      id: owner.id,
      name: owner.name,
      storeToken: identityToken(owner.ifcDataStore),
      backingToken: identityToken(backing),
      geometryToken: identityToken(owner.geometryResult),
      meshCount: owner.geometryResult.meshes.length,
      coordinateToken: identityToken(owner.geometryResult.coordinateInfo),
      editsViewToken: identityToken(view),
      editsCount: view?.getShapeRevision() ?? 0,
    };
  });
}

/**
 * Whether every model that went into the BVH still exists with the same store,
 * OPFS backing, geometry list, frame and shape edits, and no model was added or
 * removed. Hiding or showing an existing model does not change the BVH shapes.
 */
export function bvhModelsCurrent(
  snapshot: readonly BvhModelSnapshot[],
  pendingBeforeToken: number,
  state: ViewerState,
): boolean {
  if (identityToken(state.pendingMeshTranslations) !== pendingBeforeToken) return false;
  const liveOwners = deviationOwners(state);
  if (liveOwners.length !== snapshot.length) return false;
  const byId = new Map(liveOwners.map((owner) => [owner.id, owner]));
  for (const entry of snapshot) {
    const live = byId.get(entry.id);
    if (!live) return false;
    const backing = live.ifcDataStore ? getOpfsAnalysisBacking(live.ifcDataStore) : undefined;
    if (
      identityToken(live.ifcDataStore) !== entry.storeToken
      || identityToken(backing) !== entry.backingToken
      || identityToken(live.geometryResult) !== entry.geometryToken
      || live.geometryResult.meshes.length !== entry.meshCount
      || identityToken(live.geometryResult.coordinateInfo) !== entry.coordinateToken
    ) {
      return false;
    }
    const liveView = state.getMutationView(entry.id);
    const liveCount = liveView?.getShapeRevision() ?? 0;
    if (
      liveCount !== entry.editsCount
      || (entry.editsViewToken !== 0 && identityToken(liveView) !== entry.editsViewToken)
    ) {
      return false;
    }
  }
  return true;
}

export function assertBvhModelsCurrent(
  snapshot: readonly BvhModelSnapshot[],
  pendingBeforeToken: number,
  state: ViewerState,
): void {
  if (!bvhModelsCurrent(snapshot, pendingBeforeToken, state)) {
    throw new ModelShapesChangedError({ id: snapshot[0]?.id ?? '', name: snapshot[0]?.name ?? '' });
  }
}

export function activeBvhMatchesState(renderer: object, active: ActiveDeviationBvh, state: ViewerState): boolean {
  return isLatestDeviationDispatch(renderer, active.dispatchSeq)
    && state.pointCloudDeviationComputed
    && state.pointCloudDeviationRevision === active.revision
    && state.geometryContentVersion === active.geometryContentVersion
    && bvhModelsCurrent(active.modelsSnapshot, active.pendingBeforeToken, state)
    && placementSnapshotIsCurrent(active.placement, state);
}

export function invalidateOwnedRun(renderer: object, revision: number, state: ViewerState): void {
  if (state.pointCloudDeviationRevision !== revision) return;
  if (activeDeviationBvh.get(renderer)?.revision === revision) activeDeviationBvh.delete(renderer);
  state.setPointCloudDeviationComputed(false);
  if (state.pointCloudColorMode === 'deviation') state.setPointCloudColorMode('rgb');
}

function filterDeletedSharedTriangles(
  state: ViewerState,
  modelId: string,
  edits: NonNullable<ReturnType<ViewerState['getMutationView']>>,
  mesh: MeshData,
): MeshData | null {
  const { entityIds, indices } = mesh;
  if (!entityIds?.length) return mesh;
  if (!indices?.length) return null;
  const isDeletedVertex = (vi: number) => {
    const owner = entityIds[vi] ?? mesh.expressId;
    return edits.isDeleted(state.resolveGlobalIdInModel(modelId, owner)?.expressId ?? owner);
  };
  const kept: number[] = [];
  let dropped = false;
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    if (isDeletedVertex(a) || isDeletedVertex(b) || isDeletedVertex(c)) { dropped = true; continue; }
    kept.push(a, b, c);
  }
  if (!dropped) return mesh;
  if (kept.length === 0) return null;
  const shell: MeshData = { ...mesh, indices: new Uint32Array(kept) };
  delete shell.entityIds; delete shell.compact; delete shell.localBounds;
  return shell;
}

export function collectDeviationMeshes(state: ViewerState, context: ReleasedExportContext): MeshData[] {
  const meshes: MeshData[] = [];
  for (const owner of deviationOwners(state)) {
    const storedModel = keepsFlatMeshesStored(owner);
    if (owner.model && owner.geometryResult.meshes.length === 0 && !storedModel && (owner.maxExpressId ?? 0) === 0) continue;
    const range = owner.model ? instancedModelRangeOf(owner.id, state.models) : null;
    const complete = withInstancedMeshes(owner.geometryResult, range, context);
    const edits = state.getMutationView(owner.id);
    const hasTombstones = Boolean(edits && edits.getTombstones().size > 0);
    for (const mesh of complete.meshes) {
      if (hasTombstones) {
        if (hostsOtherEntities(mesh)) {
          const filtered = filterDeletedSharedTriangles(state, owner.id, edits!, mesh);
          if (filtered) meshes.push(filtered);
          continue;
        }
        const localId = state.resolveGlobalIdInModel(owner.id, mesh.expressId)?.expressId ?? mesh.expressId;
        if (edits!.isDeleted(localId)) continue;
      }
      meshes.push(mesh);
    }
  }
  return meshes;
}

export function raceAbort<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  pending.catch(() => { /* swallow-ok: abort already rejected the caller */ });
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const onAbort = () => rejectPromise(signal.reason);
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    void pending.then(resolvePromise, rejectPromise).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

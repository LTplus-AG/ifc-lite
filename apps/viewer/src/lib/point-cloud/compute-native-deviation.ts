/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { MeshData } from '@ifc-lite/geometry';
import { hostsOtherEntities, type Renderer } from '@ifc-lite/renderer/core';
import { resolve } from '@/i18n/registry';
import {
  keepsFlatMeshesStored,
  ModelShapesChangedError,
  ModelShapesUnreadableError,
} from '@/lib/geometry-backing/stored-flat-meshes';
import { awaitStoredSceneRead, storedSceneRead } from '@/lib/geometry-backing/stored-scene-read';
import { storedShapesDisplaced } from '@/lib/geometry-backing/stored-shapes-frame';
import { useViewerStore, type ViewerState } from '@/store';
import { instancedPartMissing } from '@/store/instancedShardQueue';
import {
  geometryReleased,
  instancedModelRangeOf,
  withInstancedMeshes,
  withReleasedExportGeometry,
  type ReleasedExportContext,
} from '@/utils/instancedExport';
import { captureAnalysisStamp, type AnalysisStamp } from '@/hooks/useAnalysisStaleness';
import { placementSnapshot, placementSnapshotIsCurrent } from '../model-placement/placement-snapshot';
import { noteDeviationWrite } from '../model-placement/preview-analysis';

type DeviationResult = Awaited<ReturnType<Renderer['computeDeviations']>>;
type DeviationRead = Awaited<ReturnType<Renderer['readDeviationDistances']>>;
type DeviationRenderer = Pick<Renderer, 'computeDeviations' | 'readDeviationDistances'>;
type DeviationPlacement = ReturnType<typeof placementSnapshot>;

export interface NativeDeviationOutput {
  result: DeviationResult;
  read: DeviationRead;
  revision: number;
  durationMs: number;
  stamp: AnalysisStamp;
  placement: DeviationPlacement;
}

export interface NativeDeviationOptions<R = NativeDeviationOutput> {
  signal?: AbortSignal;
  /** Runs at the actual GPU dispatch boundary; once admitted, GPU work and readback are awaited. */
  admit?: (runAdmitted: () => Promise<NativeDeviationOutput>) => Promise<R>;
}

export class NativeDeviationError extends Error {
  constructor(readonly key: 'deviationPanel.positionsChangedError' | 'deviationPanel.noPointsError' | 'deviationPanel.noMeshError') { super(resolve(key)); }
}
export class NativeDeviationReadError extends Error {
  constructor(readonly revision: number, cause: unknown) { super(cause instanceof Error ? cause.message : String(cause), { cause }); }
}

/** Monotonic identity tokens keyed weakly so BVH cache metadata never retains unloaded stores or geometries. */
const identityTokens = new WeakMap<object, number>();
let nextIdentityToken = 1;

function identityToken(value: unknown): number {
  if (!value || (typeof value !== 'object' && typeof value !== 'function')) return 0;
  let token = identityTokens.get(value);
  if (token === undefined) { token = nextIdentityToken++; identityTokens.set(value, token); }
  return token;
}

interface BvhModelSnapshot {
  readonly id: string;
  readonly name: string;
  readonly storeToken: number;
  readonly geometryToken: number;
  readonly meshCount: number;
  readonly coordinateToken: number;
  readonly editsViewToken: number;
  readonly editsCount: number;
}

interface ActiveDeviationBvh {
  readonly modelsSnapshot: readonly BvhModelSnapshot[];
  readonly pendingBeforeToken: number;
  readonly placement: ReturnType<typeof placementSnapshot>;
  readonly geometryContentVersion: number;
  revision: number;
}

/** The exact model-set, edit, placement and geometry state each renderer's live BVH was built from. */
const activeDeviationBvh = new WeakMap<object, ActiveDeviationBvh>();

/**
 * Capture every loaded model with geometry — hidden ones included, matching
 * `collectAllSceneMeshes(scene)` on first opening so hiding the building to
 * inspect the coloured scan keeps both parity and the live heat map intact.
 */
function captureBvhModels(state: ViewerState): BvhModelSnapshot[] {
  const list: BvhModelSnapshot[] = [];
  for (const model of state.models.values()) {
    if (!model.geometryResult) continue;
    const view = state.getMutationView(model.id);
    list.push({
      id: model.id,
      name: model.name,
      storeToken: identityToken(model.ifcDataStore),
      geometryToken: identityToken(model.geometryResult),
      meshCount: model.geometryResult.meshes.length,
      coordinateToken: identityToken(model.geometryResult.coordinateInfo),
      editsViewToken: identityToken(view),
      editsCount: view?.getShapeRevision() ?? 0,
    });
  }
  return list;
}

/**
 * Whether every model that went into the BVH still exists with the same store,
 * geometry list, frame and shape edits, and no model was added or removed.
 * Hiding or showing an existing model does not change the BVH shapes.
 */
function bvhModelsCurrent(
  snapshot: readonly BvhModelSnapshot[],
  pendingBeforeToken: number,
  state: ViewerState,
): boolean {
  if (identityToken(state.pendingMeshTranslations) !== pendingBeforeToken) return false;
  let modelCount = 0;
  for (const model of state.models.values()) {
    if (model.geometryResult) modelCount++;
  }
  if (modelCount !== snapshot.length) return false;
  for (const entry of snapshot) {
    const live = state.models.get(entry.id);
    const liveGeometry = live?.geometryResult;
    if (!live || !liveGeometry
      || identityToken(live.ifcDataStore) !== entry.storeToken
      || identityToken(liveGeometry) !== entry.geometryToken
      || liveGeometry.meshes.length !== entry.meshCount
      || identityToken(liveGeometry.coordinateInfo) !== entry.coordinateToken) {
      return false;
    }
    const liveView = state.getMutationView(entry.id);
    const liveCount = liveView?.getShapeRevision() ?? 0;
    if (liveCount !== entry.editsCount
      || (entry.editsViewToken !== 0 && identityToken(liveView) !== entry.editsViewToken)) {
      return false;
    }
  }
  return true;
}

function assertBvhModelsCurrent(
  snapshot: readonly BvhModelSnapshot[],
  pendingBeforeToken: number,
  state: ViewerState,
): void {
  if (!bvhModelsCurrent(snapshot, pendingBeforeToken, state)) {
    throw new ModelShapesChangedError({ id: snapshot[0]?.id ?? '', name: snapshot[0]?.name ?? '' });
  }
}

function activeBvhMatchesState(active: ActiveDeviationBvh, state: ViewerState): boolean {
  return state.pointCloudDeviationComputed
    && state.pointCloudDeviationRevision === active.revision
    && state.geometryContentVersion === active.geometryContentVersion
    && bvhModelsCurrent(active.modelsSnapshot, active.pendingBeforeToken, state)
    && placementSnapshotIsCurrent(active.placement, state);
}

function invalidateOwnedRun(renderer: object, revision: number, state: ViewerState): void {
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

function collectDeviationMeshes(state: ViewerState, context: ReleasedExportContext): MeshData[] {
  const meshes: MeshData[] = [];
  for (const model of state.models.values()) {
    if (!model.geometryResult) continue;
    if (model.geometryResult.meshes.length === 0 && !keepsFlatMeshesStored(model) && (model.maxExpressId ?? 0) === 0) continue;
    const range = instancedModelRangeOf(model.id, state.models);
    const complete = withInstancedMeshes(model.geometryResult, range, context);
    const edits = state.getMutationView(model.id);
    const hasTombstones = Boolean(edits && edits.getTombstones().size > 0);
    for (const mesh of complete.meshes) {
      if (hasTombstones) {
        if (hostsOtherEntities(mesh)) {
          const filtered = filterDeletedSharedTriangles(state, model.id, edits!, mesh);
          if (filtered) meshes.push(filtered);
          continue;
        }
        const localId = state.resolveGlobalIdInModel(model.id, mesh.expressId)?.expressId ?? mesh.expressId;
        if (edits!.isDeleted(localId)) continue;
      }
      meshes.push(mesh);
    }
  }
  return meshes;
}

function raceAbort<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  pending.catch(() => { /* swallow-ok: abort already rejected the caller */ });
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const onAbort = () => rejectPromise(signal.reason);
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    void pending.then(resolvePromise, rejectPromise).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/**
 * Re-run deviation for settled COPC point-cloud LOD chunks, reusing the cached
 * GPU BVH while the original models, edits, geometry content and placement
 * still hold before dispatch AND before publishing the new revision. Hiding or
 * showing a model does not invalidate the BVH; a real change invalidates it
 * and returns the point-cloud colour mode to `rgb`.
 */
export async function refreshDeviationForLod(
  renderer: Pick<Renderer, 'computeDeviations'>,
  maxRange: number,
): Promise<boolean> {
  while (storedSceneRead()) {
    try { await awaitStoredSceneRead(); } catch { /* swallow-ok: re-check live state after withdrawal */ }
  }
  const before = useViewerStore.getState();
  if (!before.pointCloudDeviationComputed) {
    activeDeviationBvh.delete(renderer);
    return false;
  }
  const active = activeDeviationBvh.get(renderer);
  if (active) {
    if (!activeBvhMatchesState(active, before)) {
      invalidateOwnedRun(renderer, active.revision, before);
      return false;
    }
    await renderer.computeDeviations({ maxRange, reuseBvh: true });
    const after = useViewerStore.getState();
    if (activeDeviationBvh.get(renderer) !== active || !activeBvhMatchesState(active, after)) {
      if (activeDeviationBvh.get(renderer) === active) invalidateOwnedRun(renderer, active.revision, after);
      return false;
    }
    after.bumpPointCloudDeviationRevision();
    active.revision = useViewerStore.getState().pointCloudDeviationRevision;
    return true;
  }
  // No recorded BVH snapshot (e.g. direct unit harness without computeNativeDeviation):
  // never blindly reuse an unvalidated BVH when stored or released models exist.
  const hasStoredOrReleased = [...before.models.values()].some(keepsFlatMeshesStored) || geometryReleased();
  if (hasStoredOrReleased) return false;
  const startRevision = before.pointCloudDeviationRevision;
  await renderer.computeDeviations({ maxRange });
  const after = useViewerStore.getState();
  if (!after.pointCloudDeviationComputed || after.pointCloudDeviationRevision !== startRevision) return false;
  after.bumpPointCloudDeviationRevision();
  return true;
}

/** One admitted GPU dispatch and readback; the UI and operation await this exact native path.
 * Cancellation via `options.signal` is honored through stored-scene waits and async geometry
 * readback; once `options.admit` enters GPU dispatch, GPU work and readback are awaited.
 */
export async function computeNativeDeviation<R = NativeDeviationOutput>(
  renderer: DeviationRenderer,
  clipRange: number,
  onComputed?: (stage: { result: DeviationResult; revision: number; durationMs: number; stamp: AnalysisStamp }) => void,
  options?: NativeDeviationOptions<R>,
): Promise<R> {
  const signal = options?.signal;
  signal?.throwIfAborted();
  if (storedSceneRead()) await awaitStoredSceneRead(signal);
  signal?.throwIfAborted();
  const initialState = useViewerStore.getState();
  const stamp = captureAnalysisStamp(true);
  for (const model of initialState.models.values()) {
    if (instancedPartMissing(model.id)) throw new ModelShapesUnreadableError(model);
    if (keepsFlatMeshesStored(model) && storedShapesDisplaced(initialState, model)) {
      throw new ModelShapesUnreadableError(model, undefined, 'modelLoad.shapesDisplaced');
    }
  }
  const placement = placementSnapshot(initialState);
  const modelsSnapshot = captureBvhModels(initialState);
  const pendingBeforeToken = identityToken(initialState.pendingMeshTranslations);
  const contentBefore = initialState.geometryContentVersion;
  const hasStoredModels = [...initialState.models.values()].some(keepsFlatMeshesStored);
  const needsReadback = hasStoredModels || geometryReleased();
  const hasDeletedEntities = [...initialState.models.values()].some(
    (model) => (initialState.getMutationView(model.id)?.getTombstones().size ?? 0) > 0,
  );
  const previousActive = activeDeviationBvh.get(renderer);
  const sourceChanged = !previousActive
    || previousActive.geometryContentVersion !== contentBefore
    || !bvhModelsCurrent(previousActive.modelsSnapshot, previousActive.pendingBeforeToken, initialState)
    || !placementSnapshotIsCurrent(previousActive.placement, initialState);
  const t0 = performance.now();
  const assertCurrent = (s: ViewerState, checkPlacement = true): void => {
    assertBvhModelsCurrent(modelsSnapshot, pendingBeforeToken, s);
    if (s.geometryContentVersion !== contentBefore) {
      throw new ModelShapesChangedError({ id: modelsSnapshot[0]?.id ?? '', name: modelsSnapshot[0]?.name ?? '' });
    }
    if (checkPlacement && !placementSnapshotIsCurrent(placement, s)) {
      throw new NativeDeviationError('deviationPanel.positionsChangedError');
    }
  };

  let preparedMeshes: MeshData[] | undefined;
  if (needsReadback) {
    const modelIds = modelsSnapshot.map((entry) => entry.id);
    preparedMeshes = await raceAbort(
      withReleasedExportGeometry(async (context) => {
        signal?.throwIfAborted();
        const current = useViewerStore.getState();
        assertCurrent(current, false);
        return collectDeviationMeshes(current, context);
      }, modelIds, undefined, { isCurrent: () => !signal?.aborted }),
      signal,
    );
    signal?.throwIfAborted();
    assertCurrent(useViewerStore.getState());
  } else if (hasDeletedEntities) {
    preparedMeshes = collectDeviationMeshes(initialState, { prepared: null });
  }
  signal?.throwIfAborted();

  const runAdmitted = async (): Promise<NativeDeviationOutput> => {
    assertCurrent(useViewerStore.getState());

    const meshesToUpload = preparedMeshes;
    preparedMeshes = undefined;
    noteDeviationWrite(renderer);
    const result = meshesToUpload !== undefined
      ? await renderer.computeDeviations({ maxRange: clipRange, meshes: meshesToUpload, forceRebuild: sourceChanged })
      : await renderer.computeDeviations({ maxRange: clipRange, forceRebuild: sourceChanged });

    const postDispatch = useViewerStore.getState();
    assertCurrent(postDispatch);
    if (result.bvhTriangles === 0 || result.pointsProcessed === 0) {
      if (previousActive) invalidateOwnedRun(renderer, previousActive.revision, postDispatch);
      throw new NativeDeviationError(result.bvhTriangles === 0 ? 'deviationPanel.noMeshError' : 'deviationPanel.noPointsError');
    }

    postDispatch.bumpPointCloudDeviationRevision();
    postDispatch.setPointCloudDeviationComputed(true);
    if (postDispatch.pointCloudDeviationHalfRange === 0.05 && result.suggestedHalfRange !== 0.05) {
      postDispatch.setPointCloudDeviationHalfRange(result.suggestedHalfRange);
    }
    postDispatch.setPointCloudColorMode('deviation');
    const revision = useViewerStore.getState().pointCloudDeviationRevision;
    activeDeviationBvh.set(renderer, {
      modelsSnapshot,
      pendingBeforeToken,
      placement,
      geometryContentVersion: contentBefore,
      revision,
    });
    // Publish the admitted run before awaiting readback: native COPC can replace
    // it during this await, and the UI needs this revision to queue its refresh.
    onComputed?.({ result, revision, durationMs: performance.now() - t0, stamp });
    let read: DeviationRead;
    try { read = await renderer.readDeviationDistances(); }
    catch (error) { throw new NativeDeviationReadError(revision, error); }
    const after = useViewerStore.getState();
    if (after.pointCloudDeviationRevision !== revision) throw new NativeDeviationReadError(revision, new Error('The native deviation run was superseded.'));
    if (!bvhModelsCurrent(modelsSnapshot, pendingBeforeToken, after) || after.geometryContentVersion !== contentBefore) {
      invalidateOwnedRun(renderer, revision, after);
      throw new ModelShapesChangedError({ id: modelsSnapshot[0]?.id ?? '', name: modelsSnapshot[0]?.name ?? '' });
    }
    if (!placementSnapshotIsCurrent(placement, after) || !after.pointCloudDeviationComputed) {
      invalidateOwnedRun(renderer, revision, after);
      throw new NativeDeviationError('deviationPanel.positionsChangedError');
    }
    return { result, read, revision, durationMs: performance.now() - t0, stamp, placement };
  };

  return options?.admit ? options.admit(runAdmitted) : (runAdmitted() as Promise<R>);
}

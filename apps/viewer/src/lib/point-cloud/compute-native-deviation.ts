/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { CoordinateInfo, GeometryResult, MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { resolve } from '@/i18n/registry';
import {
  keepsFlatMeshesStored,
  ModelShapesChangedError,
  ModelShapesUnreadableError,
  shapeEdits,
  shapesEditedSince,
  type ShapeEdits,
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

export class NativeDeviationError extends Error {
  constructor(readonly key: 'deviationPanel.positionsChangedError' | 'deviationPanel.noPointsError' | 'deviationPanel.noMeshError') { super(resolve(key)); }
}
export class NativeDeviationReadError extends Error {
  constructor(readonly revision: number, cause: unknown) { super(cause instanceof Error ? cause.message : String(cause), { cause }); }
}

interface BvhModelSnapshot {
  id: string;
  name: string;
  ifcDataStore: unknown;
  geometryResult: GeometryResult;
  meshCount: number;
  coordinateInfo: CoordinateInfo | undefined;
  edits: ShapeEdits;
}

interface ActiveDeviationBvh {
  readonly modelsSnapshot: readonly BvhModelSnapshot[];
  readonly pendingBefore: ViewerState['pendingMeshTranslations'];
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
    list.push({
      id: model.id,
      name: model.name,
      ifcDataStore: model.ifcDataStore,
      geometryResult: model.geometryResult,
      meshCount: model.geometryResult.meshes.length,
      coordinateInfo: model.geometryResult.coordinateInfo,
      edits: shapeEdits(state, model.id),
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
  pendingBefore: ViewerState['pendingMeshTranslations'],
  state: ViewerState,
): boolean {
  if (state.pendingMeshTranslations !== pendingBefore) return false;
  let modelCount = 0;
  for (const model of state.models.values()) {
    if (model.geometryResult) modelCount++;
  }
  if (modelCount !== snapshot.length) return false;
  for (const entry of snapshot) {
    const live = state.models.get(entry.id);
    if (!live || live.ifcDataStore !== entry.ifcDataStore
      || live.geometryResult !== entry.geometryResult
      || live.geometryResult.meshes.length !== entry.meshCount
      || live.geometryResult.coordinateInfo !== entry.coordinateInfo
      || shapesEditedSince(entry.edits, state, entry.id)) {
      return false;
    }
  }
  return true;
}

function assertBvhModelsCurrent(
  snapshot: readonly BvhModelSnapshot[],
  pendingBefore: ViewerState['pendingMeshTranslations'],
  state: ViewerState,
): void {
  if (!bvhModelsCurrent(snapshot, pendingBefore, state)) {
    throw new ModelShapesChangedError({ id: snapshot[0]?.id ?? '', name: snapshot[0]?.name ?? '' });
  }
}

function activeBvhMatchesState(active: ActiveDeviationBvh, state: ViewerState): boolean {
  return state.pointCloudDeviationComputed
    && state.pointCloudDeviationRevision === active.revision
    && state.geometryContentVersion === active.geometryContentVersion
    && bvhModelsCurrent(active.modelsSnapshot, active.pendingBefore, state)
    && placementSnapshotIsCurrent(active.placement, state);
}

function invalidateOwnedRun(renderer: object, revision: number, state: ViewerState): void {
  if (state.pointCloudDeviationRevision !== revision) return;
  if (activeDeviationBvh.get(renderer)?.revision === revision) activeDeviationBvh.delete(renderer);
  state.setPointCloudDeviationComputed(false);
  if (state.pointCloudColorMode === 'deviation') state.setPointCloudColorMode('rgb');
}

function collectDeviationMeshes(state: ViewerState, context: ReleasedExportContext): MeshData[] {
  const meshes: MeshData[] = [];
  for (const model of state.models.values()) {
    if (!model.geometryResult) continue;
    if (model.geometryResult.meshes.length === 0 && !keepsFlatMeshesStored(model) && (model.maxExpressId ?? 0) === 0) continue;
    const range = instancedModelRangeOf(model.id, state.models);
    const complete = withInstancedMeshes(model.geometryResult, range, context);
    for (const mesh of complete.meshes) meshes.push(mesh);
  }
  return meshes;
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
  if (storedSceneRead()) return false;
  const before = useViewerStore.getState();
  if (!before.pointCloudDeviationComputed) return false;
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
 * GPU work cannot be cancelled after dispatch. Callers must authorize before admission.
 */
export async function computeNativeDeviation(
  renderer: DeviationRenderer,
  clipRange: number,
  onComputed?: (stage: { result: DeviationResult; revision: number; durationMs: number; stamp: AnalysisStamp }) => void,
): Promise<{ result: DeviationResult; read: DeviationRead; revision: number; durationMs: number; stamp: AnalysisStamp; placement: DeviationPlacement }> {
  if (storedSceneRead()) await awaitStoredSceneRead();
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
  const pendingBefore = initialState.pendingMeshTranslations;
  const contentBefore = initialState.geometryContentVersion;
  const hasStoredModels = [...initialState.models.values()].some(keepsFlatMeshesStored);
  const needsReadback = hasStoredModels || geometryReleased();
  const previousActive = activeDeviationBvh.get(renderer);
  const sourceChanged = !previousActive
    || previousActive.geometryContentVersion !== contentBefore
    || !bvhModelsCurrent(previousActive.modelsSnapshot, previousActive.pendingBefore, initialState)
    || !placementSnapshotIsCurrent(previousActive.placement, initialState);
  const t0 = performance.now();

  let result: DeviationResult;
  if (needsReadback) {
    const modelIds = modelsSnapshot.map((entry) => entry.id);
    result = await withReleasedExportGeometry(async (context) => {
      const current = useViewerStore.getState();
      assertBvhModelsCurrent(modelsSnapshot, pendingBefore, current);
      if (current.geometryContentVersion !== contentBefore) throw new ModelShapesChangedError({ id: modelsSnapshot[0]?.id ?? '', name: modelsSnapshot[0]?.name ?? '' });
      const meshes = collectDeviationMeshes(current, context);
      noteDeviationWrite(renderer);
      return renderer.computeDeviations({ maxRange: clipRange, meshes, forceRebuild: sourceChanged });
    }, modelIds);
    const postRead = useViewerStore.getState();
    assertBvhModelsCurrent(modelsSnapshot, pendingBefore, postRead);
    if (postRead.geometryContentVersion !== contentBefore) throw new ModelShapesChangedError({ id: modelsSnapshot[0]?.id ?? '', name: modelsSnapshot[0]?.name ?? '' });
  } else {
    noteDeviationWrite(renderer);
    result = await renderer.computeDeviations({ maxRange: clipRange, forceRebuild: sourceChanged });
    const postDispatch = useViewerStore.getState();
    if (postDispatch.geometryContentVersion !== contentBefore) throw new ModelShapesChangedError({ id: modelsSnapshot[0]?.id ?? '', name: modelsSnapshot[0]?.name ?? '' });
  }
  if (!placementSnapshotIsCurrent(placement, useViewerStore.getState())) throw new NativeDeviationError('deviationPanel.positionsChangedError');
  if (result.bvhTriangles === 0) throw new NativeDeviationError('deviationPanel.noMeshError');
  if (result.pointsProcessed === 0) throw new NativeDeviationError('deviationPanel.noPointsError');
  const state = useViewerStore.getState();
  state.bumpPointCloudDeviationRevision();
  state.setPointCloudDeviationComputed(true);
  if (state.pointCloudDeviationHalfRange === 0.05 && result.suggestedHalfRange !== 0.05) state.setPointCloudDeviationHalfRange(result.suggestedHalfRange);
  state.setPointCloudColorMode('deviation');
  const revision = useViewerStore.getState().pointCloudDeviationRevision;
  activeDeviationBvh.set(renderer, {
    modelsSnapshot,
    pendingBefore,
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
  if (!bvhModelsCurrent(modelsSnapshot, pendingBefore, after) || after.geometryContentVersion !== contentBefore) {
    invalidateOwnedRun(renderer, revision, after);
    throw new ModelShapesChangedError({ id: modelsSnapshot[0]?.id ?? '', name: modelsSnapshot[0]?.name ?? '' });
  }
  if (!placementSnapshotIsCurrent(placement, after) || !after.pointCloudDeviationComputed) {
    invalidateOwnedRun(renderer, revision, after);
    throw new NativeDeviationError('deviationPanel.positionsChangedError');
  }
  return { result, read, revision, durationMs: performance.now() - t0, stamp, placement };
}

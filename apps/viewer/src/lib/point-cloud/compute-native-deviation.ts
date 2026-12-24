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
import { placementSnapshot, placementSnapshotIsCurrent } from '../model-placement/placement-snapshot';
import { noteDeviationWrite } from '../model-placement/preview-analysis';

type DeviationResult = Awaited<ReturnType<Renderer['computeDeviations']>>;
type DeviationRead = Awaited<ReturnType<Renderer['readDeviationDistances']>>;

export class NativeDeviationError extends Error {
  constructor(readonly key: 'deviationPanel.positionsChangedError' | 'deviationPanel.noPointsError' | 'deviationPanel.noMeshError') { super(resolve(key)); }
}
export class NativeDeviationReadError extends Error {
  constructor(readonly revision: number, cause: unknown) { super(cause instanceof Error ? cause.message : String(cause), { cause }); }
}

interface VisibleModelSnapshot {
  id: string;
  name: string;
  ifcDataStore: unknown;
  geometryResult: GeometryResult;
  meshCount: number;
  coordinateInfo: CoordinateInfo | undefined;
  edits: ShapeEdits;
}

function captureVisibleModels(state: ViewerState): VisibleModelSnapshot[] {
  const list: VisibleModelSnapshot[] = [];
  for (const model of state.models.values()) {
    if (model.visible === false || !model.geometryResult) continue;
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

function assertVisibleModelsCurrent(
  snapshot: readonly VisibleModelSnapshot[],
  pendingBefore: ViewerState['pendingMeshTranslations'],
  state: ViewerState,
): void {
  if (state.pendingMeshTranslations !== pendingBefore) {
    throw new ModelShapesChangedError({ name: snapshot[0]?.name ?? '' });
  }
  let visibleCount = 0;
  for (const model of state.models.values()) {
    if (model.visible !== false && model.geometryResult) visibleCount++;
  }
  if (visibleCount !== snapshot.length) {
    throw new ModelShapesChangedError({ name: snapshot[0]?.name ?? '' });
  }
  for (const entry of snapshot) {
    const live = state.models.get(entry.id);
    if (!live || live.visible === false || live.ifcDataStore !== entry.ifcDataStore
      || live.geometryResult !== entry.geometryResult
      || live.geometryResult.meshes.length !== entry.meshCount
      || live.geometryResult.coordinateInfo !== entry.coordinateInfo
      || shapesEditedSince(entry.edits, state, entry.id)) {
      throw new ModelShapesChangedError({ name: entry.name });
    }
  }
}

function collectVisibleDeviationMeshes(state: ViewerState, context: ReleasedExportContext): MeshData[] {
  const meshes: MeshData[] = [];
  for (const model of state.models.values()) {
    if (model.visible === false || !model.geometryResult) continue;
    if (model.geometryResult.meshes.length === 0 && !keepsFlatMeshesStored(model) && (model.maxExpressId ?? 0) === 0) continue;
    const range = instancedModelRangeOf(model.id, state.models);
    const complete = withInstancedMeshes(model.geometryResult, range, context);
    for (const mesh of complete.meshes) meshes.push(mesh);
  }
  return meshes;
}

/** One admitted GPU dispatch and readback; the UI and operation await this exact native path.
 * GPU work cannot be cancelled after dispatch. Callers must authorize before admission.
 */
export async function computeNativeDeviation(
  renderer: Pick<Renderer, 'computeDeviations' | 'readDeviationDistances'>,
  clipRange: number,
  onComputed?: (stage: { result: DeviationResult; revision: number; durationMs: number }) => void,
): Promise<{ result: DeviationResult; read: DeviationRead; revision: number; durationMs: number }> {
  const initialState = useViewerStore.getState();
  for (const model of initialState.models.values()) {
    if (model.visible === false) continue;
    if (instancedPartMissing(model.id)) throw new ModelShapesUnreadableError(model);
    if (keepsFlatMeshesStored(model) && storedShapesDisplaced(initialState, model)) {
      throw new ModelShapesUnreadableError(model, undefined, 'modelLoad.shapesDisplaced');
    }
  }
  const placement = placementSnapshot(initialState);
  const hasStoredModels = [...initialState.models.values()].some(keepsFlatMeshesStored);
  const needsReadback = hasStoredModels || geometryReleased();
  const visibleSnapshot = needsReadback ? captureVisibleModels(initialState) : null;
  const pendingBefore = initialState.pendingMeshTranslations;
  const t0 = performance.now();

  let result: DeviationResult;
  if (needsReadback && visibleSnapshot) {
    const visibleIds = visibleSnapshot.map((entry) => entry.id);
    result = await withReleasedExportGeometry(async (context) => {
      const current = useViewerStore.getState();
      assertVisibleModelsCurrent(visibleSnapshot, pendingBefore, current);
      const meshes = collectVisibleDeviationMeshes(current, context);
      noteDeviationWrite(renderer);
      return renderer.computeDeviations({ maxRange: clipRange, meshes });
    }, visibleIds);
    assertVisibleModelsCurrent(visibleSnapshot, pendingBefore, useViewerStore.getState());
  } else {
    noteDeviationWrite(renderer);
    result = await renderer.computeDeviations({ maxRange: clipRange });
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
  // Publish the admitted run before awaiting readback: native COPC can replace
  // it during this await, and the UI needs this revision to queue its refresh.
  onComputed?.({ result, revision, durationMs: performance.now() - t0 });
  let read: DeviationRead;
  try { read = await renderer.readDeviationDistances(); }
  catch (error) { throw new NativeDeviationReadError(revision, error); }
  const after = useViewerStore.getState();
  if (after.pointCloudDeviationRevision !== revision) throw new NativeDeviationReadError(revision, new Error('The native deviation run was superseded.'));
  if (visibleSnapshot) assertVisibleModelsCurrent(visibleSnapshot, pendingBefore, after);
  if (!placementSnapshotIsCurrent(placement, after) || !after.pointCloudDeviationComputed) throw new NativeDeviationError('deviationPanel.positionsChangedError');
  return { result, read, revision, durationMs: performance.now() - t0 };
}

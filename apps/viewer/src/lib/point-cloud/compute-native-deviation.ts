/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer/core';
import { resolve } from '@/i18n/registry';
import { wasHydratedFromStored } from '@/lib/geometry-backing/hydrate-stored-model';
import {
  keepsFlatMeshesStored,
  ModelShapesChangedError,
  ModelShapesUnreadableError,
} from '@/lib/geometry-backing/stored-flat-meshes';
import { geometryAwaitingDraw } from '@/lib/geometry-backing/drawn-geometry-version';
import { storedModelChangesSettled } from '@/lib/geometry-backing/stored-model-residency';
import { awaitStoredSceneRead, storedSceneRead } from '@/lib/geometry-backing/stored-scene-read';
import { storedShapesDisplaced } from '@/lib/geometry-backing/stored-shapes-frame';
import { useViewerStore, type ViewerState } from '@/store';
import { instancedPartMissing } from '@/store/instancedShardQueue';
import {
  geometryReleased,
  withReleasedExportGeometry,
} from '@/utils/instancedExport';
import { captureAnalysisStamp, type AnalysisStamp } from '@/hooks/useAnalysisStaleness';
import { placementSnapshot, placementSnapshotIsCurrent } from '../model-placement/placement-snapshot';
import { noteDeviationWrite } from '../model-placement/preview-analysis';
import {
  activeBvhMatchesState,
  activeDeviationBvh,
  activeDeviationDispatch,
  assertBvhModelsCurrent,
  beginDeviationDispatch,
  bvhModelsCurrent,
  captureBvhModels,
  collectDeviationMeshes,
  deviationOwners,
  identityToken,
  invalidateOwnedRun,
  isLatestDeviationDispatch,
  raceAbort,
} from './deviation-bvh-state';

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

function awaitDispatchOrExit(dispatch: Promise<void>): Promise<boolean> {
  // Exit early only when no geometry owners remain (model closed). A temporary
  // dip in `pointCloudDeviationComputed` (e.g. cancelled reposition preview
  // drag while Recompute runs) must keep waiting so pending tiles still refresh.
  const shouldExit = (s: ViewerState) => deviationOwners(s).length === 0;
  if (shouldExit(useViewerStore.getState())) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const done = (exited: boolean) => {
      if (settled) return;
      settled = true;
      unsub();
      resolve(exited);
    };
    const unsub = useViewerStore.subscribe((s) => {
      if (shouldExit(s)) done(true);
    });
    if (shouldExit(useViewerStore.getState())) { done(true); return; }
    void dispatch.then(() => done(false));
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
  while (storedSceneRead() || activeDeviationDispatch(renderer)) {
    if (storedSceneRead()) {
      try { await awaitStoredSceneRead(); } catch { /* swallow-ok: re-check live state after withdrawal */ }
      continue;
    }
    const dispatch = activeDeviationDispatch(renderer);
    if (dispatch && await awaitDispatchOrExit(dispatch)) {
      const live = useViewerStore.getState();
      const active = activeDeviationBvh.get(renderer);
      if (active && !activeBvhMatchesState(renderer, active, live)) invalidateOwnedRun(renderer, active.revision, live);
      else activeDeviationBvh.delete(renderer);
      return false;
    }
  }
  const before = useViewerStore.getState();
  if (!before.pointCloudDeviationComputed) {
    activeDeviationBvh.delete(renderer);
    return false;
  }
  const active = activeDeviationBvh.get(renderer);
  if (active) {
    if (!activeBvhMatchesState(renderer, active, before)) {
      invalidateOwnedRun(renderer, active.revision, before);
      return false;
    }
    await renderer.computeDeviations({ maxRange, reuseBvh: true });
    const after = useViewerStore.getState();
    if (activeDeviationBvh.get(renderer) !== active || !activeBvhMatchesState(renderer, active, after)) {
      if (activeDeviationBvh.get(renderer) === active && !activeDeviationDispatch(renderer)) {
        invalidateOwnedRun(renderer, active.revision, after);
      }
      return false;
    }
    after.bumpPointCloudDeviationRevision();
    active.revision = useViewerStore.getState().pointCloudDeviationRevision;
    return true;
  }
  // No recorded BVH snapshot (e.g. direct unit harness without computeNativeDeviation):
  // never blindly reuse an unvalidated BVH when stored or released models exist.
  const hasStoredOrReleased = deviationOwners(before).some(keepsFlatMeshesStored) || geometryReleased();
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
  // Before anything is fixed: a reopened model that is being turned is compared where it will stand (#14787).
  const turning = storedModelChangesSettled(undefined, signal);
  if (turning) (await turning)();
  signal?.throwIfAborted();
  const initialState = useViewerStore.getState();
  const stamp = captureAnalysisStamp(true);
  const owners = deviationOwners(initialState);
  for (const owner of owners) {
    if (instancedPartMissing(owner.id)) throw new ModelShapesUnreadableError(owner);
    if (keepsFlatMeshesStored(owner) && storedShapesDisplaced(initialState, owner)) {
      throw new ModelShapesUnreadableError(owner, undefined, 'modelLoad.shapesDisplaced');
    }
  }
  const placement = placementSnapshot(initialState);
  const modelsSnapshot = captureBvhModels(initialState);
  const pendingBeforeToken = identityToken(initialState.pendingMeshTranslations);
  const contentBefore = initialState.geometryContentVersion;
  const hasStoredModels = owners.some(keepsFlatMeshesStored);
  // Shapes that came in from a stored copy, or were turned in this wait, reach the scene only with its next frame. Nothing
  // tells when that has happened, so they are always taken from the store (#14787).
  const sceneMayLag = turning !== undefined || owners.some(({ ifcDataStore }) => wasHydratedFromStored(ifcDataStore));
  const needsReadback = hasStoredModels || sceneMayLag || geometryReleased();
  const hasDeletedEntities = owners.some(
    (owner) => (initialState.getMutationView(owner.id)?.getTombstones().size ?? 0) > 0,
  );
  const previousActive = activeDeviationBvh.get(renderer);
  const previousRevision = previousActive?.revision ?? initialState.pointCloudDeviationRevision;
  const sourceChanged = !previousActive
    || !activeBvhMatchesState(renderer, previousActive, initialState);
  const t0 = performance.now();
  const invalidateStalePrevious = (s: ViewerState): void => {
    if (activeDeviationDispatch(renderer)) return;
    if (previousActive && !activeBvhMatchesState(renderer, previousActive, s)) {
      invalidateOwnedRun(renderer, previousActive.revision, s);
    }
  };
  const invalidateAfterDispatch = (s: ViewerState, myDispatchSeq: number): void => {
    if (!isLatestDeviationDispatch(renderer, myDispatchSeq)) return;
    const currentActive = activeDeviationBvh.get(renderer);
    const ownedRevision = currentActive && currentActive.dispatchSeq < myDispatchSeq
      ? currentActive.revision
      : (previousActive?.revision ?? previousRevision);
    invalidateOwnedRun(renderer, ownedRevision, s);
  };
  const assertCurrent = (s: ViewerState, checkPlacement = true, dispatchedSeq?: number): void => {
    try {
      if (dispatchedSeq !== undefined && !isLatestDeviationDispatch(renderer, dispatchedSeq)) {
        throw new ModelShapesChangedError({ id: modelsSnapshot[0]?.id ?? '', name: modelsSnapshot[0]?.name ?? '' });
      }
      assertBvhModelsCurrent(modelsSnapshot, pendingBeforeToken, s);
      if (s.geometryContentVersion !== contentBefore) {
        throw new ModelShapesChangedError({ id: modelsSnapshot[0]?.id ?? '', name: modelsSnapshot[0]?.name ?? '' });
      }
      if (checkPlacement && !placementSnapshotIsCurrent(placement, s)) {
        throw new NativeDeviationError('deviationPanel.positionsChangedError');
      }
    } catch (err) {
      if (dispatchedSeq !== undefined) invalidateAfterDispatch(s, dispatchedSeq);
      else invalidateStalePrevious(s);
      throw err;
    }
  };

  let preparedMeshes: MeshData[] | undefined;
  if (needsReadback) {
    const modelIds = initialState.models.size > 0 ? modelsSnapshot.map((entry) => entry.id) : undefined;
    try {
      preparedMeshes = await raceAbort(
        withReleasedExportGeometry(async (context) => {
          signal?.throwIfAborted();
          const current = useViewerStore.getState();
          assertCurrent(current, false);
          return collectDeviationMeshes(current, context);
        }, modelIds, undefined, { isCurrent: () => !signal?.aborted }),
        signal,
      );
    } catch (err) {
      invalidateStalePrevious(useViewerStore.getState());
      throw err;
    }
    signal?.throwIfAborted();
    assertCurrent(useViewerStore.getState());
  } else if (hasDeletedEntities || geometryAwaitingDraw(renderer, contentBefore)) {
    // A resident model can already be turned while the scene still has its old flat meshes (#15335).
    preparedMeshes = collectDeviationMeshes(initialState, { prepared: null });
  }
  signal?.throwIfAborted();

  const runAdmitted = async (): Promise<NativeDeviationOutput> => {
    assertCurrent(useViewerStore.getState());

    const { seq: myDispatchSeq, finish: finishDispatch } = beginDeviationDispatch(renderer);
    try {
      const meshesToUpload = preparedMeshes;
      preparedMeshes = undefined;
      noteDeviationWrite(renderer);
      let result: DeviationResult;
      try {
        result = meshesToUpload !== undefined
          ? await renderer.computeDeviations({ maxRange: clipRange, meshes: meshesToUpload, forceRebuild: sourceChanged })
          : await renderer.computeDeviations({ maxRange: clipRange, forceRebuild: sourceChanged });
      } catch (err) {
        invalidateAfterDispatch(useViewerStore.getState(), myDispatchSeq);
        throw err;
      }

      const postDispatch = useViewerStore.getState();
      assertCurrent(postDispatch, true, myDispatchSeq);
      if (result.bvhTriangles === 0 || result.pointsProcessed === 0) {
        invalidateAfterDispatch(postDispatch, myDispatchSeq);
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
        dispatchSeq: myDispatchSeq,
        revision,
      });
      // Publish the admitted run before awaiting readback: native COPC can replace
      // it during this await, and the UI needs this revision to queue its refresh.
      onComputed?.({ result, revision, durationMs: performance.now() - t0, stamp });
      let read: DeviationRead;
      try { read = await renderer.readDeviationDistances(); }
      catch (error) { throw new NativeDeviationReadError(revision, error); }
      const after = useViewerStore.getState();
      if (after.pointCloudDeviationRevision !== revision || !isLatestDeviationDispatch(renderer, myDispatchSeq)) {
        throw new NativeDeviationReadError(revision, new Error('The native deviation run was superseded.'));
      }
      if (!bvhModelsCurrent(modelsSnapshot, pendingBeforeToken, after) || after.geometryContentVersion !== contentBefore) {
        invalidateOwnedRun(renderer, revision, after);
        throw new ModelShapesChangedError({ id: modelsSnapshot[0]?.id ?? '', name: modelsSnapshot[0]?.name ?? '' });
      }
      if (!placementSnapshotIsCurrent(placement, after) || !after.pointCloudDeviationComputed) {
        invalidateOwnedRun(renderer, revision, after);
        throw new NativeDeviationError('deviationPanel.positionsChangedError');
      }
      return { result, read, revision, durationMs: performance.now() - t0, stamp, placement };
    } finally {
      finishDispatch();
    }
  };

  return options?.admit ? options.admit(runAdmitted) : (runAdmitted() as Promise<R>);
}

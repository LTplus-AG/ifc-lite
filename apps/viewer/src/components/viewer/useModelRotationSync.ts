/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { Renderer } from '@ifc-lite/renderer';
import { useViewerStore, type ViewerState, type FederatedModel } from '@/store';
import { publishPlacementBounds } from '@/lib/model-placement/bounds-revision';
import { displayedTranslation, placementFor } from '@/lib/model-placement/state';
import { toRenderTranslation } from '@/lib/model-placement/translation';
import { equalRotation, ZERO_ROTATION } from '@/lib/model-placement/rotation';
import { modelRotationBaker, type RotationTarget } from '@/lib/model-placement/rotation-bake';
import { dropMovesOfClosedModels, holdElementMoves, releaseElementMoves } from '@/lib/model-placement/move-element';
import { settleQueuedMoves, turnQueuedMoves } from '@/lib/model-placement/settle-moves';
import { instanceTurnsOwed, oweInstanceTurns, payInstanceTurns, placeInstances, turnInstances } from '@/lib/model-placement/instance-turns';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { invalidateSpatialIndex } from '@/utils/loadingUtils';
import { sceneLevelY } from '@/lib/level-state';
import { liftArrivals } from './lift-arrivals';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { syncInstanceFrames } from '@/lib/geo/instance-alignment';

/**
 * Make each model's geometry agree with the heading its placement declares.
 *
 * The bake rewrites vertices, so afterwards it takes the SAME two steps a
 * federation re-align takes for the same reason: bump the geometry content
 * version, or the GPU keeps serving the old vertex buffers and the model does
 * not visibly turn; and rebuild the per-model spatial index, a BVH of
 * world-space mesh bounds that otherwise keeps describing the previous heading
 * for `queryByBounds` / `raycast` / `queryFrustum` (#2013).
 */
let reconciling = false;
/** Whether the shapes are being turned right now. That writes to the store as well, and it can still fail and be taken back. */
export const isTurningModels = (): boolean => reconciling;
/** Depth of {@link withModelRotationsUnbaked} passes in flight. */
let suspended = 0;

/**
 * Push every model's DECLARED heading to the renderer's GPU-instanced
 * occurrence transforms (`Renderer.setModelRotation`, #4890) — the instanced
 * counterpart to the flat-mesh bake this module already does. The pivot is
 * converted into the SAME render frame the bake's vertices and
 * `applyModelRotation`'s pivot are in (`toRenderTranslation`), not the
 * absolute box frame `EntityWorldAabb` uses, so the two halves of one
 * rotation agree on where the axis sits.
 *
 * A model with no GPU-instanced templates is unaffected: `setModelRotation`
 * only ever rewrites instance transforms the renderer already owns.
 *
 * `previous`, when given, skips a model whose DECLARED rotation has not
 * changed since it — `Scene.setModelRotation` already no-ops on an unchanged
 * yaw, but every placement-state update (including a translation-only one)
 * otherwise still walks every model and calls it, which without this is one
 * `Renderer.setModelRotation` call — and, before that call started skipping
 * its own invalidation on a no-op, one cache clear — per model per edit.
 * Omitted on the INITIAL sync (mount, or the reapply after
 * `withModelRotationsUnbaked`), where there is no prior state to compare
 * against and every heading must be (re-)pushed regardless.
 */
export function syncModelRotationsToRenderer(
  renderer: Renderer, state: ViewerState, indices: ReadonlyMap<string, number>, previous?: ViewerState,
): void {
  const all = instanceTurnsOwed();
  if (all) previous = undefined; // a heading may be missing, whether it changed or not (#14787)
  payInstanceTurns(() => {
    // The frame comes first: a heading turns the model where the alignment put it (#14862).
    if (state.models !== previous?.models) syncInstanceFrames(renderer, state.models, indices);
    for (const modelId of state.models.keys()) {
      const index = indices.get(modelId);
      if (index === undefined) continue;
      if (all) drawModelOffset(renderer, state, modelId, index); // one may be missing too: the pass that failed came before it
      const rotation = placementFor(state.modelPlacement, modelId).rotation;
      if (previous && equalRotation(rotation, placementFor(previous.modelPlacement, modelId).rotation)) continue;
      settleQueuedMoves(modelId); // a model of repeated parts only has no vertices to rebuild, so the bake skipped it
      turnInstances(renderer, index, rotation);
      turnQueuedMoves(modelId);
    }
  });
  if (all) publishPlacementBounds();
}

/** Draw a model, and its scan, at the offset its placement declares. */
export function drawModelOffset(renderer: Renderer, state: ViewerState, modelId: string, index: number): void {
  const offset = toRenderTranslation(displayedTranslation(state.modelPlacement, modelId)), cloud = state.models.get(modelId)?.pointCloudHandleId;
  placeInstances(index, () => renderer.getScene?.()?.getModelTranslation?.(index).join(), () => renderer.setModelTranslation?.(index, offset));
  if (cloud !== undefined) renderer.setPointCloudTranslation?.({ id: cloud }, offset);
}

/** Push angle 0 (no pivot) to every known model index, clearing the renderer's
 * GPU-instanced rotation independently of the declared heading (#4890 review).
 * `withModelRotationsUnbaked` un-bakes flat vertices for the WHOLE duration of
 * a federation re-align; without this, an instanced model's occurrences would
 * stay renderer-rotated for that whole window while its flat meshes sat
 * unrotated underneath them — a visible split, and a pick landing on
 * whichever half answers first disagreeing with the other. */
function clearRendererRotations(renderer: Renderer, indices: ReadonlyMap<string, number>): void {
  oweInstanceTurns();
  for (const index of indices.values()) turnInstances(renderer, index, ZERO_ROTATION);
}

export function reconcileModelRotations(state: ViewerState, previous?: ViewerState): string[] {
  dropMovesOfClosedModels(state.models); // at once: the same id may be back before the pass ends
  // The bump below re-enters this through the subscription. The second pass
  // would find nothing to do, but re-entering a geometry rewrite is not a thing
  // to leave to luck.
  if (reconciling || suspended > 0) return [];
  reconciling = true;
  try {
    return modelRotationBaker.atomically(() => bake(state, previous)); // the vertices and the repeated shapes turn together, or not at all
  } catch (error) {
    oweInstanceTurns(); // whoever listens to the store after this did not hear of the change
    throw error;
  } finally {
    reconciling = false;
  }
}

function bake(state: ViewerState, previous?: ViewerState): string[] {
  const targets = new Map<string, RotationTarget>();
  for (const [modelId, model] of state.models) {
    targets.set(modelId, { geometry: (model as FederatedModel).geometryResult, rotation: placementFor(state.modelPlacement, modelId).rotation });
  }
  const moved = modelRotationBaker.reconcile(targets, settleQueuedMoves);
  // Instanced occurrences never pass through `modelRotationBaker` — they have
  // no vertices to bake — so the renderer's own transforms are pushed
  // separately, every pass, BEFORE the content-version bump. The placement
  // index sync then sees the renderer's new heading (#4890).
  const renderer = getGlobalRenderer();
  if (renderer) syncModelRotationsToRenderer(renderer, state, modelIndices(state.models), previous);
  if (moved.length === 0) return moved;
  // The bake puts arrays back that may hold an older storey lift. Only what is drawn is lifted on its upload (#14952).
  const level = sceneLevelY(state);
  for (const modelId of moved) liftArrivals(state.models.get(modelId)?.geometryResult?.meshes ?? [], level);
  state.bumpGeometryContentVersion(true);
  const next = useViewerStore.getState();
  for (const modelId of moved) {
    const model = next.models.get(modelId) as FederatedModel | undefined;
    if (model?.ifcDataStore && model.geometryResult) {
      // Withdraw the old index now: the rebuild is asynchronous, and until it
      // lands a raycast would be answered from the previous heading's boxes.
      invalidateSpatialIndex(model.ifcDataStore);
    }
  }
  return moved;
}

/**
 * Run an operation that rewrites model vertices in place — a federation
 * re-align — with every model un-rotated for its WHOLE duration, then re-apply
 * the declared headings once on top of what it produced.
 *
 * Un-baking at the start is not enough on its own: the operation's own store
 * writes (`updateModel` per model) fire the subscription, and a reconcile in the
 * middle would re-rotate models the operation has not reached yet — which it
 * would then snapshot as their "pre-alignment" state, baking a heading into the
 * snapshot that the next re-align restores and rotates again.
 *
 * Elements moved meanwhile are shown at the end, on the finished geometry.
 */
export async function withModelRotationsUnbaked<T>(run: () => Promise<T>): Promise<T> {
  suspended += 1;
  holdElementMoves();
  try {
    const state = useViewerStore.getState();
    for (const modelId of state.models.keys()) settleQueuedMoves(modelId);
    const unbaked = modelRotationBaker.unbake((modelId) => (state.models.get(modelId) as FederatedModel | undefined)?.geometryResult);
    // Flat vertices are un-baked above for the whole re-align; clear the
    // renderer's instanced-occurrence rotation too, or an instanced model
    // stays turned there while its flat meshes sit unrotated underneath —
    // `reconcileModelRotations` below (on the way out) is what reapplies both
    // halves together once the operation has finished writing.
    const renderer = getGlobalRenderer();
    if (renderer) clearRendererRotations(renderer, modelIndices(state.models));
    for (const modelId of state.models.keys()) turnQueuedMoves(modelId, false);
    // A stored copy that is being written would get these vertices under the old heading (#14908): it starts again.
    if (unbaked.length > 0) state.bumpGeometryContentVersion(true);
    return await run();
  } finally {
    suspended -= 1;
    // Once, after the operation has written everything, so the headings land
    // on its final geometry. Also on a throw: the models must not be left
    // un-rotated under a placement that still declares a heading.
    if (suspended === 0) {
      try {
        reconcileModelRotations(useViewerStore.getState());
      } finally {
        releaseElementMoves(useViewerStore.getState);
        for (const modelId of useViewerStore.getState().models.keys()) settleQueuedMoves(modelId); // the caller has the scene built anew
      }
    }
  }
}

/** Keep geometry in step with declared headings on every store change that can
 * move either. Returns the unsubscribe. Synchronous, like the placement sync, so
 * a pick cannot observe the committed heading before the geometry carries it. */
export function subscribeModelRotationSync(): () => void {
  reconcileModelRotations(useViewerStore.getState());
  return useViewerStore.subscribe((state, previous) => {
    // Not on `geometryContentVersion`: a bump alone moves no model and no
    // heading, and every geometry replacement also republishes `models`.
    if (state.modelPlacement !== previous.modelPlacement || state.models !== previous.models) {
      reconcileModelRotations(state, previous);
    }
  });
}

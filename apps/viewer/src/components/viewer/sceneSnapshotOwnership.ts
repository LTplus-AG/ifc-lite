/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One-shot handoff from a finished-scene snapshot to Scene sync. Adopted batches
 * were captured from the geometry this effect queued: every mesh, wrapped by
 * federation (type visibility hides ids on the GPU and no longer chooses
 * pieces, #10264). So the effect hydrates them with what it receives, and
 * geometry that changed since shows up as a mismatch, which falls back to an
 * ordinary upload.
 */

import { NOOP_LOAD_TRACE, perfCounters, type LoadTrace } from '@ifc-lite/load-trace';
import type { MutableRefObject } from 'react';
import type { Renderer, SceneContents } from '@ifc-lite/renderer';
import type { MeshData } from '@ifc-lite/geometry';
import { captureCameraFit, type Bounds, type CameraFitSnapshot } from './streamingBounds.js';
import { noteSceneGeometry } from '@/lib/released-mesh-provenance';
import { getGlobalRenderer, subscribeGlobalRenderer } from '@/lib/renderer-ref';
import { clearSnapshotTypeIndex } from './snapshot-type-index.js';
import { keepsFlatMeshesStored } from '@/lib/geometry-backing/stored-flat-meshes';
import { useViewerStore, type FederatedModel } from '@/store';

/** The framing a snapshot was finalized under. */
export interface SnapshotCameraFit {
  fitBounds: Bounds;
  sceneBounds: Bounds;
  orbitAnchorBounds: Bounds | null;
}

interface DirectSnapshotOwner {
  modelId: string;
  adoption: object;
  fit: SnapshotCameraFit;
  typeToken: object;
  registeredInStore: boolean;
  initialGen: number;
  /** The parsed file whose flat meshes the picture stands in for, once the store has it. */
  storedFor: FederatedModel['ifcDataStore'] | undefined;
  renderer: Renderer | null;
  fittedViews: WeakSet<MutableRefObject<boolean>>;
  unsubscribe: () => void;
  unsubRenderer: () => void;
}

let pending: { adoption: object; fit: SnapshotCameraFit | null; requeueShards: () => void; trace: LoadTrace; committedShards: () => void } | null = null;
let finalFitBounds: Bounds | null = null;
let modelArrivalPending = false;
let directSnapshotOwner: DirectSnapshotOwner | null = null;

/**
 * What a snapshot's bytes depend on: the renderer's policy. Its batches hold
 * every mesh, so type visibility, the Model/Types switch and the structural
 * mode apply after adoption like any toggle (#10264). The suffix keeps entries
 * written before that, whose pieces a type filter chose, from matching: they
 * stream once and are replaced.
 */
export function sceneSnapshotKey(policy: string): string {
  return `${policy}~all-meshes`;
}

/** The box the camera last framed for a load. Not readable back: the camera keeps only the pose it produced. */
export function noteFinalFitBounds(bounds: Bounds): void {
  finalFitBounds = bounds;
}

export function lastFinalFitBounds(): Bounds | null {
  return finalFitBounds;
}

/** The next new geometry to sync belongs to this adoption; `requeueShards` hands its shards to the ordinary drain if refused. */
export function setPendingSceneSnapshot(adoption: object, requeueShards: () => void = () => {}, fit: SnapshotCameraFit | null = null, trace: LoadTrace = NOOP_LOAD_TRACE,
  committedShards: () => void = () => {}): void {
  pending = { adoption, fit, requeueShards, trace, committedShards };
}

/** Apply the finished scene's bounds, retaining an already navigated view. */
export function fitCameraToSnapshot(renderer: Pick<Renderer, 'getCamera' | 'getCanvas'>, fit: SnapshotCameraFit, preserveNavigation = false): void {
  const camera = renderer.getCamera();
  if (!preserveNavigation) {
    const canvas = renderer.getCanvas();
    const shortSide = Math.min(canvas?.clientHeight ?? 0, canvas?.clientWidth ?? 0);
    camera.fitBoundsAdaptive(fit.fitBounds, { viewportShortPx: shortSide > 0 ? shortSide : undefined });
  }
  camera.setSceneBounds(fit.sceneBounds);
  camera.setOrbitAnchorBounds(fit.orbitAnchorBounds);
}

/** This adoption's load is over. A newer load's pending adoption stays. */
export function withdrawPendingSceneSnapshot(adoption: object): void {
  if (pending?.adoption === adoption) pending = null;
}

type SnapshotScene = Pick<SceneContents, 'isSceneSnapshotHydrating' | 'hydrateSceneSnapshot' | 'removeInstancedTemplatesForModel'>;

/**
 * Attach `geometry`, or fall back. A fallback's reshape runs before the model
 * registers and can drop the shards uploaded at adoption, so they move to the
 * ordinary drain, which runs after it, as on a streamed load.
 */
function settlePendingSnapshot(scene: SnapshotScene, geometry: readonly MeshData[]): boolean {
  const settling = pending;
  pending = null;
  if (!settling) return false;
  if (settling.trace.span('scene.snapshotHydrate', () => scene.hydrateSceneSnapshot(settling.adoption, geometry))) {
    settling.committedShards(); // the directly uploaded shards are now the scene's own
    noteSceneGeometry(geometry); // and this list is what it draws (the route step never sees a hydration)
    return true;
  }
  if (settling.trace.enabled) perfCounters.add('scene.snapshotHydrate.refused', 1);
  scene.removeInstancedTemplatesForModel(0);
  settling.requeueShards();
  return false;
}

/**
 * Empty geometry during an adoption: true when the adopted batches keep the
 * scene because their meshes are still decoding. Once they are published, empty
 * means every type is now hidden, so the batches must go: nothing else ends them.
 */
export function adoptedSceneOutlivesEmptyGeometry(scene: SnapshotScene): boolean {
  if (!scene.isSceneSnapshotHydrating()) return false;
  if (!pending) return true;
  settlePendingSnapshot(scene, []);
  return false;
}

/** True while a direct snapshot owns empty flat geometry. Seed each viewport's
 * fit once, so a later federated model can reset and widen those bounds. */
export function directSnapshotOutlivesEmptyGeometry(
  scene: Pick<SceneContents, 'hasDirectSnapshot'>,
  refs?: { geometryBoundsRef: MutableRefObject<Bounds>; cameraFittedRef: MutableRefObject<boolean>; finalBoundsRefittedRef: MutableRefObject<boolean> },
): boolean {
  if (!directSnapshotOwner || !scene.hasDirectSnapshot?.()) return false;
  if (refs && !directSnapshotOwner.fittedViews.has(refs.cameraFittedRef)) {
    directSnapshotOwner.fittedViews.add(refs.cameraFittedRef);
    refs.geometryBoundsRef.current = directSnapshotOwner.fit.fitBounds;
    refs.cameraFittedRef.current = true;
    refs.finalBoundsRefittedRef.current = true;
  }
  return true;
}

/** The primary direct snapshot's bounds, if its geometry is visible. */
export function visibleDirectSnapshotFit(scene: Pick<SceneContents, 'hasDirectSnapshot'>): SnapshotCameraFit | null {
  if (!directSnapshotOwner || !scene.hasDirectSnapshot?.()) return null;
  const model = useViewerStore.getState().models.get(directSnapshotOwner.modelId);
  return model?.visible === false ? null : directSnapshotOwner.fit;
}

/** Restore the surviving snapshot's fit and clipping extents after removing the rest of the federation. */
export function restoreDirectSnapshotBounds(renderer: Renderer, geometryBoundsRef: MutableRefObject<Bounds>): void {
  if (!directSnapshotOwner || !renderer.getScene().hasDirectSnapshot?.()) return;
  const { fit } = directSnapshotOwner;
  geometryBoundsRef.current = fit.fitBounds;
  noteFinalFitBounds(fit.fitBounds);
  fitCameraToSnapshot(renderer, fit, true);
}

/** True while a committed GPU-only OPFS snapshot is still owned by an active model in the store. */
export function hasActiveDirectSnapshotOwner(): boolean {
  return directSnapshotOwner !== null;
}

/**
 * Bind a committed GPU-only OPFS snapshot to its owning `modelId`: toggles GPU
 * visibility on `model.visible` changes and clears `typeToken` + GPU buffers
 * automatically on `removeModel(modelId)` or `clearAllModels()`. Once the model
 * has its meshes in memory (`stored-model-residency.ts`), the picture only stays
 * until the scene is built from them (#14787).
 */
export function registerDirectSnapshotOwner(params: {
  modelId: string;
  adoption: object;
  fit: SnapshotCameraFit;
  typeToken: object;
}): void {
  clearDirectSnapshotOwner({ keepGpu: true });
  const initialState = useViewerStore.getState();
  const existingModel = initialState.models.get(params.modelId);
  const registeredInStore = existingModel !== undefined;
  modelArrivalPending = !registeredInStore;
  finalFitBounds = params.fit.fitBounds;
  const syncHidden = (r: ReturnType<typeof getGlobalRenderer>, hidden: boolean) => {
    if (r?.getScene().setDirectSnapshotHidden?.(hidden)) r.requestRender();
  };
  const ownerRenderer = getGlobalRenderer();
  syncHidden(ownerRenderer, existingModel ? !existingModel.visible : false);
  const owner: DirectSnapshotOwner = {
    modelId: params.modelId,
    adoption: params.adoption,
    fit: params.fit,
    typeToken: params.typeToken,
    registeredInStore,
    initialGen: initialState.analysisRunGeneration,
    storedFor: undefined,
    renderer: ownerRenderer,
    fittedViews: new WeakSet(),
    unsubscribe: () => {},
    unsubRenderer: () => {},
  };
  owner.unsubRenderer = subscribeGlobalRenderer(() => {
    if (directSnapshotOwner !== owner) { owner.unsubRenderer(); return; }
    const current = getGlobalRenderer();
    if (!owner.renderer && current) {
      owner.renderer = current;
      const model = useViewerStore.getState().models.get(owner.modelId);
      syncHidden(current, model ? !model.visible : false);
      return;
    }
    if (owner.renderer && current !== owner.renderer) {
      clearDirectSnapshotOwner({ modelId: owner.modelId, keepGpu: true });
    }
  });
  owner.unsubscribe = useViewerStore.subscribe((state, prevState) => {
    if (directSnapshotOwner !== owner) { owner.unsubscribe(); return; }
    const model = state.models.get(owner.modelId);
    if (model) {
      owner.registeredInStore = true;
      const renderer = getGlobalRenderer();
      if (renderer?.getScene().setDirectSnapshotHidden?.(!model.visible)) {
        renderer.requestRender();
      }
      const store = model.ifcDataStore;
      if (keepsFlatMeshesStored(model)) owner.storedFor = store;
      else if (store && owner.storedFor === store) {
        renderer?.getScene().retireDirectSnapshot?.();
        clearDirectSnapshotOwner({ modelId: owner.modelId, keepGpu: true });
      }
    } else if (
      owner.registeredInStore
      || state.analysisRunGeneration !== owner.initialGen
      || (state.models !== prevState.models && state.models.size === 0)
    ) {
      clearDirectSnapshotOwner({ modelId: owner.modelId });
    }
  });
  directSnapshotOwner = owner;
}

/** Release direct OPFS snapshot ownership, clearing its `typeToken` and (unless `keepGpu`) GPU batches. */
export function clearDirectSnapshotOwner(options?: { modelId?: string; adoption?: object; keepGpu?: boolean }): void {
  const owner = directSnapshotOwner;
  if (!owner) return;
  if (options?.modelId !== undefined && owner.modelId !== options.modelId) return;
  if (options?.adoption !== undefined && owner.adoption !== options.adoption) return;
  directSnapshotOwner = null;
  modelArrivalPending = false;
  if (finalFitBounds === owner.fit.fitBounds) finalFitBounds = null;
  owner.unsubscribe();
  owner.unsubRenderer();
  clearSnapshotTypeIndex(owner.typeToken);
  if (!options?.keepGpu) {
    const renderer = getGlobalRenderer();
    if (renderer?.getScene().hasDirectSnapshot?.()) {
      renderer.getScene().clearDirectSnapshot?.();
      renderer.requestRender();
    }
  }
}

/**
 * The hydrated model registers after its geometry syncs. That is the snapshot's
 * own model, not one added to a federation, so it must not refit the camera:
 * no post-stream refit would follow to restore the final framing.
 */
export function takeSnapshotModelArrival(): boolean {
  const pending = modelArrivalPending;
  modelArrivalPending = false;
  return pending;
}

interface OwnershipRefs {
  lastGeometryLengthRef: MutableRefObject<number>;
  lastGeometryRef: MutableRefObject<MeshData[] | null>;
  cameraFittedRef: MutableRefObject<boolean>;
  finalBoundsRefittedRef: MutableRefObject<boolean>;
  geometryBoundsRef: MutableRefObject<Bounds>;
  cameraSnapshotRef: MutableRefObject<CameraFitSnapshot | null>;
}

/** Default fit bounds used when the viewport clears or begins fitting new geometry. */
export const DEFAULT_STREAMING_BOUNDS: Bounds = {
  min: { x: -100, y: -100, z: -100 },
  max: { x: 100, y: 100, z: 100 },
};

/** Reset fit bookkeeping for a new flat batch while preserving a direct snapshot's camera. */
export function resetFitForNewGeometry(
  renderer: Pick<Renderer, 'getCamera'>,
  refs: Pick<OwnershipRefs, 'cameraFittedRef' | 'finalBoundsRefittedRef' | 'cameraSnapshotRef' | 'geometryBoundsRef'>,
): void {
  refs.cameraFittedRef.current = false;
  refs.finalBoundsRefittedRef.current = false;
  refs.cameraSnapshotRef.current = null;
  if (!hasActiveDirectSnapshotOwner()) {
    renderer.getCamera().reset();
    refs.geometryBoundsRef.current = { ...DEFAULT_STREAMING_BOUNDS };
  }
}

/** A cold load's capture, waiting for its first piece; see {@link setPendingColdCapture}. */
interface PendingColdCapture {
  arm(renderer: Renderer): void;
  /** Another load registered before this one's geometry arrived. */
  replaced(): void;
  /**
   * The load's first sync uploads directly instead of streaming (a renderer that
   * finished starting after the stream ended, #7032): nothing is queued, so no
   * finalize could complete a capture, and none is armed.
   */
  notStreamed(): void;
}

let pendingColdCapture: PendingColdCapture | null = null;

/**
 * A cold load registers its capture here; the first sync of its geometry arms
 * it ({@link takeSceneSnapshotGeometry}, the new-file branch), before that
 * sync's reshape and before any piece is queued. Arming from the load itself
 * raced the viewport: a renderer that finished starting after the first
 * batches had already queued them, and the capture could only be skipped.
 */
export function setPendingColdCapture(next: PendingColdCapture): void {
  const previous = pendingColdCapture;
  pendingColdCapture = next;
  previous?.replaced();
}

/** Withdraw `owner` if it is still waiting; true when it was. */
export function withdrawPendingColdCapture(owner: PendingColdCapture): boolean {
  if (pendingColdCapture !== owner) return false;
  pendingColdCapture = null;
  return true;
}

/** True when `geometry` hydrated the pending snapshot; the refs then describe it as already streamed and fitted. */
export function takeSceneSnapshotGeometry(geometry: MeshData[], modelCount: number, renderer: Renderer, refs: OwnershipRefs, streaming: boolean, preserveNavigation = false): boolean {
  if (!pending && pendingColdCapture) {
    const cold = pendingColdCapture;
    pendingColdCapture = null;
    if (streaming) cold.arm(renderer);
    else cold.notStreamed();
  }
  const settling = pending;
  if (!settlePendingSnapshot(renderer.getScene(), geometry)) {
    // A fallback has no post-stream refit, so its upload would keep the sync's rough first fit.
    modelArrivalPending = settling !== null && modelCount === 0; // otherwise a superseded load's model never arrives
    if (settling?.fit) {
      const { fit } = settling;
      queueMicrotask(() => {
        fitCameraToSnapshot(renderer, fit, preserveNavigation);
        refs.geometryBoundsRef.current = fit.fitBounds;
        renderer.requestRender();
      });
    }
    return false;
  }
  modelArrivalPending = modelCount === 0;
  const camera = renderer.getCamera();
  refs.lastGeometryLengthRef.current = geometry.length;
  refs.lastGeometryRef.current = geometry;
  refs.cameraFittedRef.current = true;
  refs.finalBoundsRefittedRef.current = true;
  // Home frames what the load that wrote the snapshot framed: its fit box (type-hidden elements out), not the full scene box.
  const bounds = settling?.fit?.fitBounds ?? camera.getOrbitAnchorBounds() ?? camera.getSceneBounds();
  if (bounds) refs.geometryBoundsRef.current = bounds;
  refs.cameraSnapshotRef.current = captureCameraFit(camera);
  renderer.requestRender();
  return true;
}

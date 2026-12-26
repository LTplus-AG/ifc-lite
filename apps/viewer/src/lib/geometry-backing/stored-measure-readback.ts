/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Measurement and snapping readback for models reopened from the browser's
 * stored copy (#14770). Reopened models draw their ordinary (flat) shapes
 * directly from the GPU snapshot, so `RaycastEngine`'s flat index holds none
 * of them on the CPU. This feeder reads them on demand via PR #14831's
 * canonical `stored-flat-meshes.ts` path, places them in the scene's model
 * frame, and hands them to `renderer.setReadbackRaycastMeshes(...)` while the
 * Measure tool is active.
 *
 * - Single-flight coalesced: at most one OPFS read runs at a time per renderer.
 * - Roster/placement fenced: stale reads are discarded and re-checked rather
 *   than publishing a partial model set or displaced shapes.
 * - Released immediately when leaving the Measure tool or when models,
 *   placement, geometry content or edits change.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { copyMeshShell } from '@ifc-lite/geometry/compact';
import type { Renderer } from '@ifc-lite/renderer';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { placementFor } from '@/lib/model-placement/state';
import { walkStartStore } from '@/components/viewer/walk/walkStart';
import { getViewerState, peekViewerStore } from '@/store/viewerStoreHandle';
import type { FeedOutcome } from './readback-raycast-feeder';
import {
  assertBoundInPlace,
  assertModelShapesComplete,
  bindStoredModels,
  drawsStoredMeshes,
  mergeStoredFlatMeshes,
  ModelShapesChangedError,
  ModelShapesUnreadableError,
  readStoredModels,
  type StoredBinding,
} from './stored-flat-meshes';
import { storedSceneRead } from './stored-scene-read';

const MAX_PREPARE_ATTEMPTS = 5;

/** The resident raycast never tests annotation or grid overlays. */
function isMeasureOverlay(ifcType: string | undefined): boolean {
  return ifcType !== undefined && /^Ifc(Annotation|Grid|GridAxis)$/i.test(ifcType);
}

function assignModelIndex(mesh: MeshData, modelIndex: number): MeshData {
  const shell = copyMeshShell(mesh);
  shell.modelIndex = modelIndex;
  return shell;
}

function sceneModelRotated(scene: object, modelIndex: number): boolean {
  if (!('getModelRotation' in scene) || typeof scene.getModelRotation !== 'function') return false;
  return scene.getModelRotation(modelIndex) !== null;
}

/**
 * Content/roster/edit signature of every visible stored model. When `renderer`
 * is passed, also includes model placement and pick-geometry revision; omitting
 * `renderer` keys decoded local meshes so preview moves and command ghost swaps
 * re-place them in memory without re-reading `cpu.bin`.
 */
function storedSignature(renderer?: Pick<Renderer, 'getPickGeometryRevision'>): string {
  const state = peekViewerStore()?.getState();
  if (!state) return '';
  const parts: string[] = [];
  for (const model of state.models.values()) {
    if (!drawsStoredMeshes(model)) continue;
    const rev = state.getMutationView(model.id)?.getShapeRevision() ?? 0;
    const frame = model.geometryResult?.coordinateInfo;
    const shift = frame ? `${frame.originShift.x},${frame.originShift.y},${frame.originShift.z}` : '';
    let entry = `${model.id}:${model.geometryResult?.meshes.length ?? 0}:${rev}:${shift}`;
    if (renderer) {
      const p = placementFor(state.modelPlacement, model.id);
      entry += `:${p.translation.join(',')}:${p.rotation.angle}:${p.rotation.pivot.join(',')}`;
    }
    parts.push(entry);
  }
  if (parts.length === 0) return '';
  if (!renderer) return `${state.geometryContentVersion}|${state.mutationVersion}|${parts.join(';')}`;
  const pickRev = typeof renderer.getPickGeometryRevision === 'function' ? renderer.getPickGeometryRevision() : 0;
  return `${state.geometryContentVersion}|${state.mutationVersion}|${pickRev}|${parts.join(';')}`;
}

function isRaycastToolActive(state = peekViewerStore()?.getState()): boolean {
  if (!state) return true;
  return state.activeTool === 'measure'
    || state.activeTool === 'command'
    || state.activeTool === 'annotate'
    || state.activeTool === 'appearance-face'
    || (state.activeTool === 'section' && state.sectionPickMode)
    || state.repositionPicking
    || (state.activeTool === 'select' && walkStartStore.isArmed());
}

export class StoredMeasureFeeder {
  private decoded: { contentSig: string; flat: ReadonlyMap<string, readonly MeshData[]> } | null = null;
  private cached: { sig: string; bound: StoredBinding; meshes: readonly MeshData[] } | null = null;
  private inFlight: { sig: string; promise: Promise<FeedOutcome> } | null = null;
  private generation = 0;
  private contentGeneration = 0;
  private measureSession = 0;
  lastOutcome: FeedOutcome = 'resident';
  lastError: Error | undefined;

  constructor(private readonly renderer: Renderer) {
    const store = peekViewerStore();
    if (store) {
      const weak = new WeakRef(this);
      let wasActive = isRaycastToolActive(store.getState());
      const unsub = store.subscribe((state, previous) => {
        const self = weak.deref();
        if (!self) { unsub(); return; }
        const nowActive = isRaycastToolActive(state);
        const leftTool = wasActive && !nowActive;
        const switchedTool = wasActive && nowActive && (
          previous.activeTool !== state.activeTool
          || previous.sectionPickMode !== state.sectionPickMode
          || previous.repositionPicking !== state.repositionPicking
        );
        wasActive = nowActive;
        if (leftTool || switchedTool) self.measureSession++;
        if (
          state.models !== previous.models
          || state.geometryContentVersion !== previous.geometryContentVersion
          || state.appliedEntityLevelOffsets !== previous.appliedEntityLevelOffsets
          || state.mutationVersion !== previous.mutationVersion
          || state.mutationViews !== previous.mutationViews
          || leftTool
          || switchedTool
        ) {
          self.clear();
        } else if (state.modelPlacement !== previous.modelPlacement) {
          self.clearPlaced();
        }
      });
      const unsubWalk = walkStartStore.subscribe(() => {
        const self = weak.deref();
        if (!self) { unsubWalk(); return; }
        const nowActive = isRaycastToolActive();
        const leftWalkStart = wasActive && !nowActive;
        wasActive = nowActive;
        if (leftWalkStart) {
          self.measureSession++;
          self.clear();
        }
      });
    }
    const scene = renderer.getScene?.();
    if (scene && typeof renderer.getPickGeometryRevision === 'function') {
      let revision = renderer.getPickGeometryRevision();
      scene.onGeometryChange?.(() => {
        const now = renderer.getPickGeometryRevision();
        if (now !== revision) { revision = now; this.clearPlaced(); }
      });
    }
  }

  /** Read and install stored flat meshes for raycast/snap, coalescing concurrent calls. */
  async prepare(): Promise<FeedOutcome> {
    if (!isRaycastToolActive()) {
      this.clear(false);
      return this.finish('cancelled');
    }
    const session = this.measureSession;
    const active = () => isRaycastToolActive() && this.measureSession === session;
    for (let attempt = 0; attempt < MAX_PREPARE_ATTEMPTS; attempt++) {
      if (!active()) {
        if (!isRaycastToolActive()) this.clear(false);
        return this.finish('cancelled');
      }
      const unread = storedSceneRead();
      if (unread) {
        try {
          await unread;
        } catch (error) {
          if (!active()) {
            if (!isRaycastToolActive()) this.clear(false);
            return this.finish('cancelled');
          }
          this.clear();
          this.lastError = error instanceof Error ? error : new Error(String(error));
          return this.finish('unavailable');
        }
        if (!active()) {
          if (!isRaycastToolActive()) this.clear(false);
          return this.finish('cancelled');
        }
        continue;
      }
      const targetSig = storedSignature(this.renderer);
      if (!targetSig) {
        this.clear();
        return this.finish('resident');
      }
      if (this.cached && this.cached.sig === targetSig) {
        try {
          assertBoundInPlace(this.cached.bound);
          this.renderer.setReadbackRaycastMeshes(this.cached.meshes);
          return this.finish('fed');
        } catch (error) {
          this.clear();
          if (error instanceof ModelShapesUnreadableError && !(error instanceof ModelShapesChangedError)) {
            this.lastError = error;
            return this.finish('unavailable');
          }
        }
      }
      if (this.inFlight) {
        const running = this.inFlight;
        const gen = this.generation;
        const outcome = await running.promise;
        if (!active()) return this.finish('cancelled');
        if (outcome !== 'cancelled' && this.generation === gen && running.sig === targetSig && storedSignature(this.renderer) === targetSig) {
          return outcome;
        }
        continue;
      }
      const gen = this.generation;
      const promise = this.loadOnce(targetSig, session);
      const entry = { sig: targetSig, promise };
      this.inFlight = entry;
      let outcome: FeedOutcome;
      try {
        outcome = await promise;
      } finally {
        if (this.inFlight === entry) this.inFlight = null;
      }
      if (!active()) return this.finish('cancelled');
      if (outcome !== 'cancelled' && this.generation === gen && storedSignature(this.renderer) === targetSig) {
        return outcome;
      }
    }
    this.clear();
    return this.finish('cancelled');
  }

  /** Whether stored flat meshes for the current state are still installed on the renderer. */
  isInstalled(): boolean {
    if (!isRaycastToolActive() || storedSceneRead()) return false;
    const targetSig = storedSignature(this.renderer);
    if (!targetSig || !this.cached || this.cached.sig !== targetSig) return false;
    try {
      assertBoundInPlace(this.cached.bound);
      return true;
    } catch (error) {
      if (error instanceof ModelShapesUnreadableError) return false;
      throw error;
    }
  }

  /** Drop placed readback pieces from the renderer while keeping decoded local meshes for re-placement. */
  private clearPlaced(): void {
    this.generation++;
    this.cached = null;
    if (typeof this.renderer.setReadbackRaycastMeshes === 'function') {
      this.renderer.setReadbackRaycastMeshes(null);
    }
  }

  /** Drop decoded and placed stored meshes and clear readback pieces from the renderer. */
  clear(invalidate = true): void {
    if (invalidate) { this.generation++; this.contentGeneration++; }
    this.decoded = null;
    this.cached = null;
    if (typeof this.renderer.setReadbackRaycastMeshes === 'function') {
      this.renderer.setReadbackRaycastMeshes(null);
    }
  }

  private async loadOnce(targetSig: string, session: number): Promise<FeedOutcome> {
    const startGen = this.generation;
    const startContentGen = this.contentGeneration;
    try {
      const visibleNow = () => {
        const s = peekViewerStore()?.getState();
        return s ? [...s.models.values()].filter(drawsStoredMeshes).map((model) => model.id) : [];
      };
      const visibleIds = visibleNow();
      if (visibleIds.length === 0) {
        this.clear();
        return this.finish('resident');
      }
      const bound = bindStoredModels(visibleIds);
      if (!bound) {
        this.clear();
        return this.finish('resident');
      }
      const firstModel = bound.values().next().value?.model ?? { id: '', name: '' };
      const assertSameRoster = () => {
        const now = visibleNow();
        if (now.length !== visibleIds.length || now.some((id, i) => id !== visibleIds[i])) {
          throw new ModelShapesChangedError(firstModel);
        }
      };

      const contentSig = storedSignature();
      const stopped = () => !isRaycastToolActive() || this.measureSession !== session || this.contentGeneration !== startContentGen;
      let flat: ReadonlyMap<string, readonly MeshData[]>;
      if (this.decoded && this.decoded.contentSig === contentSig) {
        flat = this.decoded.flat;
      } else {
        const stored = await readStoredModels(bound, stopped);
        flat = stored.flat;
        if (isRaycastToolActive() && this.measureSession === session && this.contentGeneration === startContentGen && storedSignature() === contentSig) {
          this.decoded = { contentSig, flat };
        }
      }
      assertSameRoster();
      assertBoundInPlace(bound);

      const state = getViewerState();
      const scene = this.renderer.getScene();
      const indices = modelIndices(state.models);
      const placedMeshes: MeshData[] = [];
      for (const [modelId, rawMeshes] of flat) {
        const model = state.models.get(modelId);
        if (!model) throw new ModelShapesChangedError({ id: modelId, name: modelId });
        const resident = model.geometryResult?.meshes ?? [];
        const merged = mergeStoredFlatMeshes(state, modelId, rawMeshes, resident);
        assertModelShapesComplete(state, model, merged, merged.length, true);
        const modelIndex = indices.get(modelId) ?? 0;
        const storedOnlyCount = merged.length - resident.length;
        if (storedOnlyCount === 0) continue;
        if (sceneModelRotated(scene, modelIndex)) {
          throw new ModelShapesUnreadableError(model, undefined, 'modelLoad.shapesDisplaced');
        }
        const place = scene.placeAppearanceSource?.bind(scene);
        if (!place) {
          throw new ModelShapesUnreadableError(model, new Error('Renderer cannot place stored measure geometry'));
        }
        const entities = model.ifcDataStore?.entities;
        for (let i = 0; i < storedOnlyCount; i++) {
          const mesh = merged[i];
          const localId = state.resolveGlobalIdInModel(modelId, mesh.expressId)?.expressId ?? mesh.expressId;
          const typeName = entities?.getTypeName(localId) ?? mesh.ifcType;
          if (isMeasureOverlay(typeName)) continue;
          const shell = mesh.modelIndex === modelIndex ? mesh : assignModelIndex(mesh, modelIndex);
          placedMeshes.push(place(shell));
        }
      }

      assertSameRoster();
      assertBoundInPlace(bound);
      if (!isRaycastToolActive() || this.measureSession !== session) {
        if (!isRaycastToolActive()) this.clear(false);
        return this.finish('cancelled');
      }
      if (this.generation !== startGen || storedSignature(this.renderer) !== targetSig) {
        this.clearPlaced();
        return this.finish('cancelled');
      }
      this.cached = { sig: targetSig, bound, meshes: placedMeshes };
      this.renderer.setReadbackRaycastMeshes(placedMeshes);
      return this.finish('fed');
    } catch (error) {
      if (!isRaycastToolActive() || this.measureSession !== session) {
        if (!isRaycastToolActive()) this.clear(false);
        return this.finish('cancelled');
      }
      const stale = this.generation !== startGen;
      if (stale || error instanceof ModelShapesChangedError) {
        if (this.contentGeneration === startContentGen && storedSignature() === this.decoded?.contentSig) this.clearPlaced();
        else this.clear();
        return this.finish('cancelled');
      }
      this.clear(false);
      this.lastError = error instanceof Error ? error : new Error(String(error));
      return this.finish('unavailable');
    }
  }

  private finish(outcome: FeedOutcome): FeedOutcome {
    if (outcome !== 'unavailable') this.lastError = undefined;
    this.lastOutcome = outcome;
    return outcome;
  }
}

const storedFeeders = new WeakMap<Renderer, StoredMeasureFeeder>();

export function storedMeasureFeeder(renderer: Renderer): StoredMeasureFeeder {
  let feeder = storedFeeders.get(renderer);
  if (!feeder) {
    feeder = new StoredMeasureFeeder(renderer);
    storedFeeders.set(renderer, feeder);
  }
  return feeder;
}

/** Read and install stored flat meshes of reopened models onto `renderer`'s raycast engine. */
export function feedStoredMeasureReadback(renderer: Renderer): Promise<FeedOutcome> {
  return storedMeasureFeeder(renderer).prepare();
}

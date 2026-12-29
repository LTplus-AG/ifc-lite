/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Walk-mode collision geometry for models reopened from the browser's stored
 * copy (#14770). Reopened models draw their ordinary (flat) shapes straight
 * from the GPU snapshot, so `Scene` only has their GPU-instanced occurrences
 * on the CPU. Reading the flat meshes through the canonical stored-shape path
 * (`stored-flat-meshes.ts`) lets the walker stand on ordinary floors and
 * collide with ordinary walls, while refusing unreadable or displaced copies
 * rather than spawning onto a partial world.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { compactMeshBounds, copyMeshShell } from '@ifc-lite/geometry/compact';
import type { SceneContents } from '@ifc-lite/renderer';
import { resolve as t } from '@/i18n/registry';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { placementFor } from '@/lib/model-placement/state';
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
} from '@/lib/geometry-backing/stored-flat-meshes';
import { storedSceneRead } from '@/lib/geometry-backing/stored-scene-read';
import { getViewerState, peekViewerStore } from '@/store/viewerStoreHandle';
import type { WalkBounds, WalkGeometrySource, WalkPiece } from './walkCollisionWorld.js';
import { walkStatusStore } from './walkStatusStore.js';

export interface LoadedStoredWalk {
  readonly bound: StoredBinding;
  readonly meshesById: ReadonlyMap<number, readonly MeshData[]>;
  readonly boundsById: ReadonlyMap<number, WalkBounds>;
}

/** Whether any visible model keeps its flat meshes in a browser-stored copy, or a drawn stored scene is still reading its data. */
export function hasStoredWalkModels(): boolean {
  if (storedSceneRead()) return true;
  const state = peekViewerStore()?.getState();
  if (!state) return false;
  for (const model of state.models.values()) {
    if (drawsStoredMeshes(model)) return true;
  }
  return false;
}

/**
 * Signature of every visible stored model's identity, edits and placement.
 * Empty when no visible model keeps flat meshes stored.
 */
export function storedWalkSignature(): string {
  const state = peekViewerStore()?.getState();
  if (!state) return '';
  const parts: string[] = [];
  for (const model of state.models.values()) {
    if (!drawsStoredMeshes(model)) continue;
    const p = placementFor(state.modelPlacement, model.id);
    const rev = state.getMutationView(model.id)?.getShapeRevision() ?? 0;
    const frame = model.geometryResult?.coordinateInfo;
    const shift = frame ? `${frame.originShift.x},${frame.originShift.y},${frame.originShift.z}` : '';
    parts.push(`${model.id}:${model.geometryResult?.meshes.length ?? 0}:${rev}:${p.translation.join(',')}:${p.rotation.angle}:${p.rotation.pivot.join(',')}:${shift}`);
  }
  return parts.length > 0 ? `${state.geometryContentVersion}|${parts.join(';')}` : '';
}

function assignModelIndex(mesh: MeshData, modelIndex: number): MeshData {
  const shell = copyMeshShell(mesh);
  shell.modelIndex = modelIndex;
  return shell;
}

function unionWalkBounds(a: WalkBounds, b: WalkBounds): WalkBounds {
  return {
    min: { x: Math.min(a.min.x, b.min.x), y: Math.min(a.min.y, b.min.y), z: Math.min(a.min.z, b.min.z) },
    max: { x: Math.max(a.max.x, b.max.x), y: Math.max(a.max.y, b.max.y), z: Math.max(a.max.z, b.max.z) },
  };
}

/** World-frame AABB of a placed mesh piece; leaves compact meshes undecoded. */
function placedMeshBounds(mesh: MeshData): WalkBounds | null {
  const compact = compactMeshBounds(mesh);
  if (compact && compact.length === 6) {
    const [minX, minY, minZ, maxX, maxY, maxZ] = compact;
    if (Number.isFinite(minX) && Number.isFinite(minY) && Number.isFinite(minZ)
      && Number.isFinite(maxX) && Number.isFinite(maxY) && Number.isFinite(maxZ)) {
      return { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } };
    }
    return null;
  }
  const positions = mesh.positions;
  if (!positions || positions.length < 3) return null;
  const ox = mesh.origin?.[0] ?? 0;
  const oy = mesh.origin?.[1] ?? 0;
  const oz = mesh.origin?.[2] ?? 0;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i] + ox;
    const y = positions[i + 1] + oy;
    const z = positions[i + 2] + oz;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return minX <= maxX ? { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } } : null;
}

function sceneModelRotated(scene: object, modelIndex: number): boolean {
  if (!('getModelRotation' in scene) || typeof scene.getModelRotation !== 'function') return false;
  return scene.getModelRotation(modelIndex) !== null;
}

/**
 * Read and place every visible reopened model's stored flat meshes for Walk mode.
 * Returns null when no visible model keeps flat meshes stored.
 * Throws {@link ModelShapesUnreadableError} / {@link ModelShapesChangedError} on refusal.
 */
export async function loadStoredWalkMeshes(scene: SceneContents): Promise<LoadedStoredWalk | null> {
  if (!peekViewerStore()) return null;
  const visibleNow = () => [...getViewerState().models.values()].filter(drawsStoredMeshes).map((model) => model.id);
  const visibleIds = visibleNow();
  if (visibleIds.length === 0) return null;
  const bound = bindStoredModels(visibleIds);
  if (!bound) return null;
  const firstModel = bound.values().next().value?.model ?? { id: '', name: '' };
  const assertSameRoster = () => {
    const now = visibleNow();
    if (now.length !== visibleIds.length || now.some((id, i) => id !== visibleIds[i])) {
      throw new ModelShapesChangedError(firstModel);
    }
  };
  const stored = await readStoredModels(bound);
  assertSameRoster();
  assertBoundInPlace(bound);

  const state = getViewerState();
  const indices = modelIndices(state.models);
  const meshesById = new Map<number, MeshData[]>();
  const boundsById = new Map<number, WalkBounds>();
  for (const [modelId, rawMeshes] of stored.flat) {
    const model = state.models.get(modelId);
    if (!model) {
      const prior = bound.get(modelId)?.model;
      throw new ModelShapesChangedError(prior ?? { id: modelId, name: modelId });
    }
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
      throw new ModelShapesUnreadableError(model, new Error('Renderer cannot place stored walk geometry'));
    }
    for (let i = 0; i < storedOnlyCount; i++) {
      const mesh = merged[i];
      if ((mesh.geometryClass ?? 0) === 2) continue;
      const shell = mesh.modelIndex === modelIndex ? mesh : assignModelIndex(mesh, modelIndex);
      const placed = place(shell);
      const box = placedMeshBounds(placed);
      if (!box) continue;
      let list = meshesById.get(placed.expressId);
      if (!list) { list = []; meshesById.set(placed.expressId, list); }
      list.push(placed);
      const prev = boundsById.get(placed.expressId);
      boundsById.set(placed.expressId, prev ? unionWalkBounds(prev, box) : box);
    }
  }
  assertSameRoster();
  assertBoundInPlace(bound);
  return { bound, meshesById, boundsById };
}

/** Combine the scene's resident/instanced geometry with stored flat meshes for WalkCollisionWorld. */
export function combinedWalkSource(base: WalkGeometrySource, stored: LoadedStoredWalk): WalkGeometrySource {
  return {
    entityIds: () => {
      const ids = new Set<number>();
      for (const id of base.entityIds()) ids.add(id);
      for (const id of stored.meshesById.keys()) ids.add(id);
      return ids;
    },
    entityType: base.entityType,
    bounds: (id) => {
      const resident = base.bounds(id);
      const flat = stored.boundsById.get(id) ?? null;
      if (!resident || !flat) return resident ?? flat;
      return unionWalkBounds(resident, flat);
    },
    pieces: (id): readonly WalkPiece[] | undefined => {
      const resident = base.pieces(id);
      const flat = stored.meshesById.get(id);
      if (!resident || !flat) return resident ?? flat;
      return [...resident, ...flat];
    },
  };
}

/**
 * Coalesced single-flight loader for Walk mode's stored flat shapes:
 * keeps at most one OPFS read in flight, rechecks live state before publishing,
 * and never mutates the camera directly (the controller's tick builds and spawns).
 */
export class StoredWalkLoader {
  private seq = 0;
  private inFlight = false;
  private failed = false;
  private failedSig = '';
  private loadedSig = '';
  private builtSig = '';
  private worldHasStored = false;
  private waitingSceneRead = false;
  private data: LoadedStoredWalk | null = null;
  private disposed = false;

  constructor(private readonly scene: SceneContents, private readonly onRefused: () => void) {}

  get current(): LoadedStoredWalk | null { return this.data; }

  /**
   * Synchronize stored-shape readiness on each animation frame.
   * Returns `'wait'` while reading or refused, `'rebuild'` when the collision
   * world should be built with {@link current}, or `'ready'` when up to date.
   */
  sync(hasWorld: boolean): 'wait' | 'rebuild' | 'ready' {
    if (storedSceneRead()) {
      this.waitingSceneRead = true;
      if (!walkStatusStore.get().loading || walkStatusStore.get().error !== null) {
        walkStatusStore.set({ loading: true, error: null });
      }
      return 'wait';
    }
    if (this.waitingSceneRead) {
      this.waitingSceneRead = false;
      this.failed = false;
      this.failedSig = '';
      if (!this.inFlight) walkStatusStore.set({ loading: false, error: null });
    }
    const sig = storedWalkSignature();
    if (sig) {
      if (this.loadedSig !== sig) {
        if (!this.inFlight && (!this.failed || this.failedSig !== sig)) this.start();
        else if (this.inFlight && !walkStatusStore.get().loading) walkStatusStore.set({ loading: true, error: null });
        return 'wait';
      }
      if (this.data) {
        try {
          assertBoundInPlace(this.data.bound);
        } catch {
          this.loadedSig = '';
          this.builtSig = '';
          this.data = null;
          if (!this.inFlight) this.start();
          return 'wait';
        }
      }
      return !hasWorld || this.builtSig !== sig ? 'rebuild' : 'ready';
    }
    if (this.inFlight) {
      // Keep `inFlight` set until the running read settles so a rapid hide-all → show-again
      // cannot overlap a second read; bump `seq` so the settling promise ignores its old result.
      this.seq++;
      walkStatusStore.set({ loading: false, error: null });
    }
    if (this.data !== null || this.failed || this.builtSig !== '' || this.worldHasStored) {
      this.clearState();
      walkStatusStore.set({ loading: false, error: null });
      return 'rebuild';
    }
    return hasWorld ? 'ready' : 'rebuild';
  }

  /** Record that the collision world was built from {@link current}. */
  markBuilt(): void {
    this.builtSig = this.data ? this.loadedSig : '';
    this.worldHasStored = this.data !== null;
  }

  dispose(): void {
    this.disposed = true;
    this.seq++;
    this.clearState();
  }

  private clearState(): void {
    this.failed = false;
    this.failedSig = '';
    this.loadedSig = '';
    this.builtSig = '';
    this.worldHasStored = false;
    this.waitingSceneRead = false;
    this.data = null;
  }

  private restartIfNeeded(): void {
    const liveSig = storedWalkSignature();
    if (liveSig && this.loadedSig !== liveSig && (!this.failed || this.failedSig !== liveSig)) {
      this.start(1);
    }
  }

  private start(retries = 1): void {
    if (this.inFlight || this.disposed) return;
    const targetSig = storedWalkSignature();
    if (!targetSig) {
      walkStatusStore.set({ loading: false, error: null });
      return;
    }
    const mine = ++this.seq;
    this.inFlight = true;
    this.failed = false;
    this.failedSig = '';
    walkStatusStore.set({ loading: true, error: null });
    void loadStoredWalkMeshes(this.scene).then((loaded) => {
      this.inFlight = false;
      if (this.disposed) return;
      if (mine !== this.seq) {
        this.restartIfNeeded();
        return;
      }
      const liveSig = storedWalkSignature();
      if (liveSig !== targetSig) {
        if (liveSig) this.start(1);
        else walkStatusStore.set({ loading: false, error: null });
        return;
      }
      if (loaded) assertBoundInPlace(loaded.bound);
      this.data = loaded;
      this.loadedSig = targetSig;
      this.failed = false;
      this.failedSig = '';
      walkStatusStore.set({ loading: false, error: null });
    }).catch((error: unknown) => {
      this.inFlight = false;
      if (this.disposed) return;
      if (mine !== this.seq) {
        this.restartIfNeeded();
        return;
      }
      const liveSig = storedWalkSignature();
      if (liveSig !== targetSig) {
        if (liveSig) this.start(1);
        else walkStatusStore.set({ loading: false, error: null });
        return;
      }
      if (error instanceof ModelShapesChangedError && retries > 0) {
        this.start(retries - 1);
        return;
      }
      this.failed = true;
      this.failedSig = targetSig;
      this.data = null;
      this.loadedSig = '';
      this.builtSig = '';
      this.worldHasStored = false;
      this.onRefused();
      const message = error instanceof ModelShapesUnreadableError
        ? error.message
        : t('modelLoad.storedGeometryUnavailable');
      if (!(error instanceof ModelShapesUnreadableError)) {
        console.error('[Walk] Stored geometry could not be read back', error);
      }
      walkStatusStore.set({ loading: false, error: message });
    });
  }
}

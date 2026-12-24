/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * GPU-instanced occurrences are rendered from compact shards and are deliberately
 * absent from `geometryResult.meshes` (the flat consumer set), so one-shot
 * full-geometry exporters (glTF / IFC5) would otherwise drop them. This helper
 * materializes the instanced occurrences from the live renderer scene and appends
 * them to a copy of the geometryResult at export time only (transient — not retained).
 *
 * Instancing used to apply to the PRIMARY model only (shard entity ids lived in the
 * primary model's id space, idOffset 0) — true when this helper was written (#1238,
 * 2026-06-21), which is why it used to take a bare `isPrimary` boolean and no-op for
 * every federated model.
 *
 * That stopped being true on 2026-08-06 (#2255, "deliver GPU instancing to federated
 * models"): `useIfcLoader` now enables instancing for every load, primary and
 * federated, and `useGeometryStreaming` re-homes a federated shard's occurrence ids
 * onto that model's GLOBAL id space by `idOffset` before upload — the SAME shift
 * `finalizeModel` applies to that model's flat meshes. `Scene.getAllInstancedMeshData()`
 * already returns every loaded model's occurrences, unfiltered, already in the global
 * id space and the same world-space frame flat meshes use — so a federated model's
 * instanced entities are present and correctly keyed, they just never reached callers
 * that gated on `isPrimary` (#2865/#2878 follow-up).
 *
 * `getAllInstancedMeshData()` itself is not scoped to one model, though — a caller
 * building a SINGLE model's export (or a single model's clash element set) must not
 * splice in every OTHER loaded model's instanced occurrences too, or a federation of
 * N models would count each instanced entity N times over. `modelRange` is that scope:
 * pass this model's `{ idOffset, maxExpressId }` (both already on `FederatedModel`,
 * the same bracket `FederationRegistry.isInModel` uses) to restrict the appended set to
 * ids `idOffset+1 .. idOffset+maxExpressId`. Pass `null` only when the caller's
 * `geometryResult` already spans every loaded model (e.g. the merged Cesium world
 * view) or when there is provably only one model loaded, so there is nothing else to
 * wrongly include.
 */
import { getGlobalRenderer } from '../hooks/useBCF.js';
import { placedViewGeometry } from '@/lib/model-placement/view-geometry';
import { modelIndices } from '@/lib/model-placement/model-indices';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { hasRetainedShapeOnlyModel, type RetainedGeometrySummary } from '@/store/retainedGeometry';
import { hasUnboundedStreamingModel } from '@/store/unboundedStreaming';
import { sceneGeometryReleased } from '@/lib/geometry-backing/scene-released';
import { getViewerState } from '@/store/viewerStoreHandle';
import { GeometryUnavailableError, meshIsResident } from '@/lib/geometry-backing/geometry-readback';
import {
  gpuParametricGeneration,
  gpuParametricGlobalRevision,
  gpuParametricModelGeneration,
  gpuParametricRevision,
  hasFailedGpuParametricEntities,
  hasPendingGpuParametricBlobs,
  hasRetainedGpuParametricBlobs,
} from '@/store/gpuParametricQueue';
import { geometryOwnerNeedsReadback } from '@/lib/geometry-backing/geometry-owner-residency';
import { storeGeometryOwners } from '@/lib/geometry-backing/store-geometry-owners';
import { releasedCopyFrom } from '@/lib/geometry-backing/store-mesh-readback';
import { assertBoundInPlace, assertStoredModelsWhole, bindStoredModels, readStoredModels, whileBound, withStoredFlatMeshes, type StoredMeshes } from '@/lib/geometry-backing/stored-flat-meshes';
import { storedSceneRead } from '@/lib/geometry-backing/stored-scene-read';
import type { ReleasedExportGeometry } from '@/lib/geometry-backing/export-readback';
import { localIdInParseRange } from '@/store/globalId';

/** This model's global-id bracket, for scoping `getAllInstancedMeshData()`'s
 *  unfiltered (all-models) output down to just this model's occurrences. */
export interface InstancedModelRange {
  /** Known owner; ID ranges can overlap between collab and normally loaded models. */
  modelId?: string;
  /** `FederatedModel.idOffset` — global ids for this model start at `idOffset + 1`. */
  idOffset: number;
  /** `FederatedModel.maxExpressId` — the highest LOCAL id in this model, so the
   *  global-id upper bound is `idOffset + maxExpressId`. */
  maxExpressId: number;
  /**
   * This model's OWN renderer model index (`modelIndices(state.models).get(modelId)`),
   * when known. `getAllInstancedMeshData()`'s pieces each carry the renderer
   * `modelIndex` of the template they were materialized from (#4890 review):
   * a collab-joined model and a normally loaded model CAN share an
   * overlapping global-id range (the comment above already warns of this),
   * and the id-range filter alone would then leak one model's occurrences
   * into the other's export/index. Passing this narrows the filter with an
   * exact-owner check; omitting it leaves the id-range filter as the sole
   * check, exactly as before — never a behavior change for a caller with no
   * renderer index to give.
   */
  rendererModelIndex?: number;
}

/** Whether `id` is one of `range`'s parse-time renderer ids. Local id 0 is never an entity. */
function inParseRange(range: InstancedModelRange, id: number): boolean {
  const local = localIdInParseRange(range, id);
  return local !== null && local > 0;
}

/**
 * One export operation's read-back geometry (#10264, #10887), handed to its `run` by
 * {@link withReleasedExportGeometry} and passed explicitly to the collectors that operation calls.
 * There is no ambient context: a collector called without one sees only resident geometry, so
 * unrelated code can never read (or be scoped by) another operation's preparation.
 */
export interface ReleasedExportContext {
  readonly prepared: ReleasedExportGeometry | null;
  /** The models this operation was prepared for (#10887 r4647377537); absent: every model. The collector judges
   * release over exactly these, so a released model outside them cannot refuse or skew the operation. */
  readonly scope?: readonly string[];
  /** On-demand CPU readback of live GPU-tessellated batches for this export scope (independent of CPU release state). */
  readonly gpuMeshes?: readonly MeshData[];
  /** Flat meshes of models reopened from a stored copy (#14770); `'skip'` when the operation takes them from elsewhere. */
  readonly stored?: StoredMeshes | 'skip';
}

type InstancedScene = {
  getAllInstancedMeshData(): MeshData[];
  getInstancedEntityIds?(): Iterable<number>;
  getInstancedMeshDataPieces?(expressId: number): MeshData[] | undefined;
  getInstancedEntityBounds?(expressId: number): { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } | null;
  getInstancedTemplatesOf?(expressId: number, modelIndex?: number): readonly unknown[];
  hasGpuTessellatedBatches?(): boolean;
  getGpuTessellatedEntityIds?(): number[];
  getGpuTessellatedEntityBounds?(expressId: number, modelIndex?: number): { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } | null;
};

/** One instanced entity as a world box, the shape a spatial index takes (`MeshWithBounds`). */
export interface InstancedEntityBox { expressId: number; bounds: { min: [number, number, number]; max: [number, number, number] } }

/**
 * `modelRange`'s instanced entities as world boxes, for a consumer that needs only bounds (the placed spatial
 * index). The scene keeps each entity's box from its occurrences' current matrices, so nothing is
 * materialized: building every occurrence as a full mesh just to take its AABB allocated the whole
 * model's instanced geometry again after every load, and on a federation of large instanced models the
 * collections that followed kept the page busy for minutes.
 *
 * `fallbackIds` lists the entities the boxes cannot answer for alone: an id whose occurrences also
 * belong to another model (overlapping-id collab models share a global-id range), whose owner the
 * scene cannot show, or that has no cached box (a suppressed entity, which materialization then
 * skips as before, or one whose template boxes are not finite). Pass them to {@link withInstancedMeshes} as `instancedIds` to materialize just those.
 * `null` when the scene has no per-entity bounds (callers materialize as before).
 */
export function instancedEntityBoxes(modelRange: InstancedModelRange): { boxes: InstancedEntityBox[]; fallbackIds: Set<number> } | null {
  const scene = getGlobalRenderer()?.getScene() as InstancedScene | undefined;
  if (!scene?.getInstancedEntityIds || !scene.getInstancedEntityBounds || !scene.getInstancedTemplatesOf) return null;
  const owner = modelRange.rendererModelIndex ?? (modelRange.modelId ? modelIndices(getViewerState().models).get(modelRange.modelId) : undefined);
  const boxes: InstancedEntityBox[] = [];
  const fallbackIds = new Set<number>();
  for (const id of scene.getInstancedEntityIds()) {
    if (!inParseRange(modelRange, id)) continue;
    const all = scene.getInstancedTemplatesOf(id).length;
    const own = owner === undefined ? all : scene.getInstancedTemplatesOf(id, owner).length;
    if (own === 0 && all > 0) continue; // another model's entity in the shared range
    const box = scene.getInstancedEntityBounds(id);
    // No cached box (suppressed, or no occurrence with a finite template box): materialization decides, as before.
    if (!box || all === 0 || own !== all) { fallbackIds.add(id); continue; }
    boxes.push({ expressId: id, bounds: { min: [box.min.x, box.min.y, box.min.z], max: [box.max.x, box.max.y, box.max.z] } });
  }
  if (scene.hasGpuTessellatedBatches?.() && scene.getGpuTessellatedEntityIds && scene.getGpuTessellatedEntityBounds) {
    for (const id of scene.getGpuTessellatedEntityIds()) {
      if (!inParseRange(modelRange, id)) continue;
      const box = scene.getGpuTessellatedEntityBounds(id, owner);
      if (box) boxes.push({ expressId: id, bounds: { min: [box.min.x, box.min.y, box.min.z], max: [box.max.x, box.max.y, box.max.z] } });
    }
  }
  return { boxes, fallbackIds };
}

/**
 * The scene's instanced occurrences a caller may keep. With a model range, only the
 * entities inside that range are materialized: `getAllInstancedMeshData()` builds every
 * loaded model's occurrences, and the placement index calls this once per model, so a
 * federation of N models built N copies of all of them (the 4- and 5-model local
 * federations then spent minutes in back-to-back major GCs after the load). The id
 * filter below is unchanged; this only skips building what it would drop.
 */
function liveInstancedMeshes(scene: InstancedScene, modelRange: InstancedModelRange | null, only?: ReadonlySet<number>): MeshData[] {
  if (!modelRange || !scene.getInstancedEntityIds || !scene.getInstancedMeshDataPieces) {
    const all = scene.getAllInstancedMeshData();
    return only ? all.filter((m) => only.has(m.expressId)) : all;
  }
  const out: MeshData[] = [];
  for (const id of only ?? scene.getInstancedEntityIds()) {
    if (!inParseRange(modelRange, id)) continue;
    const pieces = scene.getInstancedMeshDataPieces(id);
    if (pieces) for (const piece of pieces) out.push(piece);
  }
  return out;
}

export function withInstancedMeshes(
  geometryResult: GeometryResult,
  modelRange: InstancedModelRange | null,
  context?: ReleasedExportContext,
  /** Materialize only these instanced entities (the rest are taken as boxes, {@link instancedEntityBoxes}). */
  instancedIds?: ReadonlySet<number>,
): GeometryResult {
  // Released CPU geometry (#10264): substitute what this operation read back; without its context, fail rather than export empty arrays.
  const prepared = context?.prepared ?? null;
  if (!prepared && geometryReleased(geometryResult, modelRange?.modelId ? [modelRange.modelId] : context?.scope)) {
    throw new GeometryUnavailableError('Released geometry must be exported inside withReleasedExportGeometry');
  }
  if (context?.stored !== 'skip') geometryResult = withStoredFlatMeshes(geometryResult, context?.stored, modelRange?.modelId);
  if (prepared) {
    geometryResult = { ...geometryResult, meshes: geometryResult.meshes.map((mesh) => {
      if (meshIsResident(mesh)) return mesh;
      // Consumers pass copies (federation modelIndex, placement): resolve by provenance, keep their scalars.
      const copy = releasedCopyFrom(prepared.flat, mesh);
      if (!copy) throw new GeometryUnavailableError(`Mesh of entity ${mesh.expressId} was not read back for export`);
      return copy;
    }) };
  }
  geometryResult = placedViewGeometry(geometryResult, undefined, modelRange?.modelId);
  const scene = getGlobalRenderer()?.getScene();
  const live = scene ? liveInstancedMeshes(scene, modelRange, instancedIds) : [];
  // An occurrence without a modelIndex belongs to the sole model (canonical index 0); in a
  // federation it is ambiguous, and an owner-scoped export must not guess.
  const singleModel = getViewerState().models.size <= 1;
  const occurrenceIndex = (mesh: MeshData) => mesh.modelIndex ?? (singleModel ? 0 : undefined);
  const residentInstances = prepared ? live.filter((mesh) => {
    const index = occurrenceIndex(mesh);
    if (index === undefined) throw new GeometryUnavailableError('A resident instanced export has no model owner');
    return prepared.scopeModelIndices.has(index) && !prepared.instancedModelIndices.has(index);
  }) : live;
  const readBack = prepared && instancedIds ? prepared.instanced.filter((m) => instancedIds.has(m.expressId)) : prepared?.instanced ?? [];
  const gpuExtra = context?.gpuMeshes && (!instancedIds || instancedIds.size > 0)
    ? (instancedIds ? context.gpuMeshes.filter((m) => instancedIds.has(m.expressId)) : context.gpuMeshes)
    : [];
  const all = prepared ? [...readBack, ...residentInstances, ...gpuExtra] : [...residentInstances, ...gpuExtra];
  const ownerIndex = modelRange?.rendererModelIndex ?? (modelRange?.modelId
    ? modelIndices(getViewerState().models).get(modelRange.modelId) : undefined);
  const ownedBy = (m: MeshData, owner: number) => {
    const index = occurrenceIndex(m);
    if (index === undefined) throw new GeometryUnavailableError(`Instanced entity ${m.expressId} has no model owner in a federation`);
    return index === owner;
  };
  const instanced = modelRange
    ? all.filter(
        (m) => inParseRange(modelRange, m.expressId) && (ownerIndex === undefined || ownedBy(m, ownerIndex)),
      )
    : all;
  const meshes = instanced.length === 0 ? geometryResult.meshes : [...geometryResult.meshes, ...instanced];
  if (context?.stored !== 'skip') assertStoredModelsWhole(context?.stored, modelRange?.modelId, meshes, geometryResult.meshes.length);
  if (instanced.length === 0) return geometryResult;

  let totalTriangles = geometryResult.totalTriangles;
  let totalVertices = geometryResult.totalVertices;
  for (const m of instanced) {
    totalTriangles += m.indices.length / 3;
    totalVertices += m.positions.length / 3;
  }
  return { ...geometryResult, meshes, totalTriangles, totalVertices };
}

/**
 * `modelId`'s instanced range, owner index included: an overlapping-id collab model's occurrences fall inside the id
 * bracket too, and only the renderer index tells them apart (#10695). `models` must be the store's whole map: the
 * index allocator releases any id missing from the map it is given.
 */
export function instancedModelRangeOf(modelId: string, models: ReadonlyMap<string, { idOffset?: number; maxExpressId?: number }>): InstancedModelRange | null {
  const model = models.get(modelId);
  return model ? { modelId, idOffset: model.idOffset ?? 0, maxExpressId: model.maxExpressId ?? 0, rendererModelIndex: modelIndices(models).get(modelId) } : null;
}

/** Resolves a single panel's `InstancedModelRange` (see the module doc above)
 *  from its own `modelId` plus the currently loaded models, AND whether an
 *  instanced-geometry export may proceed at all.
 *
 * `null` is the correct, unfiltered range ONLY when the model id resolved to
 * nothing because this is provably the sole loaded model. An unresolved
 * `modelId` while `models.size > 1` (e.g. no entity selected in a
 * federation, or a stale id after a model was removed) must NOT fall through
 * to `null` — `withInstancedMeshes(geometryResult, null)` then splices every
 * OTHER loaded model's instanced occurrences into this model's export. Such
 * a leak was `GeoreferencingPanel`'s KMZ export before this helper existed
 * (PR #2878 review): `canExport: false` tells the caller to withhold the
 * export instead of falling through to that unfiltered case. */
export function resolveInstancedExportGate(
  modelId: string | undefined,
  models: ReadonlyMap<string, { idOffset?: number; maxExpressId?: number; retainedGeometry?: RetainedGeometrySummary; isUnboundedStreaming?: boolean }>,
): { instancedModelRange: InstancedModelRange | null; canExport: boolean } {
  const model = modelId ? models.get(modelId) : undefined;
  const instancedModelRange = modelId ? instancedModelRangeOf(modelId, models) : null;
  const scoped = model && modelId ? new Map([[modelId, model]]) : models;
  // An incomplete/shape-only retained model or read-only unbounded streaming session cannot export meshes (#7955, #13165).
  const canExport = (models.size <= 1 || instancedModelRange !== null)
    && !hasRetainedShapeOnlyModel(scoped)
    && !hasUnboundedStreamingModel(models);
  return { instancedModelRange, canExport };
}

// One preparation in memory at a time: operations run one after another (bounded readback).
let exportTail: Promise<void> = Promise.resolve();

/** Whether any loaded CPU geometry (or this result's) was released (#10264). */
export function geometryReleased(geometryResult?: GeometryResult, modelIds?: Iterable<string>): boolean {
  if (geometryResult && !geometryResult.meshes.every(meshIsResident)) return true;
  const state = getViewerState();
  const scope = modelIds === undefined ? undefined : new Set(modelIds);
  const owners = storeGeometryOwners(state);
  const renderer = getGlobalRenderer();
  // An owner the store does not know: with resident geometry supplied, only a released scene
  // (its instancing must be read back) makes the export released; with none, fail closed.
  if (scope && [...scope].some((id) => !owners.some((owner) => owner.modelId === id))) {
    return geometryResult ? !!renderer && sceneGeometryReleased(renderer) : true;
  }
  const scene = renderer?.getScene();
  if (!scope && renderer && sceneGeometryReleased(renderer)) return true;
  if (geometryResult && !scope) return false;
  const indices = modelIndices(state.models);
  return owners.some((owner) => (!scope || scope.has(owner.modelId))
    && geometryOwnerNeedsReadback(owner.geometryResult?.meshes ?? [], scene, indices.get(owner.modelId) ?? 0));
}

/**
 * Run an export so it also works once CPU geometry was released (#10264): released store meshes
 * and instanced occurrences are read back first, and `run` receives the operation's context to
 * pass to its `withInstancedMeshes` calls. Resident geometry gets an empty context, unchanged.
 */
export async function withReleasedExportGeometry<T>(run: (context: ReleasedExportContext) => T | Promise<T>, modelIds?: Iterable<string>,
  /** The resident geometry the export supplies, so an owner the store does not know is judged as the collector judges it. */
  residentGeometry?: GeometryResult,
  options?: { includeGpuTessellated?: boolean; isCurrent?: () => boolean; stored?: 'skip' | 'unread'; ignoreEdits?: boolean }): Promise<T> {
  const unread = storedSceneRead();
  if (unread) await unread; // before anything is fixed: the model has no shapes to bind yet
  const scope = modelIds === undefined ? undefined : [...modelIds];
  const bound = options?.stored === 'skip' ? undefined : bindStoredModels(scope, options?.ignoreEdits); // 'unread' still refuses a model that changed
  const previous = exportTail;
  let finish!: () => void;
  exportTail = new Promise<void>((resolve) => { finish = resolve; });
  await previous;
  try {
    if (options?.isCurrent && !options.isCurrent()) return undefined as T;
    const renderer = getGlobalRenderer();
    const scene = renderer?.getScene();
    const includeGpu = options?.includeGpuTessellated !== false;
    let gpuMeshes: MeshData[] | undefined;
    const assertGpuReady = () => {
      if (scope ? scope.some((id) => hasPendingGpuParametricBlobs(id)) : hasPendingGpuParametricBlobs()) {
        throw new GeometryUnavailableError('GPU-tessellated geometry is still draining and unavailable for export');
      }
      if (scope ? scope.some((id) => hasFailedGpuParametricEntities(id)) : hasFailedGpuParametricEntities()) {
        throw new GeometryUnavailableError('GPU-tessellated geometry is incomplete for export (one or more elements failed GPU tessellation)');
      }
    };
    const snapshotGpuState = () => {
      const indices = modelIndices(getViewerState().models);
      const scopeIndices = scope
        ? new Set(scope.map((id) => indices.get(id)).filter((idx): idx is number => idx !== undefined))
        : undefined;
      const allBatches = [...(scene?.getGpuTessellatedBatches?.() ?? [])];
      const batches = scopeIndices
        ? allBatches.filter((b) => { const idx = b.modelIndices?.[0]; return idx !== undefined && scopeIndices.has(idx); })
        : allBatches;
      const rev = scope
        ? scope.map((id) => `${gpuParametricModelGeneration(id)}:${gpuParametricRevision(id)}`).join(',')
        : String(gpuParametricGlobalRevision());
      return { scopeIndices, allBatches, batches, gen: gpuParametricGeneration(), rev };
    };
    const assertGpuSnapshotCurrent = (snap: ReturnType<typeof snapshotGpuState>) => {
      assertGpuReady();
      const after = snapshotGpuState();
      const changed = after.gen !== snap.gen || after.rev !== snap.rev
        || after.batches.length !== snap.batches.length
        || after.batches.some((b, i) => b !== snap.batches[i]);
      if (changed) throw new GeometryUnavailableError('GPU-tessellated geometry changed during export readback');
    };
    let gpuSnap: ReturnType<typeof snapshotGpuState> | null = null;
    if (includeGpu) {
      assertGpuReady();
      const snap = snapshotGpuState();
      gpuSnap = snap;
      const scopeHasRetainedGpu = scope ? scope.some((id) => hasRetainedGpuParametricBlobs(id)) : hasRetainedGpuParametricBlobs();
      const scopeHasSceneBatches = snap.scopeIndices ? snap.batches.length > 0 : Boolean(scene?.hasGpuTessellatedBatches?.() && snap.allBatches.length > 0);
      if (scopeHasSceneBatches || scopeHasRetainedGpu) {
        const device = renderer?.getGPUDevice();
        if (!device || !scopeHasSceneBatches || !scene?.getGpuTessellatedBatches) {
          throw new GeometryUnavailableError('GPU-tessellated geometry is unavailable for readback (WebGPU device lost or recovering)');
        }
        if (!snap.scopeIndices || snap.scopeIndices.size > 0) {
          const { readbackGpuBatchesAsMeshData } = await import('@ifc-lite/renderer/gpu-tessellation');
          if (options?.isCurrent && !options.isCurrent()) return undefined as T;
          gpuMeshes = await readbackGpuBatchesAsMeshData(device, snap.allBatches, snap.scopeIndices ? { modelIndices: snap.scopeIndices } : {});
          if (options?.isCurrent && !options.isCurrent()) return undefined as T;
          assertGpuSnapshotCurrent(snap);
        }
      }
    }
    if (options?.isCurrent && !options.isCurrent()) return undefined as T;
    // 'skip': the caller reads them itself. 'unread': it should not need them, and fails if it does after all.
    const stored = options?.stored === 'skip' ? 'skip' : options?.stored !== 'unread' && bound ? await readStoredModels(bound) : undefined;
    if (options?.isCurrent && !options.isCurrent()) return undefined as T;
    if (!geometryReleased(residentGeometry, scope)) return await whileBound(bound, () => run({ prepared: null, scope, gpuMeshes, stored }));
    const { prepareReleasedExport } = await import('@/lib/geometry-backing/export-readback');
    if (options?.isCurrent && !options.isCurrent()) return undefined as T;
    const prepared = await prepareReleasedExport(getViewerState(), scene, scope, undefined, (id) => assertBoundInPlace(bound, id));
    if (options?.isCurrent && !options.isCurrent()) return undefined as T;
    if (gpuSnap) assertGpuSnapshotCurrent(gpuSnap);
    return await whileBound(bound, () => run({ prepared, scope, gpuMeshes, stored }));
  } finally {
    finish();
  }
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { isEntityVisible, DEFAULT_GHOST_ALPHA, DEFAULT_MIN_CAST_ALPHA } from '@ifc-lite/renderer';
import { getGlobalRenderer } from '../../hooks/useBCF.js';
import { instancedModelRangeOf, withInstancedMeshes, withReleasedExportGeometry, type ReleasedExportContext } from '../../utils/instancedExport.js';
import { useViewerStore, type FederatedModel, type ViewerState } from '@/store';
import { drawsStoredMeshes, keepsFlatMeshesStored } from '../geometry-backing/stored-flat-meshes';
import { storedShapesDisplaced } from '../geometry-backing/stored-shapes-frame';
import { hasRetainedGpuParametricBlobs } from '@/store/gpuParametricQueue';
import { modelIndices } from '../model-placement/model-indices';
import { buildMergedGLB } from './cesium-glb.js';
import { bakeGlobeTiles } from './globe-glb.js';
import type { GeoMapping } from './geo-warp.js';
import { displayedTranslation, type PlacementState } from '../model-placement/state';

/** Locks, anchor picks and no-op previews do not alter the world-view GLB. */
export function cesiumPlacementKey(state: PlacementState): string {
  const ids = new Set([...state.placements.keys(), ...(state.preview?.modelIds ?? [])]);
  return JSON.stringify([...ids].sort().flatMap((id) => {
    const delta = displayedTranslation(state, id);
    return delta.some((value) => value !== 0) ? [[id, delta]] : [];
  }));
}

/** The visible models whose flat meshes stay in a stored copy, and whether each is still in place there. */
export function storedModelsKey(state: Pick<ViewerState, 'models' | 'modelPlacement'>): string {
  return [...state.models.values()].filter(drawsStoredMeshes)
    .map((model) => `${model.id}${storedShapesDisplaced(state, model) ? '~' : ''}`).join('|');
}

const hiddenModels = ({ models }: Pick<ViewerState, 'models'>) => [...models.values()].filter((model) => model.visible === false);

/** The models switched off in the model tree. A change of them changes no count when their shapes are all instanced (#14811). */
export function hiddenModelsKey(state: Pick<ViewerState, 'models'>): string {
  return hiddenModels(state).map((model) => model.id).join('|');
}

/** Whether a visible model has instanced shapes: they are in no mesh list, and can be all there is to show (#14811). */
export function drawsInstancedShapes(state: Pick<ViewerState, 'models'>): boolean {
  const indices = modelIndices(state.models), off = new Set(hiddenModels(state).map((model) => indices.get(model.id)));
  return getGlobalRenderer()?.getScene()?.getInstancedModelIndices?.().some((index) => !off.has(index)) ?? false;
}

/** Everything the world-view GLB is a function of. */
export interface CesiumModelGLBInput {
  /** Every mesh in memory, hidden ones too: a reopened model's edited element is recognised by them (#14770). */
  geometryResult: GeometryResult;
  /** Build this model alone, whatever else is loaded; absent: every visible model. */
  modelId?: string;
  /** What the class toggles hide, on top of the two sets below; `version` moves with its content. */
  typeHidden?: { readonly ids: ReadonlySet<number>; readonly version: number };
  /** Store counter for in-place mesh mutation (a gizmo move rewrites positions
   *  in the SAME arrays, moving no count). */
  geometryContentVersion: number;
  placementKey?: string;
  /** Hide/isolate exactly as the renderer receives them, in federated global
   *  id space — the same space flat and instanced mesh ids use (#1912). */
  hiddenIds: ReadonlySet<number> | null | undefined;
  isolatedIds: ReadonlySet<number> | null | undefined;
  /** Version from a `VisibilityEpochTracker` fed those two sets. Content-based,
   *  so it survives both in-place mutation of a set and a fresh Set with equal
   *  content — neither of which an identity check would catch. */
  visibilityVersion: number;
  /**
   * X-Ray context: when non-null, everything NOT in this set renders ghosted.
   * The inverse sense of `isolatedIds` — isolation hides the rest, ghosting
   * fades it. `null` means no X-Ray is active.
   */
  ghostExceptIds: ReadonlySet<number> | null | undefined;
  /** Selection is exempt from ghosting, exactly as in the renderer. */
  selectedIds: ReadonlySet<number> | null | undefined;
  /** Version from a tracker fed the ghost set, for the same reason as
   *  `visibilityVersion`. */
  ghostVersion: number;
}

/**
 * Cheap identity for the mesh set {@link buildCesiumModelGLBParts} would build from.
 * O(1): the in-place-mutation counter, the flat mesh count, the scene's
 * instanced-entity census, and the visibility epoch.
 *
 * The overlay caches the built GLB and must not rebuild it on every camera or
 * globe-anchor change, but counts alone are not enough of a key. Manual model
 * placement is part of the GLB; its displayed-position key changes on moves. Three changes
 * slip past them:
 *
 *  - A geometry batch whose occurrences are ALL instanced adds no flat meshes,
 *    so `meshes.length` reports "unchanged" for a batch that changed the model.
 *    The instanced-entity census catches that one.
 *  - An in-place edit (a gizmo move rewrites positions in the SAME arrays)
 *    changes no count at all. `geometryContentVersion` catches that one.
 *  - Hiding or isolating changes which meshes belong in the GLB while every
 *    count above holds still. `visibilityVersion` catches that one, and the
 *    class toggles' own version theirs.
 *  - A reopened model has no flat mesh to count (#14770): {@link storedModelsKey}.
 *  - Nor has a model of instanced shapes alone (#14811): {@link hiddenModelsKey}.
 */
export function cesiumModelGLBKey(input: CesiumModelGLBInput, globe?: CesiumGlobeBake | null): string {
  const instancedEntities = getGlobalRenderer()?.getScene()?.getInstancedEntityCount() ?? 0;
  const state = useViewerStore.getState();
  const key = [
    input.geometryContentVersion,
    input.placementKey ?? '[]',
    input.geometryResult.meshes.length,
    instancedEntities,
    input.visibilityVersion,
    input.ghostVersion,
    input.typeHidden?.version ?? 0,
    storedModelsKey(state),
    hiddenModelsKey(state),
  ].join(':');
  // An Exact GLB is baked from the georeference, so a georeference change
  // rebuilds it; an Anchor GLB keeps its key and only its matrix moves.
  return globe ? `${key}:${globe.key}` : key;
}

/**
 * Build the GLB the Cesium world view loads: the COMPLETE model, filtered to
 * what the viewport is actually drawing.
 *
 * Two things this has to get right, both of them bugs that shipped:
 *
 *  - **Completeness (#2558).** `geometryResult.meshes` is only part of the
 *    model. GPU-instanced occurrences render from compact shards and are
 *    deliberately absent from that flat list, as `utils/instancedExport.ts`
 *    documents. Handing it straight to `buildMergedGLB` dropped every repeated
 *    occurrence — 9,950 of 18,555 meshes on the model from #2558, a tower's
 *    whole curtain-wall facade, leaving bare floor slabs on the map.
 *  - **Visibility (#2578).** The world view renders through its own glTF
 *    pipeline, so it does not inherit the renderer's per-frame hide/isolate
 *    filtering. It honoured type visibility (the flat list arrives
 *    pre-filtered) but not hide or isolate, so a hidden element stayed on the
 *    map. Both halves are now filtered with `isEntityVisible`, the same rule
 *    the flat and instanced draw paths answer with.
 *
 * `withInstancedMeshes` gets `null` (no per-model filter) because — unlike the
 * per-model exporters that share it — the world view renders the whole merged
 * federation. Its mesh list already spans every visible model, and shard entity
 * ids are re-homed onto their owning model's id space at upload (#1912) — every
 * visible model's instanced occurrences belong in this merged view, not just the
 * primary's (GPU instancing stopped being primary-only on 2026-08-06, #2255).
 * The scene keeps a hidden model's templates and only masks them (#4428), so
 * `prepareVisibleMeshes` drops those here (#14811).
 */
/** A native Cesium Model has one shadow policy for all its primitives. */
export interface CesiumModelGLBPart {
  glb: Uint8Array;
  castsShadows: boolean;
}

/** An Exact-placement bake: the mapping and the plan key that identifies it. */
export interface CesiumGlobeBake {
  mapping: GeoMapping;
  key: string;
}

/**
 * Split by the same MATERIAL-alpha policy as the WebGPU shadow pass (#7562).
 * Classify before ghost styling: X-Ray must not erase opaque wall shadows.
 * Each canonical visible mesh belongs to exactly one part, including instanced
 * occurrences and federated meshes; opaque window frames stay in the caster.
 */
export function buildCesiumModelGLBParts(input: CesiumModelGLBInput, globe?: CesiumGlobeBake | null, context?: ReleasedExportContext): {
  parts: CesiumModelGLBPart[];
  key: string;
} {
  const visible = prepareVisibleMeshes(input, context);
  const casting: MeshData[] = [];
  const receiving: MeshData[] = [];
  for (const mesh of visible) {
    if (!mesh.positions?.length || !mesh.indices?.length) continue;
    ((mesh.color?.[3] ?? 1) >= DEFAULT_MIN_CAST_ALPHA ? casting : receiving).push(mesh);
  }
  const parts: CesiumModelGLBPart[] = [];
  for (const [meshes, castsShadows] of [[casting, true], [receiving, false]] as const) {
    if (!meshes.length) continue;
    const styled = applyGhostAlpha(meshes, input.ghostExceptIds, input.selectedIds);
    if (!globe) {
      parts.push({ glb: buildMergedGLB(styled), castsShadows });
      continue;
    }
    // Exact placement: one GLB per tile, positions in anchor ENU relative to the tile centre.
    const tiles = bakeGlobeTiles(styled, globe.mapping);
    if (!tiles) throw new Error('globe placement: the model could not be projected point by point');
    for (const tile of tiles) parts.push({ glb: buildMergedGLB(tile.meshes, tile.translation), castsShadows });
  }
  return { parts, key: cesiumModelGLBKey(input, globe) };
}

/**
 * The models a world-view build reads (#10264 r4647377537): the owners of the flat meshes in its (merged,
 * visibility-filtered) geometry, plus any model with no flat meshes of its own (all-instanced), which the
 * view may still show. A released model outside the view needs no readback, so its missing or incomplete
 * backing cannot refuse or skew this build. `undefined` (unscoped, as before) when an owner cannot be told.
 */
export function cesiumModelScope(geometryResult: GeometryResult,
  models: ReadonlyMap<string, { visible?: boolean; geometryResult?: { meshes: readonly MeshData[] } | null }> = useViewerStore.getState().models): string[] | undefined {
  if (models.size === 0) return undefined;
  const byIndex = new Map([...modelIndices(models as never)].map(([id, index]) => [index, id]));
  const sole = models.size === 1 ? [...models.keys()][0] : undefined;
  const scope = new Set<string>();
  for (const mesh of geometryResult.meshes) {
    const owner = mesh.modelIndex !== undefined ? byIndex.get(mesh.modelIndex) : sole;
    if (owner === undefined) return undefined;
    scope.add(owner);
  }
  for (const [id, model] of models) {
    if (model.visible === false) continue;
    if (!model.geometryResult?.meshes.length || hasRetainedGpuParametricBlobs(id) || keepsFlatMeshesStored(model as FederatedModel)) scope.add(id);
  }
  return [...scope];
}

/**
 * Build the world-view GLB parts, reading back exactly the released models the view shows. An edit meanwhile does not
 * refuse it: one that changes what is shown starts the next build, and after any other this one would be missing (#14770).
 */
export function buildCesiumModelForView(input: CesiumModelGLBInput, globe?: CesiumGlobeBake | null): Promise<{ parts: CesiumModelGLBPart[]; key: string }> {
  return withReleasedExportGeometry((context) => buildCesiumModelGLBParts(input, globe, context),
    input.modelId === undefined ? cesiumModelScope(input.geometryResult) : [input.modelId], undefined, { ignoreEdits: true });
}

function prepareVisibleMeshes(input: CesiumModelGLBInput, context?: ReleasedExportContext): MeshData[] {
  const { modelId } = input;
  const state = useViewerStore.getState();
  const complete = withInstancedMeshes(input.geometryResult, modelId === undefined ? null : instancedModelRangeOf(modelId, state.models), context);
  const indices = modelIndices(state.models);
  const off = new Set(modelId === undefined ? hiddenModels(state).map((model) => indices.get(model.id)) : []);
  const shown = off.size ? complete.meshes.filter((mesh) => mesh.modelIndex === undefined || !off.has(mesh.modelIndex)) : complete.meshes;
  // Only now: the stored shapes have to be hidden too, and a hidden edited one must have replaced its stored one first.
  const hidden = input.typeHidden?.ids;
  const drawn = hidden?.size ? shown.filter((mesh) => !hidden.has(mesh.expressId)) : shown;
  return filterVisibleMeshes(drawn, input.hiddenIds, input.isolatedIds);
}

/**
 * Fade everything outside the X-Ray context set, the way the renderer does.
 *
 * The rule is the renderer's, restated only because the world view builds its
 * own glTF and cannot inherit the render pass: everything not in
 * `ghostExceptIds` drops to `DEFAULT_GHOST_ALPHA` — the constant this imports
 * rather than a second literal — and the current selection is exempt. RGB is
 * untouched; ghosting is an alpha change only.
 *
 * Returns the input untouched when no X-Ray is active, which is the common
 * case, so nothing is copied for nothing.
 *
 * GPU-instanced occurrences ARE ghosted here, and that is a deliberate
 * divergence from the viewport, which does not: `Scene.setInstancedVisibility`
 * takes only the hide and isolate sets, so an instanced facade panel stays
 * solid there while everything around it fades. That is the viewport being
 * wrong rather than the map — the user asked to X-ray everything outside the
 * focus, and a solid facade in front of a ghosted building answers a question
 * nobody asked. Replicating it to stay symmetrical would mean copying a defect.
 * Filed against the renderer separately; when it is fixed the two agree again.
 */
function applyGhostAlpha(
  meshes: readonly MeshData[],
  ghostExceptIds: ReadonlySet<number> | null | undefined,
  selectedIds: ReadonlySet<number> | null | undefined,
): MeshData[] {
  if (ghostExceptIds == null) return meshes as MeshData[];
  return meshes.map((m) => {
    if (ghostExceptIds.has(m.expressId) || selectedIds?.has(m.expressId)) return m;
    const [r, g, b] = m.color ?? [0.7, 0.7, 0.7, 1];
    return { ...m, color: [r, g, b, DEFAULT_GHOST_ALPHA] as [number, number, number, number] };
  });
}

/** No-op (and no copy) when neither filter is active — the common case. */
function filterVisibleMeshes(
  meshes: readonly MeshData[],
  hiddenIds: ReadonlySet<number> | null | undefined,
  isolatedIds: ReadonlySet<number> | null | undefined,
): MeshData[] {
  const hiding = hiddenIds != null && hiddenIds.size > 0;
  const isolating = isolatedIds != null;
  if (!hiding && !isolating) return meshes as MeshData[];
  return meshes.filter((m) => isEntityVisible(m.expressId, hiddenIds, isolatedIds));
}

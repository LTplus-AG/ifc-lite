/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Gather everything the to-scale 3D-view PDF export needs from the live viewer
 * — store state, renderer camera, viewport canvas — in one place (#2042).
 *
 * DEFECT CLASS — an export that draws a different model from the screen.
 * Two ways that happens, and both are folded here rather than at the
 * call site:
 *
 *  1. **The instanced half goes missing** (#2558). GPU-instanced occurrences
 *     never appear in `geometryResult.meshes`; the Cesium world view read that
 *     list straight and silently dropped a tower's whole curtain wall. Every
 *     model's meshes therefore go through `withInstancedMeshes`, the one
 *     sanctioned materializer, BEFORE anything filters them.
 *  2. **Only half the isolation is applied.** Storey selection and the class
 *     filter live in `ViewportContainer`'s `computedIsolatedIds` memo, which is
 *     prop-drilled down the viewport tree and cannot be reached from a toolbar
 *     dialog. Reading the store's `isolatedEntities` alone would print every
 *     storey while the screen shows one, so this resolves the full allowlist
 *     through `computeIsolationFilterSet` — the shared derivation, not a
 *     restatement of it.
 *
 * The camera is read once, imperatively, at the moment this is called: it is
 * not store state, so nothing re-renders when the user orbits. Callers refresh
 * it when the dialog opens and whenever a store input changes; a camera moved
 * WHILE the dialog is open is not reflected until then, which is the same
 * contract every other snapshot-style export in the viewer has.
 */

import { resolveViewHiddenEntities, retypedClasses } from '@/lib/visibility/structural-view';
import type { CoordinateInfo, GeometryResult, MeshData } from '@ifc-lite/geometry';
import { getGlobalCanvas, getGlobalRenderer } from '@/hooks/useBCF';
import { resolveBoxSectionInputs, resolveExtraSectionInputs, resolveSectionInput } from '@/lib/section/section-plane-inputs';
import { editsNow, shapesEditedSince, type EditsThen } from '@/lib/geometry-backing/shape-edits';
import { ModelShapesChangedError } from '@/lib/geometry-backing/stored-flat-meshes';
import { placementSnapshot, placementSnapshotIsCurrent } from '@/lib/model-placement/placement-snapshot';
import { selectModelMeshes } from '@/lib/type-view-visibility';
import { computeIsolationFilterSet } from '@/store/basketVisibleSet';
import { clippingSectionPlanes } from '@/store/section-active';
import { withInstancedMeshes, type InstancedModelRange, type ReleasedExportContext } from '@/utils/instancedExport';
import type { useViewerStore } from '@/store';
import type { ViewMeshInput } from './collect-view-meshes';
import type { ViewCameraSnapshot } from './generate-view-pdf';
import type { ViewSectionResolveInput } from './view-section-plane';

type ViewerState = ReturnType<typeof useViewerStore.getState>;

export interface ViewPdfSource {
  /** Mesh set + every visibility channel, ready for `collectViewMeshes`. */
  view: ViewMeshInput;
  /** `null` when no renderer camera exists yet (nothing loaded / no WebGPU). */
  camera: ViewCameraSnapshot | null;
  /** `null` when no section cut is active, or when its bounds are unknown. */
  section: ViewSectionResolveInput | null;
  /** The other cutting planes that are on (#7545): the sheet is what all of them keep. */
  extraSections: ViewSectionResolveInput[];
  /** True when the user HAS a cut enabled, even if `section` could not resolve. */
  sectionEnabled: boolean;
  /** The drawn models as they were read, for {@link assertViewPdfSourceCurrent}. */
  drawn: readonly DrawnModel[];
  /** Viewport height in CSS pixels, for the "as displayed" scale. `null` when unknown. */
  canvasCssHeightPx: number | null;
}

/** The models the sheet draws, so that one it does not draw is not read and cannot refuse it (#14770); undefined for the legacy single model. */
export function viewPdfModelIds(state: Pick<ViewerState, 'models'>): string[] | undefined {
  if (state.models.size === 0) return undefined;
  return [...state.models.values()].filter((model) => model.visible && model.geometryResult).map((model) => model.id);
}

/** `frame` is a new object after every rewrite of the meshes in place (a turn, a move to a shared frame, a re-alignment). */
interface DrawnModel {
  id: string; name: string; meshes: readonly MeshData[]; count: number; frame: CoordinateInfo;
  place: ReturnType<typeof placementSnapshot>; edits: EditsThen;
}

function drawnModels(state: ViewerState): DrawnModel[] {
  return (viewPdfModelIds(state) ?? []).flatMap((id) => {
    const model = state.models.get(id), geometry = model?.geometryResult;
    return geometry ? [{ id, name: model.name, meshes: geometry.meshes, count: geometry.meshes.length, frame: geometry.coordinateInfo,
      place: placementSnapshot(state, [id], false), edits: editsNow(state, id) }] : [];
  });
}

/**
 * Refuse a sheet whose models were closed, loaded again, turned, moved or edited in a way that can change a shape since
 * the source was read (#14770): it would show them as they were, or half of each, because a turn rewrites the meshes
 * the sheet is drawn from. Property edits, which arrive all the time in a shared session, do not count.
 * Each drawn model by its own state: `geometryContentVersion` also counts the changes of models the sheet does not show.
 */
export function assertViewPdfSourceCurrent({ drawn }: ViewPdfSource, state: ViewerState): void {
  for (const { id, name, meshes, count, frame, place, edits } of drawn) {
    const now = state.models.get(id)?.geometryResult;
    if (now?.meshes !== meshes || now.meshes.length !== count || now.coordinateInfo !== frame || shapesEditedSince(edits, state, id)
      || !placementSnapshotIsCurrent(place, state)) throw new ModelShapesChangedError({ name });
  }
}

/** Read the current viewport state into one plain, testable bundle. */
export function readViewPdfSource(state: ViewerState, context?: ReleasedExportContext): ViewPdfSource {
  const meshes = gatherDrawnMeshes(state, context);
  const camera = readCameraSnapshot();
  const canvas = getGlobalCanvas();

  return {
    view: {
      meshes,
      // `withInstancedMeshes` has ALREADY folded the instanced occurrences into
      // the list above. Handing them over a second time here would draw every
      // instanced element twice, so this is empty BY CONSTRUCTION, not by
      // omission — the #2558 guard is satisfied upstream in `gatherDrawnMeshes`.
      instancedMeshes: [],
      hiddenEntities: resolveViewHiddenEntities(state),
      isolatedEntities: state.isolatedEntities,
      computedIsolatedIds: computeIsolationFilterSet(state),
      typeVisibility: state.typeVisibility, structuralViewMode: state.structuralViewMode,
      retypedClasses: retypedClasses(state),
      // Invisible models contribute no meshes at all (they are dropped in
      // `gatherDrawnMeshes`, mirroring `mergedGeometryResult`), so there is no
      // per-index gate left to apply.
      modelVisibility: null,
    },
    camera,
    drawn: drawnModels(state),
    section: resolveSectionInput(state),
    // The box clips the sheet like a plane does, by its six faces (#7545).
    extraSections: [...resolveExtraSectionInputs(state), ...resolveBoxSectionInputs(state)],
    sectionEnabled: clippingSectionPlanes(state).length > 0,
    canvasCssHeightPx: canvas ? canvas.clientHeight : null,
  };
}

/**
 * Every visible model's real-building geometry, instanced occurrences included,
 * in federated global-id space.
 *
 * `selectModelMeshes` drops type-library geometry for the same reason the 2D
 * drawing pipeline does: a printed drawing draws the building, never the type
 * library (#2058).
 */
function gatherDrawnMeshes(state: ViewerState, context?: ReleasedExportContext): MeshData[] {
  const results: {
    geometry: GeometryResult;
    instancedModelRange: InstancedModelRange | null;
  }[] = [];

  if (state.models.size > 0) {
    for (const model of state.models.values()) {
      if (!model.visible || !model.geometryResult) continue;
      // Every model can carry GPU-instanced occurrences since #2255
      // (2026-08-06) — scope `withInstancedMeshes` to THIS model's bracket so
      // a federation of N models doesn't splice every other model's instanced
      // entities into this one's drawn set (#2865/#2878 follow-up).
      results.push({
        geometry: model.geometryResult,
        instancedModelRange: { modelId: model.id, idOffset: model.idOffset ?? 0, maxExpressId: model.maxExpressId ?? 0 },
      });
    }
  } else if (state.geometryResult) {
    // The legacy single-model slot is provably the sole model loaded — nothing
    // else to wrongly include, so `null` (no filter) is correct.
    results.push({ geometry: state.geometryResult, instancedModelRange: null });
  }

  const meshes: MeshData[] = [];
  for (const { geometry, instancedModelRange } of results) {
    // Appended one at a time, NOT `push(...meshes)`: the argument count would
    // be one model's whole mesh list, which on a large federated model can
    // exceed the engine's maximum argument count and throw a RangeError. Same
    // failure mode as `clipMeshesToHalfSpace` in packages/drawing-2d.
    for (const mesh of selectModelMeshes(withInstancedMeshes(geometry, instancedModelRange, context).meshes)) {
      meshes.push(mesh);
    }
  }
  return meshes;
}

/** The live camera pose + projection, or `null` when there is no renderer. */
export function readCameraSnapshot(): ViewCameraSnapshot | null {
  const camera = getGlobalRenderer()?.getCamera();
  if (!camera) return null;
  return {
    position: camera.getPosition(),
    target: camera.getTarget(),
    up: camera.getUp(),
    projectionMode: camera.getProjectionMode(),
  };
}

/** `Camera.getOrthoSize()` / `getDistance()` / `getFOV()`, for the displayed scale. */
export interface ViewZoomSnapshot {
  orthoSize: number;
  distance: number;
  fovRadians: number;
}

export function readViewZoom(): ViewZoomSnapshot | null {
  const camera = getGlobalRenderer()?.getCamera();
  if (!camera) return null;
  return {
    orthoSize: camera.getOrthoSize(),
    distance: camera.getDistance(),
    fovRadians: camera.getFOV(),
  };
}

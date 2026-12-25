/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Section configuration, cut visibility/annotation filters, outline-provider
 * setup, and post-cut overlay helpers extracted from `useDrawingGeneration.ts`.
 */

import type { IfcDataStore, IfcSourceBytes } from '@ifc-lite/parser';
import type { SpatialHierarchy } from '@ifc-lite/data';
import {
  createSectionConfig,
  currentFloorBands,
  StoreyFloorLevels,
  type Drawing2DGenerator,
  type ProfileEntry,
  type SectionConfig,
} from '@ifc-lite/drawing-2d';
import { ensureWasmExtras, type GeometryResult, type MeshData } from '@ifc-lite/geometry';
import * as IfcWasm from '@ifc-lite/wasm';
import { customPlaneCenter, toGlobalIdFromModels, useViewerStore } from '@/store';
import type { StructuralViewMode } from '@/store/types';
import type { TypeVisibilityGate } from '@/store/typeVisibilityFilter';
import type { SymbolicDrawingLine } from '@/lib/overlay-parse/symbolic-drawing-lines.js';
import { drawingWithMaterialLayerFills } from '@/lib/drawing/material-layer-fills';
import { singleMaterialCutKey } from '@/lib/drawing/single-material-cut-key';
import { annotationSlab, symbolicAxisRange } from './annotationSlab.js';
import { AXIS_MAP } from './drawingSectionAxis.js';
import { waitForDrawingDependency } from './drawingRequestQueue.js';
import { createMeshOutlineProvider, type MeshOutline2dFn } from './meshOutlineProvider.js';
import { assertInstancedReady } from '@/lib/drawing/drawing-instanced-presence';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { composeHybridDrawing } from './drawingHybridCompose.js';

type LiveDrawingGeometry = Awaited<ReturnType<(typeof import('@/lib/drawing/drawing-geometry-context'))['liveDrawingGeometry']>>;
import type {
  DrawingDisplayOptionsInput,
  DrawingSectionPlaneInput,
  DrawingStoreyFloorsCacheEntry,
} from './drawingGenerationTypes.js';

// The winding-robust Rust `meshOutline2d` binding (issue #979) is gitignored →
// CI-built, so reference it defensively: against an older wasm bundle it's
// undefined and projection falls back to the TS mesh silhouette. The wasm
// module is already initialised (the model loaded through it), so the free
// function can be called without a GeometryProcessor instance.
const meshOutline2dFn: MeshOutline2dFn | undefined =
  typeof IfcWasm.meshOutline2d === 'function' ? IfcWasm.meshOutline2d : undefined;

/**
 * Compute axis, cut position, storey-scoped projection bands, and full
 * `SectionConfig` (including face-picked custom plane basis when present).
 */
export async function resolveDrawingSectionConfig(params: {
  sectionPlane: DrawingSectionPlaneInput;
  displayOptions: DrawingDisplayOptionsInput;
  geometryResult: GeometryResult;
  geometry: LiveDrawingGeometry;
  modelMesh: Parameters<LiveDrawingGeometry['source']>[0];
  meshless: boolean;
  symbolicLines: SymbolicDrawingLine[];
  projectionOn: boolean;
  boundedProjection: boolean;
  manualDepth: number | null | undefined;
  modelsSize: number;
  combinedIsolatedIds: Set<number> | null;
  computedIsolatedIds: Set<number> | null | undefined;
  spatialHierarchy: SpatialHierarchy | undefined;
  storeyFloorsCache: WeakMap<GeometryResult, DrawingStoreyFloorsCacheEntry>;
}): Promise<{ axis: 'x' | 'y' | 'z'; position: number; config: SectionConfig }> {
  const {
    sectionPlane, displayOptions, geometryResult, geometry, modelMesh, meshless,
    symbolicLines, projectionOn, boundedProjection, manualDepth, modelsSize,
    combinedIsolatedIds, computedIsolatedIds, spatialHierarchy: sh, storeyFloorsCache,
  } = params;

  const axis = AXIS_MAP[sectionPlane.axis];
  const [axisMin, axisMax] = symbolicAxisRange(geometryResult.coordinateInfo.shiftedBounds, axis, meshless, symbolicLines);
  const position = axisMin + (sectionPlane.position / 100) * (axisMax - axisMin);
  const maxDepth = (axisMax - axisMin) * 0.5;

  // Construction-projection bands (issue #979 + current-floor follow-up).
  // Floor at 1mm so degenerate zero-extent models do not produce 0-width bands.
  const fullExtent = Math.max(axisMax - axisMin, 1e-3);
  let belowDepth = fullExtent;
  let aboveDepth = fullExtent;

  // Auto-scope to the current floor only on a single-model, single-building plan
  // cut with no active isolation (empty non-null computedIsolatedIds still counts
  // as active isolation) and populated spatialHierarchy.
  const canScopeFloor =
    projectionOn &&
    sectionPlane.axis === 'down' &&
    !sectionPlane.custom &&
    modelsSize <= 1 &&
    combinedIsolatedIds === null &&
    computedIsolatedIds == null &&
    sh !== undefined &&
    sh.byBuilding.size <= 1;
  if (canScopeFloor && sh) {
    const cached = storeyFloorsCache.get(geometryResult);
    const floorsCurrent = cached?.elementToStorey === sh.elementToStorey;
    let floors = cached?.floors ?? [];
    if (!floorsCurrent) {
      const levels = new StoreyFloorLevels(sh.elementToStorey);
      for await (const batch of geometry.source(modelMesh, { instanced: false }).pass('geometry')) levels.add(batch);
      floors = levels.floors();
      storeyFloorsCache.set(geometryResult, { floors, elementToStorey: sh.elementToStorey });
    }
    if (floors.length >= 2) {
      // `currentFloorBands` returns geometric depths; flip swaps below/above slots.
      const bands = currentFloorBands(floors, position, axisMin, axisMax);
      belowDepth = sectionPlane.flipped ? bands.above : bands.below;
      aboveDepth = sectionPlane.flipped ? bands.below : bands.above;
    }
  }

  if (projectionOn && !sectionPlane.custom && sectionPlane.axis !== 'down') {
    belowDepth = Math.max(sectionPlane.flipped ? axisMax - position : position - axisMin, 1e-3);
    aboveDepth = 1e-3;
  }
  if (boundedProjection && typeof manualDepth === 'number') {
    belowDepth = manualDepth;
    if (manualDepth === 0 || sectionPlane.axis !== 'down') aboveDepth = 0;
  }

  const config: SectionConfig = createSectionConfig(axis, position, {
    projectionDepth: boundedProjection ? belowDepth : maxDepth,
    clipProjectionBands: boundedProjection,
    projectionBelowDepth: belowDepth,
    projectionAboveDepth: aboveDepth,
    includeHiddenLines: displayOptions.showHiddenLines,
    scale: displayOptions.scale,
  });
  config.plane.flipped = sectionPlane.flipped;

  // Face-pick custom plane (issue #243): project pickedAt onto the live plane.
  if (sectionPlane.custom) {
    const c = sectionPlane.custom;
    const origin = customPlaneCenter(c);
    config.plane.customPlane = {
      normal:    { x: c.normal[0],   y: c.normal[1],   z: c.normal[2]   },
      distance:  c.distance,
      origin:    { x: origin[0],     y: origin[1],     z: origin[2]     },
      tangent:   { x: c.tangent[0],  y: c.tangent[1],  z: c.tangent[2]  },
      bitangent: { x: c.bitangent[0], y: c.bitangent[1], z: c.bitangent[2] },
    };
  }

  return { axis, position, config };
}

/**
 * Build mesh/annotation visibility filters and local-to-global ID mapping for
 * a section cut.
 */
export function buildDrawingCutFilters(params: {
  drawingMeshFilter: (typeof import('@/lib/drawing/drawing-geometry-context'))['drawingMeshFilter'];
  meshes: MeshData[];
  typeVisibility: TypeVisibilityGate;
  structuralViewMode: StructuralViewMode;
  retypedClasses: ReadonlyMap<number, string>;
  combinedHiddenIds: Set<number>;
  combinedIsolatedIds: Set<number> | null;
  computedIsolatedIds: Set<number> | null | undefined;
  sectionPlane: DrawingSectionPlaneInput;
  axis: 'x' | 'y' | 'z';
  position: number;
  annotationViewDepth: number;
  symbolicStore: { source: IfcSourceBytes } | null;
}) {
  const {
    drawingMeshFilter, meshes, typeVisibility, structuralViewMode, retypedClasses,
    combinedHiddenIds, combinedIsolatedIds, computedIsolatedIds,
    sectionPlane, axis, position, annotationViewDepth, symbolicStore,
  } = params;
  const keep = drawingMeshFilter({
    meshes,
    typeVisibility,
    structuralViewMode,
    retypedClasses,
    hiddenIds: combinedHiddenIds,
    isolatedIds: combinedIsolatedIds,
    computedIsolatedIds,
  });
  const inAnnotationSlab = annotationSlab(sectionPlane, axis, position, annotationViewDepth);
  const liveModels = useViewerStore.getState().models;
  const symbolicModelId = [...liveModels].find(([, m]) => m.ifcDataStore === symbolicStore)?.[0];
  const toGlobal = (id: number) => symbolicModelId ? toGlobalIdFromModels(liveModels, symbolicModelId, id) : id;
  // A plan's curve-only IfcAnnotation is never cut: the slab plus the meshes' hiding, isolation
  // and class visibility scope it (#12725).
  const annotationInPlan = (line: SymbolicDrawingLine) => line.ifcType === 'IfcAnnotation' && axis === 'y' && !sectionPlane.custom
    && line.entityId !== undefined && keep({ expressId: toGlobal(line.entityId), ifcType: line.ifcType, geometryClass: 0 });
  return { keep, inAnnotationSlab, toGlobal, annotationInPlan };
}

/**
 * Winding-robust outline provider for non-extruded geometry (roofs, stairs,
 * site). Undefined when projection is off or the binding isn't in this wasm
 * build → the generator falls back to the TS mesh silhouette.
 */
export async function resolveDrawingOutlineProvider(
  projectionOn: boolean,
  signal: AbortSignal,
  isCurrent: () => boolean,
): Promise<{ cancelled: boolean; outlineProvider: ReturnType<typeof createMeshOutlineProvider> | undefined }> {
  if (!projectionOn || typeof meshOutline2dFn !== 'function') {
    return { cancelled: false, outlineProvider: undefined };
  }
  const extrasOk = await waitForDrawingDependency(ensureWasmExtras().then(() => true), signal).catch((error: unknown) => {
    console.warn('[useDrawingGeneration] WASM extras unavailable; using TS silhouette fallback:', error);
    return false;
  });
  if (!isCurrent()) return { cancelled: true, outlineProvider: undefined };
  return {
    cancelled: false,
    outlineProvider: extrasOk ? createMeshOutlineProvider(meshOutline2dFn) : undefined,
  };
}

/**
 * Run the generator cut stage, compose hybrid symbolic lines, and attach grid
 * and storey level markers. Returns `null` if superseded mid-await.
 */
export async function executeDrawingCutAndOverlays(params: {
  generator: Drawing2DGenerator;
  geometry: LiveDrawingGeometry;
  geometryResult: GeometryResult;
  config: SectionConfig;
  axis: 'x' | 'y' | 'z';
  position: number;
  sectionPlane: DrawingSectionPlaneInput;
  keep: Parameters<LiveDrawingGeometry['source']>[0];
  projectionOn: boolean;
  projectionProfiles: ProfileEntry[];
  symbolicLines: SymbolicDrawingLine[];
  gridSymbolicLines?: SymbolicDrawingLine[];
  entitiesWithSymbols: Set<number>;
  inAnnotationSlab: (line: SymbolicDrawingLine) => boolean;
  annotationInPlan: (line: SymbolicDrawingLine) => boolean;
  toGlobal: (id: number) => number;
  combinedHiddenIds: Set<number>;
  symbolicStore: { source: IfcSourceBytes } | null;
  ifcDataStore: { source: IfcSourceBytes; spatialHierarchy?: SpatialHierarchy } | null;
  modelPlacement?: ReturnType<typeof useViewerStore.getState>['modelPlacement'];
  instancedAtStart: number;
  signal: AbortSignal;
  isCurrent: () => boolean;
  onProgress: (stage: string, prog: number) => void;
  drawingWithGrid: (typeof import('@/lib/drawing/drawing-with-grid'))['drawingWithGrid'];
}) {
  const {
    generator, geometry, geometryResult, config, axis, position, sectionPlane, keep,
    projectionOn, projectionProfiles, symbolicLines, gridSymbolicLines, entitiesWithSymbols, inAnnotationSlab,
    annotationInPlan, toGlobal, combinedHiddenIds, symbolicStore, ifcDataStore, modelPlacement,
    instancedAtStart, signal, isCurrent, onProgress, drawingWithGrid,
  } = params;

  const outline = await resolveDrawingOutlineProvider(projectionOn, signal, isCurrent);
  if (outline.cancelled) return null;

  // GPU-instanced occurrences are cut like flat geometry, one entity (or bounded read-back group) at a time.
  const planSymbols = (await import('@/lib/drawing/plan-opening-symbols')).planOpeningSymbols(config); // door swings, window frames (#12672)
  // Walls of one plain material carry no `materialId` on their mesh: key them by the model's own association.
  const materialKey = singleMaterialCutKey(useViewerStore.getState(), (ifcDataStore as IfcDataStore | null) ?? null);
  const symbolEntityIds = new Set<number>();
  for (const id of entitiesWithSymbols) symbolEntityIds.add(toGlobal(id));
  const result = drawingWithMaterialLayerFills(await generator.generateFromSource(
    planSymbols.tee(geometry.source(keep, { instanced: true })),
    config,
    {
      // Always classify projection occlusion; Hidden Lines only controls render/export (#6615).
      includeHiddenLines: projectionOn,
      includeProjection: projectionOn,
      includeEdges: projectionOn,
      mergeLines: true,
      // An element drawn from its symbol loses its cut below, so it must not join a neighbour.
      likeCuts: (polygon) => (symbolEntityIds.has(polygon.entityId) ? null : materialKey(polygon)),
      outlineProvider: outline.outlineProvider,
      onProgress,
    },
    projectionOn ? projectionProfiles : undefined,
  )); // layers of one element fill per material (#9296)
  if (!isCurrent()) return null;
  assertInstancedReady(useViewerStore.getState(), getGlobalRenderer(), instancedAtStart);

  let completedDrawing = result;
  let authoredSymbols: ReadonlySet<number> = new Set();
  if (symbolicLines.length > 0 && entitiesWithSymbols.size > 0) {
    const hybrid = composeHybridDrawing({
      result, symbolicLines, flipped: sectionPlane.flipped, custom: !!sectionPlane.custom,
      inAnnotationSlab, annotationInPlan, toGlobal,
    });
    completedDrawing = hybrid.drawing;
    authoredSymbols = hybrid.authoredSymbols;
  }

  const { min, max } = geometryResult.coordinateInfo.shiftedBounds;
  completedDrawing = drawingWithGrid(completedDrawing, gridSymbolicLines ?? symbolicLines, {
    axis, position, flipped: sectionPlane.flipped, custom: !!sectionPlane.custom,
    elevation: { min: min.y, max: max.y }, hiddenIds: combinedHiddenIds, store: symbolicStore as IfcDataStore | null,
    modelPlacement,
  });
  if (ifcDataStore && completedDrawing.config.plane.axis !== 'y') {
    const { drawingWithLevelMarkers } = await import('./drawingLevelMarkers.js');
    if (!isCurrent()) return null;
    assertInstancedReady(useViewerStore.getState(), getGlobalRenderer(), instancedAtStart);
    completedDrawing = drawingWithLevelMarkers(completedDrawing, ifcDataStore as IfcDataStore, geometryResult);
  }
  return { drawing: completedDrawing, planSymbols, authoredSymbols };
}

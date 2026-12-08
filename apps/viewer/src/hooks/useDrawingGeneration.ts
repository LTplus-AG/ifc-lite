/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore, IfcSourceBytes } from '@ifc-lite/parser';

/**
 * useDrawingGeneration - Custom hook for 2D drawing generation logic
 *
 * Extracts the drawing generation pipeline from the 2D drawing view, including:
 * - Section cut generation via Drawing2DGenerator
 * - Symbolic representation parsing and caching
 * - Hybrid drawing creation (symbolic + section cut)
 * - Bounding box alignment for symbolic lines
 * - Auto-generation effects (panel open, overlay enable, geometry change)
 * - Section plane change detection with overlap protection
 */

import { useCallback, useEffect, useRef } from 'react';
import {
  createSectionConfig,
  currentFloorBands,
  StoreyFloorLevels,
  type Drawing2D, type Drawing2DGenerator, type DrawingLine, type SectionConfig, type ProfileEntry,
} from '@ifc-lite/drawing-2d';
import { annotationSlab, symbolicAxisRange } from './annotationSlab.js';
import { useDrawingRequests } from './useDrawingRequests.js';
import { createMeshOutlineProvider, type MeshOutline2dFn } from './meshOutlineProvider.js';
import { type GeometryResult } from '@ifc-lite/geometry';
import { getWholeSourceForWorker, parseProfilesFlat } from '@/lib/overlay-parse/index.js';
import { placedConstructionProfiles } from '@/lib/model-placement/construction-profiles';
import { buildProfileEntries, warnAboutSkippedProfiles } from '@/lib/overlay-parse/profile-entries.js';
import { type SymbolicDrawingLine } from '@/lib/overlay-parse/symbolic-drawing-lines.js';
import type { SpatialHierarchy } from '@ifc-lite/data';
import * as IfcWasm from '@ifc-lite/wasm';
import { customPlaneCenter, toGlobalIdFromModels, useViewerStore } from '@/store';
import { saveGeneratedSectionConfig, consumeRestoredSectionConfig } from './useDrawing2DPersistence.js';
import { buildModelViewIdFilter, modelMeshGate } from '@/lib/type-view-visibility';
import { type TypeVisibilityGate } from '@/store/typeVisibilityFilter';
import { useRetypedClasses } from './useViewerSelectors.js';
import { roomDrawingSymbolic } from '@/lib/collab/room-drawing-symbolic';
import { drawingRenderShift } from './drawingRenderShift.js';
import { useDrawingRtcContext } from './useDrawingRtcContext.js';
import { FIRST_SECTION_PLANE_NAME } from '@/lib/section/section-plane-set';
import { restoredCutPosition } from '@/lib/section/section-distance';
import { usePlanOpeningMetadataSync } from './usePlanOpeningMetadataSync.js';
import { constructionProjectionEnabled } from '@/lib/drawing/construction-projection';
import { drawingWithMaterialLayerFills } from '@/lib/drawing/material-layer-fills';
import { isGeometryHeld } from '@/lib/pick-gating';
import { assertInstancedReady, DrawingGeometryPendingError, drawingHasGeometry, instancedEpoch, useInstancedDrawingRevision } from '@/lib/drawing/drawing-instanced-presence';
import { getGlobalRenderer } from './useBCF.js';
// The winding-robust Rust `meshOutline2d` binding (issue #979) is gitignored →
// CI-built, so reference it defensively: against an older wasm bundle it's
// undefined and projection falls back to the TS mesh silhouette. The wasm
// module is already initialised (the model loaded through it), so the free
// function can be called without a GeometryProcessor instance.
const meshOutline2dFn = (IfcWasm as unknown as { meshOutline2d?: MeshOutline2dFn }).meshOutline2d;

// Axis conversion from semantic (down/front/side) to geometric (x/y/z)
export const AXIS_MAP: Record<'down' | 'front' | 'side', 'x' | 'y' | 'z'> = {
  down: 'y',
  front: 'z',
  side: 'x',
};

/** Inverse of {@link AXIS_MAP} — restoring a persisted `SectionConfig`
 * (world-space `x`/`y`/`z`) back into the store's semantic `sectionPlane`
 * (issue #4153 gap) needs the reverse lookup. */
const AXIS_MAP_REVERSE: Record<'x' | 'y' | 'z', 'down' | 'front' | 'side'> = {
  y: 'down',
  z: 'front',
  x: 'side',
};

// Depth of the slab IN FRONT of the section plane (in shifted-world
// metres) within which IFC annotation/grid primitives are kept. Beyond
// the slab they're culled — matches a typical plan-view "view depth"
// where dimensions for the next storey shouldn't bleed through. The
// shifted-bounds coordinate system the centroids and `position` both
// live in is already in metres (WASM applies `unit_scale` upstream).
export const ANNOTATION_VIEW_DEPTH = 1.2;

// Vertical (front/side) sections project from the cut to the model's far side
// along the cut axis (below), so edge-cut elevations reach the full building (#12699).

interface UseDrawingGenerationParams {
  geometryResult: GeometryResult | null | undefined;
  // `spatialHierarchy` (optional — absent on cache-reopened models) backs the
  // current-floor projection scoping (issue #979 follow-up). The runtime
  // already passes the full DataStore from `useIfc()`, so this is a pure type
  // widen, not new prop threading.
  ifcDataStore: { source: IfcSourceBytes; spatialHierarchy?: SpatialHierarchy } | null;
  /**
   * Section plane state. `custom` is the optional face-pick override
   * (issue #243); when set the cutter cuts on that arbitrary plane and
   * the cap basis flows from `custom.tangent`/`bitangent` so the cap
   * silhouette lands precisely on the tilted plane.
   */
  sectionPlane: {
    axis: 'down' | 'front' | 'side';
    position: number;
    flipped: boolean;
    custom?: {
      normal:    [number, number, number];
      distance:  number;
      pickedAt:  [number, number, number];
      tangent:   [number, number, number];
      bitangent: [number, number, number];
    };
  };
  displayOptions: { showHiddenLines: boolean; useSymbolicRepresentations: boolean; show3DOverlay: boolean; scale: number; showConstructionProjection: boolean | null; constructionProjectionDepth?: number | null };
  /**
   * Class-level Visibility toggles (Spaces, Site, Virtual Elements, Spatial Zones,
   * Annotations); global (not 3D-only; see `drawingMeshFilter`, #2060). Openings
   * never reach the drawing; see drawing-2d `feature-elements.ts` (#12561).
   */
  typeVisibility: TypeVisibilityGate;
  combinedHiddenIds: Set<number>;
  combinedIsolatedIds: Set<number> | null;
  computedIsolatedIds?: Set<number> | null;
  models: Map<string, { id: string; visible: boolean; idOffset?: number }>;
  panelVisible: boolean;
  activeTool: string;
  drawing: Drawing2D | null;
  // Store actions
  setDrawing: (d: Drawing2D | null, generatedAt?: UseDrawingGenerationParams['sectionPlane']) => void;
  setDrawingStatus: (s: 'idle' | 'generating' | 'ready' | 'error') => void;
  setDrawingProgress: (p: number, phase: string) => void;
  setDrawingError: (e: string | null) => void;
}

interface UseDrawingGenerationResult {
  generateDrawing: (isRegenerate?: boolean) => Promise<void>;
  doRegenerate: () => Promise<void>;
  isRegenerating: boolean;
}

export function useDrawingGeneration({
  geometryResult,
  ifcDataStore,
  sectionPlane,
  displayOptions,
  typeVisibility,
  combinedHiddenIds,
  combinedIsolatedIds,
  computedIsolatedIds,
  models,
  panelVisible,
  activeTool,
  drawing,
  setDrawing,
  setDrawingStatus,
  setDrawingProgress,
  setDrawingError,
}: UseDrawingGenerationParams): UseDrawingGenerationResult {
  const structuralViewMode = useViewerStore((s) => s.structuralViewMode);
  const retypedClasses = useRetypedClasses();
  const publishDrawingWithPlanSymbols = usePlanOpeningMetadataSync(drawing, setDrawing);
  const symbolicStore = useViewerStore((s) => {
    if (ifcDataStore) return ifcDataStore;
    if (models.size === 0) return null;
    const active = s.activeModelId ? s.models.get(s.activeModelId) : undefined;
    if (active?.visible && active.ifcDataStore) return active.ifcDataStore;
    for (const m of s.models.values()) if (m.visible && m.ifcDataStore) return m.ifcDataStore;
    return null;
  });
  // Subscribe to all provenance channels so pending → standalone/explicit retriggers the drawing.
  const { context: drawingRtcContext, key: drawingRtcContextKey } =
    useDrawingRtcContext(symbolicStore);

  // Cache for symbolic representations - these don't change with section position
  // Only re-parse when model or display options change
  const symbolicCacheRef = useRef<{
    lines: SymbolicDrawingLine[];
    entities: Set<number>;
    sourceId: string | null;
    useSymbolic: boolean;
  } | null>(null);

  // Cache for extracted extruded-solid profiles (issue #979 construction
  // projection). Like symbolic reps these are section-position-independent, so
  // they're parsed once per model and reused across section moves. The
  // extraction and its WASM handle freeing now live in the overlay worker
  // (#2183); what is cached here is `buildProfileEntries` output, whose typed
  // arrays are plain JS-heap copies with no view into any WASM heap.
  const profileCacheRef = useRef<{
    profiles: ProfileEntry[];
    sourceId: string | null;
  } | null>(null);

  // Cache for per-storey floor levels used to scope construction projection to
  // the current floor. Unlike source profiles, these are DISPLAYED mesh-Y
  // values: a placement or geometry edit invalidates them even if the model
  // identity stays unchanged (#4332). Weak keys must not keep an unloaded
  // model's mesh buffers alive while the hidden drawing panel stays mounted.
  const storeyFloorsCacheRef = useRef(new WeakMap<GeometryResult, {
    floors: number[];
    elementToStorey: ReadonlyMap<number, number>;
  }>());

  // Only a single (legacy) model may draw a meshless, annotation-only plan (#12725); a federated
  // meshless model still clears the drawing.
  const symbolicPlanPossible = displayOptions.useSymbolicRepresentations && !!ifcDataStore?.source && models.size === 0;

  const computeDrawing = useCallback(async (isRegenerate = false, isCurrent: () => boolean = () => true) => { if (isGeometryHeld(useViewerStore.getState())) return;
    // An instanced-only model has no flat meshes but still draws (#10264). A single model whose
    // symbolic representations are on may still draw curve-only IfcAnnotation linework, which
    // needs no mesh (#12725): the annotation check below decides once the symbols are parsed.
    const meshless = !!geometryResult?.meshes && !drawingHasGeometry(geometryResult.meshes.length, useViewerStore.getState(), getGlobalRenderer());
    if (!geometryResult?.meshes || (meshless && !symbolicPlanPossible)) {
      // Clear the drawing when no geometry is available (e.g., all models hidden)
      setDrawing(null);
      setDrawingStatus('idle');
      setDrawingError('No visible geometry');
      return;
    }

    // Type-library geometry is dropped (issue #2058) by `drawingMeshFilter` and,
    // for floor scoping, by the same `modelMeshGate`: AC20-FZK-Haus alone
    // carries 32 type templates that would otherwise cut on top of the plan.
    const modelMesh = modelMeshGate(geometryResult.meshes);

    // Mirror of the same gate, keyed by express id, for construction-projection
    // profiles (issue #2070 review): they reach the drawing WITHOUT going
    // through `modelMeshes`, so filtering the mesh list alone left them
    // ungated. See `buildModelViewIdFilter`'s doc comment for why this matters
    // even though today's `extractProfiles` can't produce a type-library id.
    const isModelViewExpressId = buildModelViewIdFilter(geometryResult.meshes);

    // Only show full loading overlay for initial generation, not regeneration
    if (!isRegenerate) {
      setDrawingStatus('generating');
      setDrawingProgress(0, 'Initializing...');
    }

    // Parse symbolic representations if enabled (for hybrid mode)
    // OPTIMIZATION: Cache symbolic data - it doesn't change with section position
    let symbolicLines: SymbolicDrawingLine[] = [];
    let entitiesWithSymbols = new Set<number>();

    // Cache by source identity plus the exact parse frame. Equal byte lengths
    // and sibling federation models are intentionally not interchangeable.
    const modelCacheKey = drawingRtcContextKey;

    const useSymbolic = displayOptions.useSymbolicRepresentations && !!symbolicStore?.source;

    // Check if we can use cached symbolic data
    const cache = symbolicCacheRef.current;
    const cacheValid = cache &&
      cache.sourceId === modelCacheKey &&
      cache.useSymbolic === useSymbolic;

    // A null key means the legacy load has not published whether its mesh
    // frame is explicit or unavailable yet. Generate the cut without symbols
    // for now; the subscribed context transition schedules a clean retry.
    if (useSymbolic && modelCacheKey !== null) {
      if (cacheValid) {
        // Use cached data - FAST PATH
        symbolicLines = cache.lines;
        entitiesWithSymbols = cache.entities;
      } else {
        // Need to parse - only on first load or when model changes
        try {
          if (!isRegenerate) {
            setDrawingProgress(5, 'Parsing symbolic representations...');
          }

          // Runs in the overlay worker so WASM memory is released on settle (#2183); `'all'` renders every product's plan symbol (#12671).
          const symbolic = await roomDrawingSymbolic(symbolicStore!, drawingRtcContext!);
          symbolicLines = symbolic.lines;
          entitiesWithSymbols = symbolic.entities;

          // Cache the parsed data
          symbolicCacheRef.current = {
            lines: symbolicLines,
            entities: entitiesWithSymbols,
            sourceId: modelCacheKey,
            useSymbolic,
          };
        } catch (error) {
          console.warn('Symbolic parsing failed:', error);
          symbolicLines = [];
          entitiesWithSymbols = new Set<number>();
        }
      }
    } else if (!useSymbolic) {
      // Clear cache if symbolic is disabled
      if (cache && cache.useSymbolic) {
        symbolicCacheRef.current = null;
      }
    }

    // Construction projection runs on any CARDINAL cut (plan 'down' + vertical
    // 'front'/'side'), but NOT a face-picked custom plane (the band classifier
    // and outline binding are cardinal-only). Plan and section use different
    // boundaries: plan scopes to the current storey; a vertical section has no
    // "storey", so it projects a bounded view depth behind the cut (see the
    // band computation below). The UI gates the toggle to the same set; the
    // persisted flag can survive a switch to a custom plane, so gate here too.
    const projectionSupported = !sectionPlane.custom;
    const manualDepth = displayOptions.constructionProjectionDepth;
    const boundedProjection = typeof manualDepth === 'number' && Number.isFinite(manualDepth) && manualDepth >= 0;
    const projectionOn = projectionSupported && constructionProjectionEnabled(displayOptions.showConstructionProjection, sectionPlane)
      && (!boundedProjection || manualDepth > 0);

    // ── Construction projection profiles (issue #979) ────────────────────────
    // Extract extruded-area-solid profiles for the clean projection path. Only
    // for PLAN cuts: the profile projector draws a solid's base footprint, which
    // is the plan representation but collapses to a base edge on a vertical
    // section — so front/side cuts use the mesh-silhouette/outline path instead
    // (profiles stay empty → every mesh silhouettes). Cached per model since
    // they don't move with the section. Single-model (modelIndex 0) for now,
    // mirroring the symbolic path's federation limitation.
    const profilesNeeded = projectionOn && !boundedProjection && sectionPlane.axis === 'down';
    let profiles: ProfileEntry[] = [];
    if (profilesNeeded && ifcDataStore?.source && modelCacheKey !== null) {
      const pcache = profileCacheRef.current;
      if (pcache && pcache.sourceId === modelCacheKey) {
        profiles = pcache.profiles;
      } else {
        if (!isRegenerate) {
          setDrawingProgress(10, 'Extracting profiles...');
        }
        try {
          // The WASM extraction runs in the overlay worker, which is terminated
          // the moment the job settles (#2183). Running it here instead grew a
          // main-thread `WebAssembly.Memory` that never shrinks — ~470 MB on a
          // 342 MB model, pinned for the lifetime of the tab, the first time
          // the user enabled construction projection. Only the flat entry
          // stream comes back; `buildProfileEntries` is the same walk,
          // transcribed over those arrays.
          const flat = await parseProfilesFlat(getWholeSourceForWorker(ifcDataStore));

          // Profiles come back in UNSHIFTED WebGL world space, but the meshes
          // and the section position live in the render frame (issue #945 RTC /
          // large-coordinate shift). Subtract the same shift so projection lines
          // land on the cut geometry for georeferenced models — a no-op for
          // small-coordinate models (AC20). The WASM mesh path subtracts the RTC
          // offset in IFC Z-up then converts to Y-up via (x,y,z)→(x,z,−y), so
          // the Y-up shift is (rtc.x, rtc.z, −rtc.y); the TS path instead
          // subtracts `originShift`, already in Y-up. It stays main-side because
          // `coordinateInfo` is main-thread state the worker cannot see.
          const ci = geometryResult.coordinateInfo;
          const shift = drawingRenderShift(ci);
          // Single-model (legacy) mode, so model index is always 0. Multi-model
          // profile extraction would require iterating over each model separately.
          profiles = buildProfileEntries(flat, shift, 0);
          profileCacheRef.current = { profiles, sourceId: modelCacheKey };
          warnAboutSkippedProfiles(flat); // #3691-class silent-drop signal, one layer over
        } catch (error) {
          // Degrade gracefully: the drawing still renders without projection.
          console.warn('Profile extraction failed:', error);
          profiles = [];
        }
      }
    } else if (!projectionOn && profileCacheRef.current) {
      // Projection fully off: drop the cache so a re-enable re-extracts cleanly.
      // A plan↔section switch (projection still on) keeps the cache so flipping
      // back to a plan reuses the extracted profiles.
      profileCacheRef.current = null;
    }

    profiles = placedConstructionProfiles(profiles, ifcDataStore);

    let generator: Drawing2DGenerator | null = null;
    try {
      const { Drawing2DGenerator } = await import('@ifc-lite/drawing-2d'); if (!isCurrent()) return; generator = new Drawing2DGenerator();
      await generator.initialize();
      if (!isCurrent()) return;
      // Resident meshes as they are, released ones read back chunk by chunk (#10264); the source loads on first drawing.
      const instancedAtStart = instancedEpoch(), drawingSource = await import('@/lib/drawing/drawing-geometry-context');
      if (!isCurrent()) return; assertInstancedReady(useViewerStore.getState(), getGlobalRenderer()); // every instanced occurrence is visible to it
      const geometry = await drawingSource.liveDrawingGeometry(geometryResult.meshes, isCurrent);
      if (!isCurrent()) return;

      // Convert semantic axis to geometric
      const axis = AXIS_MAP[sectionPlane.axis];

      // Calculate section position from percentage using coordinateInfo bounds (or annotation anchors on a meshless model)
      const [axisMin, axisMax] = symbolicAxisRange(geometryResult.coordinateInfo.shiftedBounds, axis, meshless, symbolicLines);
      const position = axisMin + (sectionPlane.position / 100) * (axisMax - axisMin);

      // Calculate max depth as half the model extent
      const maxDepth = (axisMax - axisMin) * 0.5;

      // Construction-projection bands (issue #979 + current-floor follow-up).
      // Project geometry on each side of the cut and let the band classifier
      // split it (below → solid, above → dashed). `fullExtent` (the whole model
      // height) is the baseline; for a multi-storey model on a plan cut the
      // bands are instead clamped to the storey the cut sits in, so other
      // floors don't bleed onto the plan (e.g. a roof two levels up — the
      // reported bug). Flip-invariant: the classifier applies the flip sign
      // itself. Floor at 1mm so a degenerate zero-extent model (or a storey
      // collapsed to a single slab) doesn't yield 0-width bands that cull every
      // element sitting on the plane.
      const fullExtent = Math.max(axisMax - axisMin, 1e-3);
      let belowDepth = fullExtent;
      let aboveDepth = fullExtent;

      // Auto-scope to the current floor only when it's safe and meaningful:
      // a plan ('down') cut with projection on, a single model (storey ids are
      // LOCAL express ids — federation would mismatch global mesh ids), no
      // active manual isolation or storey selection (those already scope the
      // set and the user's explicit choice wins), spatial-hierarchy data
      // present (absent on cache-reopened models), and at most ONE building.
      // A single IFC can hold several IfcBuildings with staggered storey
      // elevations; flattening all their storey minima into one band mis-scopes
      // (a cut on building B's ground floor capped by building A's upper
      // storey), so multi-building models fall back to full extent too.
      // Otherwise keep the shipped full-extent behavior so single-storey /
      // cache-loaded / federated / multi-building models don't regress.
      const sh = ifcDataStore?.spatialHierarchy;
      const canScopeFloor =
        projectionOn &&
        sectionPlane.axis === 'down' &&
        !sectionPlane.custom &&
        models.size <= 1 &&
        combinedIsolatedIds === null &&
        // `computedIsolatedIds` is meaningfully nullable: null/undefined means
        // no isolation channel is active, while a non-null Set — EMPTY
        // included — means one is (matching the convention
        // `packages/renderer/src/entity-visibility.ts`'s `isEntityVisible`
        // uses). A `.size > 0` check here would read an active-but-empty
        // isolate as "no isolation" and let floor auto-scoping run over the
        // isolated-to-nothing set.
        computedIsolatedIds == null &&
        sh !== undefined &&
        sh.byBuilding.size <= 1;
      if (canScopeFloor && sh) {
        const cached = storeyFloorsCacheRef.current.get(geometryResult);
        const floorsCurrent = cached?.elementToStorey === sh.elementToStorey;
        let floors = cached?.floors ?? [];
        if (!floorsCurrent) {
          // Flat placed geometry only, as before; read back batch by batch when released.
          const levels = new StoreyFloorLevels(sh.elementToStorey);
          for await (const batch of geometry.source(modelMesh, { instanced: false }).pass('geometry')) levels.add(batch);
          floors = levels.floors();
          storeyFloorsCacheRef.current.set(geometryResult, { floors, elementToStorey: sh.elementToStorey });
        }
        // Need ≥2 storeys to scope: with 0/1 storey there is no "other floor"
        // to exclude, and full extent keeps an overhead roof projecting.
        if (floors.length >= 2) {
          // `currentFloorBands` returns GEOMETRIC depths — `below` toward the
          // floor, `above` toward the ceiling. The band classifier reads them
          // in FLIP-ADJUSTED depth space (d<0 = `below` slot), so on a flipped
          // plan cut (looking up — a reflected-ceiling-plan style view) the
          // floor/ceiling map to the opposite slots and the magnitudes must be
          // swapped. The shipped full-extent bands were symmetric so this never
          // mattered before; the asymmetric storey bands make flip significant.
          const bands = currentFloorBands(floors, position, axisMin, axisMax);
          belowDepth = sectionPlane.flipped ? bands.above : bands.below;
          aboveDepth = sectionPlane.flipped ? bands.below : bands.above;
        }
      }

      if (projectionOn && !sectionPlane.custom && sectionPlane.axis !== 'down') {
        // The kept half is the negative-depth side, so on a flipped cut it is
        // the positive coordinate side. Reach its far end, not a fixed fraction
        // of the extent that a cut near the model edge falls short of.
        belowDepth = Math.max(sectionPlane.flipped ? axisMax - position : position - axisMin, 1e-3);
        aboveDepth = 1e-3;
      }
      if (boundedProjection) {
        belowDepth = manualDepth;
        if (manualDepth === 0 || sectionPlane.axis !== 'down') aboveDepth = 0;
      }

      // Adjust progress to account for symbolic parsing phase (0-20%)
      const progressOffset = symbolicLines.length > 0 ? 20 : 0;
      const progressScale = symbolicLines.length > 0 ? 0.8 : 1;
      const progressCallback = (stage: string, prog: number) => {
        setDrawingProgress(progressOffset + prog * 100 * progressScale, stage);
      };

      // Create section config
      const config: SectionConfig = createSectionConfig(axis, position, {
        projectionDepth: boundedProjection ? belowDepth : maxDepth,
        clipProjectionBands: boundedProjection,
        projectionBelowDepth: belowDepth,
        projectionAboveDepth: aboveDepth,
        includeHiddenLines: displayOptions.showHiddenLines,
        scale: displayOptions.scale,
      });

      // Override the flipped setting
      config.plane.flipped = sectionPlane.flipped;

      // Face-pick custom plane (issue #243): hand the cutter the explicit
      // basis so its 2D output sits in the same coordinate system the cap
      // shader will lift back to 3D — without this the polygon and the
      // shader-clipped silhouette would disagree on every non-cardinal
      // pick (PR #581's bug).
      if (sectionPlane.custom) {
        const c = sectionPlane.custom;
        // Use the LIVE plane anchor (pickedAt projected onto the current
        // plane), not pickedAt itself. As the user drags the gizmo only
        // `distance` changes — pickedAt sits off the live plane, and
        // using it as the basis origin makes the round-trip lift drop
        // the normal-component, freezing the cap polygons at the
        // original pick location while the geometry clip slides. Using
        // the projected center keeps the basis origin ON the live plane
        // so the cutter's 2D points lift back to the actual cut surface.
        const origin = customPlaneCenter(c);
        config.plane.customPlane = {
          normal:    { x: c.normal[0],   y: c.normal[1],   z: c.normal[2]   },
          distance:  c.distance,
          origin:    { x: origin[0],     y: origin[1],     z: origin[2]     },
          tangent:   { x: c.tangent[0],  y: c.tangent[1],  z: c.tangent[2]  },
          bitangent: { x: c.bitangent[0], y: c.bitangent[1], z: c.bitangent[2] },
        };
      }

      // Which meshes the drawing cuts: the Model-view class gate, class
      // Visibility, hiding and both isolation channels (see `drawingMeshFilter`).
      const keep = drawingSource.drawingMeshFilter({ meshes: geometryResult.meshes, typeVisibility, structuralViewMode, retypedClasses,
        hiddenIds: combinedHiddenIds, isolatedIds: combinedIsolatedIds, computedIsolatedIds });

      // The view-depth slab for IfcAnnotation / IfcGridAxis symbolic lines (see the cull below).
      const inAnnotationSlab = annotationSlab(sectionPlane, axis, position, ANNOTATION_VIEW_DEPTH);
      // Symbolic lines carry the symbolic store's local ids; meshes and `keep` use global ids.
      const liveModels = useViewerStore.getState().models;
      const symbolicModelId = [...liveModels].find(([, m]) => m.ifcDataStore === symbolicStore)?.[0];
      const toGlobal = (id: number) => symbolicModelId ? toGlobalIdFromModels(liveModels, symbolicModelId, id) : id;
      // A plan's curve-only IfcAnnotation is never cut: the slab plus the meshes' hiding, isolation
      // and class visibility scope it (#12725). Other sections keep dropping it, its symbolic points
      // being in the plan's frame only.
      const annotationInPlan = (line: SymbolicDrawingLine) => line.ifcType === 'IfcAnnotation' && axis === 'y' && !sectionPlane.custom
        && line.entityId !== undefined && keep({ expressId: toGlobal(line.entityId), ifcType: line.ifcType, geometryClass: 0 });

      // If visibility filtered every mesh out, clear the drawing, unless a visible in-slab plan
      // annotation remains to be drawn (it has no mesh to cut).
      if (geometry.isEmpty(keep, { instanced: true }) && !symbolicLines.some((line) => annotationInPlan(line) && inAnnotationSlab(line))) {
        setDrawing(null);
        setDrawingStatus('idle');
        setDrawingError(meshless ? 'No visible geometry' : null);
        return;
      }

      // Construction projection (issue #979): when enabled, project geometry
      // beyond the cut. The clean profile path handles extruded solids; the
      // silhouette path (includeEdges) covers non-extruded geometry — roofs,
      // stairs, site — that has no profile. The below/above band split drives
      // solid vs dashed; hidden-line removal (below `includeHiddenLines`) is an
      // additional occlusion pass the user controls via "show hidden lines".

      // Apply the SAME hiding/isolation filters to the profiles as to the
      // meshes, so projection respects 3D hiding and storey isolation —
      // otherwise other storeys' profiles project through the plan and the
      // dedup keys (built from profiles) would suppress silhouettes for
      // entities that aren't actually drawn. Class visibility rides along for
      // the same reason (#2060): a profile is another way for a hidden
      // IfcSpace to reach the drawing.
      // #2058's mesh-class gate, mirrored onto profiles (#2070 review), then the
      // same class Visibility, hiding and isolation predicate as the meshes: a
      // profile is another way for a hidden or type-library element to project.
      const projectionProfiles = projectionOn
        ? profiles.filter((p) => isModelViewExpressId(p.expressId) && keep(p)) : profiles;

      // Winding-robust outline provider for non-extruded geometry (roofs,
      // stairs, site). Calls the Rust meshOutline2d binding per mesh; each call
      // copies the contour data off the WASM heap and frees the handle inline.
      // Undefined when projection is off or the binding isn't in this wasm
      // build → the generator falls back to the TS mesh silhouette.
      const outlineProvider = projectionOn && typeof meshOutline2dFn === 'function'
        ? createMeshOutlineProvider(meshOutline2dFn) : undefined;

      // GPU-instanced occurrences are cut like flat geometry, one entity (or
      // one bounded read-back group) at a time; they were missing before.
      const planSymbols = (await import('@/lib/drawing/plan-opening-symbols')).planOpeningSymbols(config); // door swings, window frames (#12672)
      const result = drawingWithMaterialLayerFills(await generator.generateFromSource(
        planSymbols.tee(geometry.source(keep, { instanced: true })),
        config,
        {
          // Always classify projection occlusion. Hidden Lines controls whether
          // the classified hidden edges render/export, not whether opaque walls
          // hide geometry behind them (#6615). Overhead stays dashed separately.
          includeHiddenLines: projectionOn,
          includeProjection: projectionOn,
          includeEdges: projectionOn,
          mergeLines: true,
          outlineProvider,
          onProgress: progressCallback,
        },
        projectionOn ? projectionProfiles : undefined,
      )); // layers of one element fill per material (#9296)
      if (!isCurrent()) return;
      assertInstancedReady(useViewerStore.getState(), getGlobalRenderer(), instancedAtStart); // a shard during the cut: wait for its drain

      let completedDrawing = result, authoredSymbols: ReadonlySet<number> = new Set();
      // If we have symbolic representations, create a hybrid drawing
      if (symbolicLines.length > 0 && entitiesWithSymbols.size > 0) {
        // Get entity IDs that actually appear in the section cut (these are being cut by the plane)
        const cutEntityIds = new Set<number>();
        for (const line of result.lines) {
          if (line.entityId !== undefined) {
            cutEntityIds.add(line.entityId);
          }
        }
        // Also check cut polygons for entity IDs
        for (const poly of result.cutPolygons ?? []) {
          if ((poly as { entityId?: number }).entityId !== undefined) {
            cutEntityIds.add((poly as { entityId?: number }).entityId!);
          }
        }

        // When the user toggles `sectionPlane.flipped` on a cardinal axis,
        // the cutter negates the 2D U axis (see `projectTo2D` in
        // @ifc-lite/drawing-2d/math.ts and `data[6] = flipU` in the GPU
        // cutter). Symbolic primitives come out of WASM in the cutter's
        // UNFLIPPED basis — for the plan ('y') case `(line.x = worldX − rtc,
        // line.y = −worldY + rtc)` — so on a flipped section the cut
        // polygons land at −X while the symbolic lines stay at +X. The
        // result the user reported: annotations sitting NEXT TO the model
        // as if they were mirrored across the model's centre, instead of
        // staying with the cut. Mirror symbolic X here to match the cutter
        // for cardinal flipped sections. Custom face-pick planes use
        // `projectTo2DBasis` (no U flip), so leave them untouched —
        // symbolic alignment on an arbitrary basis is a separate problem
        // and out of scope for this fix.
        const mirrorSymbolicX = sectionPlane.flipped && !sectionPlane.custom;
        const orientedSymbolicLines: SymbolicDrawingLine[] = mirrorSymbolicX
          ? symbolicLines.map((line) => ({
              ...line,
              line: {
                start: { x: -line.line.start.x, y: line.line.start.y },
                end:   { x: -line.line.end.x,   y: line.line.end.y   },
              },
            }))
          : symbolicLines;

        // Cull annotations to a thin view-depth slab IN FRONT of the cut.
        //
        // IfcAnnotation / IfcGridAxis polylines (dimensions, room tags, grid
        // bubbles) live at a single elevation but have no body geometry —
        // the `cutEntityIds.has(line.entityId)` filter below never matches
        // them, so without this they render regardless of where the
        // section sits.
        //
        // Reduce every cut mode (cardinal X/Y/Z + face-pick custom plane)
        // to a single half-space test against a unit normal + signed
        // distance. For cardinal axes the normal is the basis vector and
        // distance is `position` (already in shifted-bounds coords, the
        // same space the symbolic centroids land in). For custom planes
        // the WASM cutter already uses `normal`/`distance` verbatim, so
        // re-use both here for consistency with the cap.
        //
        // The kept window is `−ANNOTATION_VIEW_DEPTH ≤ signedDist ≤ 0` on
        // the −normal side — the side BELOW a down-looking camera, where
        // IFC dimensions live (authored at the storey's floor elevation,
        // not at the cut height). Flipped sections look at the same world
        // from the opposite side, so the slab mirrors to
        // `0 ≤ signedDist ≤ ANNOTATION_VIEW_DEPTH`.
        //
        // Anything on the wrong side of the cut, or farther than the view
        // depth on the right side, is dropped — without the upper bound,
        // dimensions from every storey beyond the cut stacked on top of
        // each other because the half-space alone is unbounded along the
        // camera axis.
        //
        // Annotations missing a recoverable centroid (older WASM build,
        // or a degenerate polyline) are kept — over-rendering is preferable
        // to silently dropping authored dimensions when the runtime can't
        // classify them.
        const annotationCulled = orientedSymbolicLines.filter(inAnnotationSlab);

        // Only include symbolic lines for entities that are ACTUALLY being cut, so symbols from other
        // floors not intersected by the section plane drop out. A plan's curve-only IfcAnnotation is
        // never cut: the view-depth slab plus the meshes' hiding, isolation and class visibility scope
        // it (#12725). Local symbolic ids become global ids for federated models.
        const authoredLocalIds = new Set<number>();
        const relevantSymbolicLines: SymbolicDrawingLine[] = [];
        const entitiesWithRelevantSymbols = new Set<number>();
        for (const line of annotationCulled) {
          if (line.entityId === undefined) continue;
          const globalId = toGlobal(line.entityId);
          if (!annotationInPlan(line) && !cutEntityIds.has(globalId)) continue;
          authoredLocalIds.add(line.entityId);
          entitiesWithRelevantSymbols.add(globalId);
          relevantSymbolicLines.push(globalId === line.entityId ? line : { ...line, entityId: globalId });
        }

        // Align symbolic geometry with section cut geometry using bounding box matching
        // Plan representations often have different local origins than Body representations
        // So we compute per-entity transforms to align Plan bbox center with section cut bbox center

        // Build per-entity bounding boxes for section cut
        const sectionCutBounds = new Map<number, { minX: number; minY: number; maxX: number; maxY: number }>();
        const updateBounds = (entityId: number, x: number, y: number) => {
          const bounds = sectionCutBounds.get(entityId) ?? { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
          bounds.minX = Math.min(bounds.minX, x);
          bounds.minY = Math.min(bounds.minY, y);
          bounds.maxX = Math.max(bounds.maxX, x);
          bounds.maxY = Math.max(bounds.maxY, y);
          sectionCutBounds.set(entityId, bounds);
        };
        for (const line of result.lines) {
          if (line.entityId === undefined) continue;
          updateBounds(line.entityId, line.line.start.x, line.line.start.y);
          updateBounds(line.entityId, line.line.end.x, line.line.end.y);
        }
        // Include cut polygon vertices in bounds computation
        for (const poly of result.cutPolygons ?? []) {
          const entityId = (poly as { entityId?: number }).entityId;
          if (entityId === undefined) continue;
          for (const pt of poly.polygon.outer) {
            updateBounds(entityId, pt.x, pt.y);
          }
          for (const hole of poly.polygon.holes) {
            for (const pt of hole) {
              updateBounds(entityId, pt.x, pt.y);
            }
          }
        }

        // Build per-entity bounding boxes for symbolic
        const symbolicBounds = new Map<number, { minX: number; minY: number; maxX: number; maxY: number }>();
        for (const line of relevantSymbolicLines) {
          if (line.entityId === undefined) continue;
          const bounds = symbolicBounds.get(line.entityId) ?? { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
          bounds.minX = Math.min(bounds.minX, line.line.start.x, line.line.end.x);
          bounds.minY = Math.min(bounds.minY, line.line.start.y, line.line.end.y);
          bounds.maxX = Math.max(bounds.maxX, line.line.start.x, line.line.end.x);
          bounds.maxY = Math.max(bounds.maxY, line.line.start.y, line.line.end.y);
          symbolicBounds.set(line.entityId, bounds);
        }

        // Compute per-entity alignment transforms (center-to-center offset)
        const alignmentOffsets = new Map<number, { dx: number; dy: number }>();
        for (const entityId of entitiesWithRelevantSymbols) {
          const scBounds = sectionCutBounds.get(entityId);
          const symBounds = symbolicBounds.get(entityId);
          if (scBounds && symBounds) {
            const scCenterX = (scBounds.minX + scBounds.maxX) / 2;
            const scCenterY = (scBounds.minY + scBounds.maxY) / 2;
            const symCenterX = (symBounds.minX + symBounds.maxX) / 2;
            const symCenterY = (symBounds.minY + symBounds.maxY) / 2;
            alignmentOffsets.set(entityId, {
              dx: scCenterX - symCenterX,
              dy: scCenterY - symCenterY,
            });
          }
        }

        // Apply alignment offsets to symbolic lines
        const alignedSymbolicLines = relevantSymbolicLines.map(line => {
          const offset = line.entityId !== undefined ? alignmentOffsets.get(line.entityId) : undefined;
          if (offset) {
            return {
              ...line,
              line: {
                start: { x: line.line.start.x + offset.dx, y: line.line.start.y + offset.dy },
                end: { x: line.line.end.x + offset.dx, y: line.line.end.y + offset.dy },
              },
            };
          }
          return line;
        });

        // Filter out section cut lines for entities that have relevant symbolic representations
        const filteredLines = result.lines.filter((line: DrawingLine) =>
          line.entityId === undefined || !entitiesWithRelevantSymbols.has(line.entityId)
        );

        // Also filter cut polygons for entities with relevant symbols
        const filteredCutPolygons = result.cutPolygons?.filter((poly: { entityId?: number }) =>
          poly.entityId === undefined || !entitiesWithRelevantSymbols.has(poly.entityId)
        ) ?? [];

        // Combine filtered section cuts with aligned symbolic lines
        const combinedLines = [...filteredLines, ...alignedSymbolicLines];

        // Recalculate bounds with combined lines and polygons
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const line of combinedLines) {
          minX = Math.min(minX, line.line.start.x, line.line.end.x);
          minY = Math.min(minY, line.line.start.y, line.line.end.y);
          maxX = Math.max(maxX, line.line.start.x, line.line.end.x);
          maxY = Math.max(maxY, line.line.start.y, line.line.end.y);
        }
        // Include polygon vertices in bounds
        for (const poly of filteredCutPolygons) {
          for (const pt of poly.polygon.outer) {
            minX = Math.min(minX, pt.x);
            minY = Math.min(minY, pt.y);
            maxX = Math.max(maxX, pt.x);
            maxY = Math.max(maxY, pt.y);
          }
          for (const hole of poly.polygon.holes) {
            for (const pt of hole) {
              minX = Math.min(minX, pt.x);
              minY = Math.min(minY, pt.y);
              maxX = Math.max(maxX, pt.x);
              maxY = Math.max(maxY, pt.y);
            }
          }
        }

        // Create hybrid drawing
        // Keep the opaque layer-base backstop (3D overlay only) in step with the
        // filtered per-layer fills, so an entity replaced by a symbolic rep does
        // not leave a base with no colour fills behind it.
        const filteredLayerBasePolygons = result.layerBaseCutPolygons?.filter(
          (poly: { entityId?: number }) =>
            poly.entityId === undefined || !entitiesWithRelevantSymbols.has(poly.entityId),
        );

        const hybridDrawing: Drawing2D = {
          ...result,
          lines: combinedLines,
          cutPolygons: filteredCutPolygons,
          layerBaseCutPolygons: filteredLayerBasePolygons,
          bounds: {
            min: { x: isFinite(minX) ? minX : result.bounds.min.x, y: isFinite(minY) ? minY : result.bounds.min.y },
            max: { x: isFinite(maxX) ? maxX : result.bounds.max.x, y: isFinite(maxY) ? maxY : result.bounds.max.y },
          },
          stats: {
            ...result.stats,
            cutLineCount: combinedLines.length,
          },
        };

        completedDrawing = hybridDrawing; authoredSymbols = authoredLocalIds;
      }
      if (ifcDataStore && completedDrawing.config.plane.axis !== 'y') {
        const { drawingWithLevelMarkers } = await import('./drawingLevelMarkers.js');
        if (!isCurrent()) return;
        assertInstancedReady(useViewerStore.getState(), getGlobalRenderer(), instancedAtStart);
        completedDrawing = drawingWithLevelMarkers(completedDrawing, ifcDataStore as IfcDataStore, geometryResult);
      }
      completedDrawing = publishDrawingWithPlanSymbols(completedDrawing, planSymbols, { store: symbolicStore, entities: authoredSymbols }, sectionPlane); // an authored symbol wins

      // Remember the SectionConfig that produced this view so the markup
      // persistence bridge (issue #4153) can save it alongside the results —
      // `drawing2D` itself is derived output and is never persisted.
      const generatedForModelId = useViewerStore.getState().activeModelId;
      // Never the untouched placeholder plane (see `saveGeneratedSectionConfig`).
      if (generatedForModelId) saveGeneratedSectionConfig(generatedForModelId, config);

      // Always set status to ready (whether initial generation or regeneration)
      setDrawingStatus('ready');
    } catch (error) {
      // Instanced shards still queued: the request waits for the queue to move and cuts again
      // (`useDrawingRequests`), or ends in an error when it stops moving.
      if (error instanceof DrawingGeometryPendingError) {
        if (isCurrent()) setDrawingProgress(0, 'Waiting for instanced geometry...');
        throw error;
      }
      console.error('Drawing generation failed:', error);
      if (isCurrent()) setDrawingError(error instanceof Error ? error.message : 'Generation failed');
    } finally {
      // Always cleanup generator to prevent resource leaks
      generator?.dispose();
    }
  }, [
    geometryResult,
    ifcDataStore,
    symbolicStore,
    sectionPlane,
    displayOptions,
    typeVisibility, structuralViewMode, retypedClasses,
    combinedHiddenIds,
    combinedIsolatedIds,
    computedIsolatedIds,
    models,
    symbolicPlanPossible,
    drawingRtcContext,
    drawingRtcContextKey,
    setDrawing, publishDrawingWithPlanSymbols,
    setDrawingStatus,
    setDrawingProgress,
    setDrawingError,
  ]);

  // All entry points share one queue; superseded cuts cannot publish over newer inputs (#3921).
  const { queue, generateDrawing, doRegenerate, isRegenerating } =
    useDrawingRequests({ computeDrawing, drawing, setDrawingStatus, setDrawingError });

  // Restore the persisted section cut on reload (issue #4153 gap):
  // `useDrawing2DPersistence.ts`'s restore path loaded a saved model's
  // `SectionConfig` only into its own module-local variable, used solely to
  // re-save it — never fed back into the store's `sectionPlane`, so the
  // section that produced the restored markup was never regenerated; the
  // measurements/annotations came back floating over whatever cut
  // `sectionPlane` already held (the default). `consumeRestoredSectionConfig` hands this effect
  // that saved `SectionConfig` exactly once per restore; converting it back
  // into `sectionPlane`'s semantic axis + percent of the bounds (the inverse of the
  // `axis`/`position` math in `computeDrawing` above) and writing it to the
  // store lets the existing plane-changed auto-generate effect below do the
  // actual regeneration — no new generation path, no bypass of the
  // `restoringModelId` guard (`consumeRestoredSectionConfig` only returns a
  // hit for the model whose restore already concluded, matching that guard's
  // own per-model keying).
  //
  // Depends on BOTH `geometryResult` (bounds must be ready to convert a
  // world-space position to a percentage) and `displayOptions` (a proxy for
  // "the restore just concluded" — `applyHash` always assigns a fresh
  // `drawing2DDisplayOptions` object when it restores an entry, restored
  // `sectionConfig` or not) so this fires regardless of which of the two
  // becomes ready last: a cache-loaded model has bounds before the async
  // content hash resolves; a fresh load can resolve the hash first and wait
  // on WASM meshing for bounds. `consumeRestoredSectionConfig` is one-shot,
  // so an extra, premature firing (bounds ready, restore not concluded yet)
  // is a harmless no-op, not a second consumption.
  useEffect(() => {
    const bounds = geometryResult?.coordinateInfo?.shiftedBounds;
    if (!bounds) return;
    const modelId = useViewerStore.getState().activeModelId;
    if (!modelId) return;
    const restored = consumeRestoredSectionConfig(modelId);
    if (!restored) return;

    const axis = restored.plane.axis;
    // Unclamped: a cut saved above or below the bounds comes back there
    // (#8162); a degenerate span or non-finite result restores the centre, 50.
    const position = restoredCutPosition(restored.plane.position, bounds.min[axis], bounds.max[axis]);

    const customPlane = restored.plane.customPlane;
    useViewerStore.setState((state) => ({
      sectionPlane: {
        ...state.sectionPlane,
        name: state.sectionPlane.name || FIRST_SECTION_PLANE_NAME,
        axis: AXIS_MAP_REVERSE[axis],
        position,
        flipped: restored.plane.flipped,
        enabled: true,
        custom: customPlane
          ? {
              normal: [customPlane.normal.x, customPlane.normal.y, customPlane.normal.z],
              distance: customPlane.distance,
              // `origin` is already the projected pick point ON the plane
              // (`dot(origin, normal) === distance`), so using it as
              // `pickedAt` satisfies `customPlaneCenter`'s round-trip
              // invariant exactly (see that function's own doc in
              // `sectionSlice.ts`) — no original pick point survives the
              // world-space `SectionConfig` this was restored from.
              pickedAt: [customPlane.origin.x, customPlane.origin.y, customPlane.origin.z],
              tangent: [customPlane.tangent.x, customPlane.tangent.y, customPlane.tangent.z],
              bitangent: [customPlane.bitangent.x, customPlane.bitangent.y, customPlane.bitangent.z],
            }
          : undefined,
      },
    }));
  }, [geometryResult, displayOptions]);

  // Match useRenderUpdates: a saved overlay preference needs the section tool.
  // Compare actual inputs, not callback identities or the drawing we publish.
  const drawingActive = panelVisible || (activeTool === 'section' && displayOptions.show3DOverlay);
  const instancedRevision = useInstancedDrawingRevision();
  const previousInputs = useRef<unknown[]>([]);
  const wasActive = useRef(false);
  const wasPanelVisible = useRef(false);
  const previousPlane = useRef('');
  useEffect(() => () => {
    queue.cancel();
    wasActive.current = false; wasPanelVisible.current = false;
    previousInputs.current = [];
  }, [queue]);
  useEffect(() => {
    const plane = JSON.stringify([sectionPlane.axis, sectionPlane.position, sectionPlane.flipped,
      sectionPlane.custom]);
    const inputs = [geometryResult, geometryResult?.meshes.length, ifcDataStore,
      displayOptions, typeVisibility, structuralViewMode, retypedClasses, combinedHiddenIds, combinedIsolatedIds,
      computedIsolatedIds, models, drawingRtcContextKey, isGeometryHeld(useViewerStore.getState()), instancedRevision];
    const changed = inputs.some((value, index) => value !== previousInputs.current[index]);
    const planeChanged = plane !== previousPlane.current;
    const activated = drawingActive && !wasActive.current;
    const deactivated = !drawingActive && wasActive.current;
    const openedEmpty = panelVisible && !wasPanelVisible.current && !drawing && !queue.busy(); // #9026: the 2D button clears then opens; no input moved.
    previousInputs.current = inputs;
    previousPlane.current = plane;
    wasActive.current = drawingActive; wasPanelVisible.current = panelVisible;
    if (!drawingActive || isGeometryHeld(useViewerStore.getState())) { if (deactivated || isGeometryHeld(useViewerStore.getState())) queue.cancel(); return; }
    if (!geometryResult?.meshes || (!symbolicPlanPossible && !drawingHasGeometry(geometryResult.meshes.length, useViewerStore.getState(), getGlobalRenderer()))) {
      queue.cancel();
      if (drawing) { setDrawing(null); setDrawingStatus('idle'); }
      return;
    }
    if (activated || changed || planeChanged || openedEmpty) {
      const regenerate = !activated && !changed && !openedEmpty && planeChanged;
      // useDrawingRequests reports a current failure; a stale one must not overwrite the status.
      void generateDrawing(regenerate).catch(error => {
        console.error('Automatic drawing request failed:', error);
      });
    }
  });

  return {
    generateDrawing,
    doRegenerate,
    isRegenerating,
  };
}

export default useDrawingGeneration;

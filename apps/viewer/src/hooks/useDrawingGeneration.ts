/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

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
import type { IfcDataStore } from '@ifc-lite/parser';
import type { Drawing2DGenerator, ProfileEntry } from '@ifc-lite/drawing-2d';
import type { GeometryResult } from '@ifc-lite/geometry';
import { loadDrawing2DHeavy } from '@/lib/drawing/load-drawing-2d-heavy';
import { useDrawingRequests } from './useDrawingRequests.js';
import { getWholeSourceForWorker, parseProfilesFlat } from '@/lib/overlay-parse/index.js';
import { ShapesMovedError } from '@/lib/geometry-backing/shapes-moved';
import { captureDrawingTrueNorth } from '@/lib/drawing/sheet-north-arrow';
import { placedConstructionProfiles } from '@/lib/model-placement/construction-profiles';
import { buildProfileEntries, warnAboutSkippedProfiles } from '@/lib/overlay-parse/profile-entries.js';
import { useViewerStore } from '@/store';
import { saveGeneratedSectionConfig, useRestoredSectionPlane } from './useDrawing2DPersistence.js';
import { buildModelViewIdFilter, modelMeshGate } from '@/lib/type-view-visibility';
import { useRetypedClasses } from './useViewerSelectors.js';
import { useMaterialJoinMutationKey } from './useMaterialJoinMutationKey.js';
import { drawingRenderShift } from './drawingRenderShift.js';
import { useDrawingRtcContext } from './useDrawingRtcContext.js';
import { usePlanOpeningMetadataSync } from './usePlanOpeningMetadataSync.js';
import { constructionProjectionEnabled } from '@/lib/drawing/construction-projection';
import { isGeometryHeld } from '@/lib/pick-gating';
import {
  assertInstancedReady,
  DrawingGeometryPendingError,
  drawingHasGeometry,
  instancedEpoch,
  useInstancedDrawingRevision,
} from '@/lib/drawing/drawing-instanced-presence';
import {
  readDrawingStoredMeshes,
  verifyDrawingStoredMeshes,
  type DrawingStoredMeshes,
} from '@/lib/drawing/drawing-stored-meshes';
import { ModelShapesUnreadableError } from '@/lib/geometry-backing/stored-flat-meshes';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import {
  resolveCachedSymbolicLines,
  type DrawingProfileCacheEntry,
  type DrawingStoreyFloorsCacheEntry,
  type DrawingSymbolicCacheEntry,
  type UseDrawingGenerationParams,
  type UseDrawingGenerationResult,
} from './drawingGenerationTypes.js';
import {
  buildDrawingCutFilters,
  executeDrawingCutAndOverlays,
  resolveDrawingSectionConfig,
} from './drawingSectionSetup.js';

export { AXIS_MAP } from './drawingSectionAxis.js';

// Depth of the slab IN FRONT of the section plane (in shifted-world
// metres) within which IFC annotation/grid primitives are kept. Beyond
// the slab they're culled — matches a typical plan-view "view depth"
// where dimensions for the next storey shouldn't bleed through. The
// shifted-bounds coordinate system the centroids and `position` both
// live in is already in metres (WASM applies `unit_scale` upstream).
export const ANNOTATION_VIEW_DEPTH = 1.2;

export function useDrawingGeneration({
  geometryResult,
  placeGeometry,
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
  const modelPlacement = useViewerStore((s) => s.modelPlacement);
  const geometryContentVersion = useViewerStore((s) => s.geometryContentVersion);
  const retypedClasses = useRetypedClasses();
  const materialMutationKey = useMaterialJoinMutationKey((ifcDataStore as IfcDataStore | null) ?? null);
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
  const symbolicCacheRef = useRef<DrawingSymbolicCacheEntry | null>(null);

  // Cache for extracted extruded-solid profiles (issue #979 construction projection).
  // Typed arrays are plain JS-heap copies with no view into any WASM heap (#2183).
  const profileCacheRef = useRef<DrawingProfileCacheEntry | null>(null);

  // Cache for per-storey floor levels used to scope construction projection to
  // the current floor (#4332). Weak keys avoid retaining unloaded model buffers.
  const storeyFloorsCacheRef = useRef(new WeakMap<GeometryResult, DrawingStoreyFloorsCacheEntry>());

  // Only a single (legacy) model may draw a meshless, annotation-only plan (#12725); a federated
  // meshless model still clears the drawing.
  const symbolicPlanPossible = displayOptions.useSymbolicRepresentations && !!ifcDataStore?.source && models.size === 0;

  const cutGeometry = useCallback(() => (placeGeometry ? placeGeometry() : geometryResult), [placeGeometry, geometryResult]);
  const computeDrawing = useCallback(async (isRegenerate: boolean, isCurrent: () => boolean, signal: AbortSignal) => {
    if (isGeometryHeld(useViewerStore.getState())) return 'held';
    // Geometry, annotations and grid are cut at this render's placement. A model that moved since ends the attempt, and
    // `useDrawingRequests` cuts again with the next render's, whether or not a drawing view is open (#15204).
    const moved = () => useViewerStore.getState().modelPlacement !== modelPlacement;
    const assertUnmoved = () => { if (moved()) throw new ShapesMovedError(); };
    assertUnmoved();
    const geometryResult = cutGeometry();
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

    const recordTrueNorth = captureDrawingTrueNorth();

    // Only show full loading overlay for initial generation, not regeneration
    if (!isRegenerate) {
      setDrawingStatus('generating');
      setDrawingProgress(0, 'Initializing...');
    }

    let storedMeshes: DrawingStoredMeshes | null = null;
    try {
      storedMeshes = await readDrawingStoredMeshes(geometryResult.meshes, isCurrent);
    } catch (error) {
      if (error instanceof ShapesMovedError) throw error;
      if (moved()) {
        if (isCurrent()) console.warn('Drawing cut failed after a model moved:', error);
        throw new ShapesMovedError();
      }
      console.error('Drawing generation failed:', error);
      if (isCurrent()) {
        if (error instanceof ModelShapesUnreadableError) setDrawing(null);
        setDrawingError(error instanceof Error ? error.message : 'Generation failed');
      }
      return;
    }
    if (!isCurrent()) return;
    assertUnmoved();
    const cutMeshes = storedMeshes ? storedMeshes.meshes : geometryResult.meshes;

    // Type-library geometry is dropped (issue #2058) by `drawingMeshFilter` and,
    // for floor scoping, by the same `modelMeshGate`.
    const modelMesh = modelMeshGate(cutMeshes);

    // Mirror of the same gate, keyed by express id, for construction-projection
    // profiles (issue #2070 review).
    const isModelViewExpressId = buildModelViewIdFilter(cutMeshes);

    // Cache by source identity plus the exact parse frame. Equal byte lengths
    // and sibling federation models are intentionally not interchangeable.
    const modelCacheKey = drawingRtcContextKey;
    const useSymbolic = displayOptions.useSymbolicRepresentations && !!symbolicStore?.source;
    const { symbolicLines, entitiesWithSymbols } = await resolveCachedSymbolicLines({
      symbolicCacheRef,
      modelCacheKey,
      useSymbolic,
      symbolicStore,
      drawingRtcContext,
      isRegenerate,
      setDrawingProgress,
    });

    // Construction projection runs on any CARDINAL cut (plan 'down' + vertical
    // 'front'/'side'), but NOT a face-picked custom plane.
    const projectionSupported = !sectionPlane.custom;
    const manualDepth = displayOptions.constructionProjectionDepth;
    const boundedProjection = typeof manualDepth === 'number' && Number.isFinite(manualDepth) && manualDepth >= 0;
    const projectionOn = projectionSupported && constructionProjectionEnabled(displayOptions.showConstructionProjection, sectionPlane)
      && (!boundedProjection || manualDepth > 0);

    // ── Construction projection profiles (issue #979) ────────────────────────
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
      profileCacheRef.current = null;
    }

    profiles = placedConstructionProfiles(profiles, ifcDataStore);

    let generator: Drawing2DGenerator | null = null;
    try {
      const [{ Drawing2DGenerator }, { drawingWithGrid, placeDrawingSymbolicLines }] = await Promise.all([
        loadDrawing2DHeavy(),
        import('@/lib/drawing/drawing-with-grid'),
      ]);
      if (!isCurrent()) return;
      generator = new Drawing2DGenerator();
      await generator.initialize();
      if (!isCurrent()) return;
      // Resident meshes as they are, released ones read back chunk by chunk (#10264); the source loads on first drawing.
      const instancedAtStart = instancedEpoch(), drawingSource = await import('@/lib/drawing/drawing-geometry-context');
      if (!isCurrent()) return;
      assertInstancedReady(useViewerStore.getState(), getGlobalRenderer()); // every instanced occurrence is visible to it
      assertUnmoved();
      const geometry = await drawingSource.liveDrawingGeometry(cutMeshes, isCurrent);
      if (!isCurrent()) return;
      assertUnmoved();

      const placedSymbolicLines = placeDrawingSymbolicLines(symbolicLines, symbolicStore, modelPlacement);

      const { axis, position, config } = await resolveDrawingSectionConfig({
        sectionPlane, displayOptions, geometryResult, geometry, modelMesh, meshless,
        symbolicLines: placedSymbolicLines,
        projectionOn, boundedProjection, manualDepth, modelsSize: models.size,
        combinedIsolatedIds, computedIsolatedIds,
        spatialHierarchy: ifcDataStore?.spatialHierarchy, storeyFloorsCache: storeyFloorsCacheRef.current,
      });
      if (!isCurrent()) return;

      // Adjust progress to account for symbolic parsing phase (0-20%)
      const progressOffset = symbolicLines.length > 0 ? 20 : 0;
      const progressScale = symbolicLines.length > 0 ? 0.8 : 1;
      const progressCallback = (stage: string, prog: number) => {
        setDrawingProgress(progressOffset + prog * 100 * progressScale, stage);
      };

      const { keep, inAnnotationSlab, toGlobal, annotationInPlan } = buildDrawingCutFilters({
        drawingMeshFilter: drawingSource.drawingMeshFilter, meshes: cutMeshes as GeometryResult['meshes'],
        typeVisibility, structuralViewMode, retypedClasses, combinedHiddenIds, combinedIsolatedIds,
        computedIsolatedIds, sectionPlane, axis, position, annotationViewDepth: ANNOTATION_VIEW_DEPTH,
        symbolicStore,
      });

      // If visibility filtered every mesh out, clear the drawing, unless a visible in-slab plan
      // annotation remains to be drawn (it has no mesh to cut).
      assertUnmoved();
      if (geometry.isEmpty(keep, { instanced: true }) && !placedSymbolicLines.some((line) => annotationInPlan(line) && inAnnotationSlab(line))) {
        setDrawing(null);
        setDrawingStatus('idle');
        setDrawingError(meshless ? 'No visible geometry' : null);
        return;
      }

      const projectionProfiles = projectionOn
        ? profiles.filter((p) => isModelViewExpressId(p.expressId) && keep(p)) : profiles;

      const generated = await executeDrawingCutAndOverlays({
        generator, geometry, geometryResult, config, axis, position, sectionPlane, keep,
        projectionOn, projectionProfiles, symbolicLines: placedSymbolicLines,
        gridSymbolicLines: symbolicLines, entitiesWithSymbols, inAnnotationSlab,
        annotationInPlan, toGlobal, combinedHiddenIds, symbolicStore, ifcDataStore,
        modelPlacement, instancedAtStart, signal, isCurrent, onProgress: progressCallback, drawingWithGrid,
      });
      if (!generated || !isCurrent()) return;
      assertInstancedReady(useViewerStore.getState(), getGlobalRenderer(), instancedAtStart);
      assertUnmoved();
      if (storedMeshes) verifyDrawingStoredMeshes(storedMeshes);
      publishDrawingWithPlanSymbols(
        generated.drawing, generated.planSymbols,
        { store: symbolicStore, entities: generated.authoredSymbols }, sectionPlane, recordTrueNorth,
      );

      // Remember the SectionConfig that produced this view for markup persistence (#4153).
      const generatedForModelId = useViewerStore.getState().activeModelId;
      if (generatedForModelId) saveGeneratedSectionConfig(generatedForModelId, config);

      // Always set status to ready (whether initial generation or regeneration)
      setDrawingStatus('ready');
    } catch (error) {
      // Instanced shards still queued: the request waits for the queue to move and cuts again
      // (`useDrawingRequests`), or ends in an error when it stops moving. The same for shapes moved while they were read.
      if (error instanceof DrawingGeometryPendingError) {
        if (isCurrent()) setDrawingProgress(0, 'Waiting for instanced geometry...');
        throw error;
      }
      if (error instanceof ShapesMovedError) throw error;
      if (moved()) { // most likely a read that failed because of the move
        if (isCurrent()) console.warn('Drawing cut failed after a model moved:', error);
        throw new ShapesMovedError();
      }
      console.error('Drawing generation failed:', error);
      if (isCurrent()) {
        if (error instanceof ModelShapesUnreadableError) setDrawing(null);
        setDrawingError(error instanceof Error ? error.message : 'Generation failed');
      }
    } finally {
      // Always cleanup generator to prevent resource leaks
      generator?.dispose();
    }
  }, [
    cutGeometry,
    ifcDataStore,
    symbolicStore,
    sectionPlane,
    displayOptions,
    typeVisibility, structuralViewMode, retypedClasses,
    combinedHiddenIds,
    combinedIsolatedIds,
    computedIsolatedIds,
    models,
    modelPlacement,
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

  // Restore persisted section cut on reload (#4153, see `useDrawing2DPersistence.ts`).
  useRestoredSectionPlane(geometryResult, displayOptions);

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
      displayOptions, typeVisibility, structuralViewMode, retypedClasses, materialMutationKey, combinedHiddenIds, combinedIsolatedIds,
      computedIsolatedIds, models, modelPlacement, geometryContentVersion, drawingRtcContextKey, isGeometryHeld(useViewerStore.getState()), instancedRevision];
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

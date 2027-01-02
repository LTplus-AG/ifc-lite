/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Render updates hook for the 3D viewport
 * Handles visibility/selection/section/hover state re-render effects.
 *
 * These effects update refs and request a render — the animation loop
 * picks up the new state on the next frame.
 */

import { useEffect, useMemo, useRef, type MutableRefObject } from 'react';
import type { Renderer, VisualEnhancementOptions } from '@ifc-lite/renderer';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import type { Drawing2D } from '@ifc-lite/drawing-2d';
import type { SectionPlane } from '@/store';
import { useViewerStore } from '@/store';
import { capOverlayBasis, capOverlayHasContent, capOverlayInput } from '@/lib/section/cap-overlay';
import { capSignature } from '@/lib/section/cap-signature';
import { cuttingSectionBoxCapPlanes } from '@/lib/section/section-box-caps';
import { boxHoldingPlane, planeRange, type RangeBounds } from '@/lib/section/section-render-clip';
import { getThemeClearColor } from '../../utils/viewportUtils.js';
import { rendererOverlayTheme } from '@/lib/viewport-ui/overlay-theme-renderer';
import { terrainShowsImage } from '@/lib/site-context/terrain-shows-image';
import { setClashColorsFromTheme } from '@/lib/clash/clash-colors';
import { isGeometryHeld } from '@/lib/pick-gating';
import { afterSceneSettled, isSceneSettled } from '@/lib/scene-settled';
import { markSectionCapApplied } from '@/lib/section-drawing-settled';
import type { ThemeMode } from '@/store/slices/uiSlice';

export interface UseRenderUpdatesParams {
  rendererRef: MutableRefObject<Renderer | null>;
  isInitialized: boolean;

  // Theme
  theme: string;
  clearColorRef: MutableRefObject<[number, number, number, number]>;
  visualEnhancementRef: MutableRefObject<VisualEnhancementOptions>;

  // Visibility/selection state (reactive values, not refs)
  hiddenEntities: Set<number>;
  isolatedEntities: Set<number> | null;
  ghostExceptEntities: Set<number> | null;
  selectedEntityId: number | null;
  selectedEntityIds: Set<number> | undefined;
  selectedModelIndex: number | undefined;
  activeTool: string;
  sectionPlane: SectionPlane;
  sectionRange: { min: number; max: number } | null;
  coordinateInfo?: CoordinateInfo;

  // Refs for theme re-render
  hiddenEntitiesRef: MutableRefObject<Set<number>>;
  isolatedEntitiesRef: MutableRefObject<Set<number> | null>;
  selectedEntityIdRef: MutableRefObject<number | null>;
  selectedModelIndexRef: MutableRefObject<number | undefined>;
  selectedEntityIdsRef: MutableRefObject<Set<number> | undefined>;
  sectionPlaneRef: MutableRefObject<SectionPlane>;
  sectionRangeRef: MutableRefObject<{ min: number; max: number } | null>;
  /** The bounds `sectionRangeRef` is read from: every other cutting plane's cap is placed over ITS OWN axis (#7545). */
  sectionBoundsRef?: MutableRefObject<RangeBounds | null>;
  activeToolRef: MutableRefObject<string>;

  // Drawing 2D
  drawing2D: Drawing2D | null;
  show3DOverlay: boolean;
  showHiddenLines: boolean;
}

export function useRenderUpdates(params: UseRenderUpdatesParams): void {
  // The other cutting planes (#7545) clip on their own; a change to one must draw a frame.
  const inactiveSectionPlanes = useViewerStore((s) => s.inactiveSectionPlanes);
  const extraCaps = useViewerStore((s) => s.sectionExtraCaps);
  const geometryHeld = useViewerStore((s) => isGeometryHeld(s));
  const loading = useViewerStore((s) => s.loading);
  const geometryStreamingActive = useViewerStore((s) => s.geometryStreamingActive);
  const elementOpacity = useViewerStore((s) => s.elementOpacity);
  const roadsOnImage = useViewerStore(terrainShowsImage);
  const {
    rendererRef,
    isInitialized,
    theme,
    clearColorRef,
    hiddenEntities,
    isolatedEntities,
    ghostExceptEntities,
    selectedEntityId,
    selectedEntityIds,
    selectedModelIndex,
    activeTool,
    sectionPlane,
    sectionRange,
    coordinateInfo,
    sectionRangeRef,
    sectionBoundsRef,
    drawing2D,
    show3DOverlay,
    showHiddenLines,
  } = params;
  const fillMode = sectionPlane.capStyle?.fillMode;
  // Only the box (and whether it cuts) moves the face caps: dragging the active PLANE must not re-upload them.
  // The face caps fill like the plane that holds the box, which need not be the active one.
  const { boxCapPlanes, boxFillMode } = useMemo(
    () => ({
      boxCapPlanes: cuttingSectionBoxCapPlanes(sectionPlane, inactiveSectionPlanes),
      boxFillMode: boxHoldingPlane(sectionPlane, inactiveSectionPlanes)?.capStyle?.fillMode,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sectionPlane.box, sectionPlane.enabled, sectionPlane.capStyle, inactiveSectionPlanes],
  );

  // Theme-aware clear color update, and the renderer's overlay theme (#5484):
  // selection, section-plane preview, every overlay line channel (annotation /
  // alignment / grid / DXF / LandXML lines and the section-cut outline, #5388)
  // and the clash tints, all sourced from the same design tokens (#5483). Runs
  // on theme change AND once the renderer finishes initializing (`isInitialized`
  // flips), so a renderer created after this effect first ran still gets themed.
  // `setOverlayTheme` writes its GPU uniforms only here, never per frame. The roads take their colour
  // from the ground they lie on, so it runs too when the terrain gains or loses its image.
  useEffect(() => {
    clearColorRef.current = getThemeClearColor(theme as ThemeMode);
    // App-side clash tints (#1277/#1339) follow the theme regardless of
    // renderer readiness — they're plain JS state other code reads directly.
    setClashColorsFromTheme(theme as ThemeMode);
    if (isInitialized) rendererRef.current?.setOverlayTheme(rendererOverlayTheme(theme as ThemeMode, roadsOnImage));
    rendererRef.current?.requestRender();
  }, [theme, roadsOnImage, isInitialized, clearColorRef, rendererRef]);

  // Which plane the drawing belongs to (#7545): the active plane when it arrived (a plane change
  // restarts the cut, so a newer drawing supersedes it). Choosing another plane must not lift the
  // previous plane's polygons onto the new plane until the new drawing has been cut; an edit to the
  // SAME plane (a drag) keeps its old cap following it, as it always did.
  const drawnFor = useRef<{ drawing: Drawing2D | null; planeId: string | undefined }>({ drawing: null, planeId: undefined });
  if (drawnFor.current.drawing !== drawing2D) drawnFor.current = { drawing: drawing2D, planeId: sectionPlane.id };
  const drawingIsThisPlanes = drawnFor.current.planeId === sectionPlane.id;

  // 2D section overlay: upload drawing data to renderer when available
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !isInitialized) return;
    if (geometryHeld) { renderer.clearSection2DOverlay(); renderer.requestRender(); return; }

    if (activeTool === 'section' && drawing2D && drawingIsThisPlanes && capOverlayHasContent(drawing2D) && show3DOverlay) {
      const { polygons, lines } = capOverlayInput(drawing2D, showHiddenLines, fillMode);
      const customPlane = capOverlayBasis(sectionPlane.custom);

      renderer.uploadSection2DOverlay(
        polygons,
        lines,
        sectionPlane.axis,
        sectionPlane.position,
        sectionRangeRef.current ?? undefined,
        sectionPlane.flipped,
        customPlane,
      );
    } else {
      renderer.clearSection2DOverlay();
    }
    markSectionCapApplied(drawing2D); // handled (uploaded or cleared): the settled signal waits for this (#11428)

    renderer.requestRender();
  }, [drawing2D, drawingIsThisPlanes, activeTool, sectionPlane, fillMode, isInitialized, coordinateInfo, show3DOverlay, showHiddenLines, geometryHeld, rendererRef, sectionRangeRef]);

  // The other cutting planes' caps (#7545), and the section box's face caps (#8696), which ride the
  // same path as face-picked planes. A cap is uploaded only while it was cut for the plane's CURRENT
  // geometry; while a drag outruns the cutter the previous cap stays up, still on its own plane,
  // instead of being lifted onto the new one. A boxed plane caps through its faces, not its plane.
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !isInitialized) return;
    if (geometryHeld) { renderer.clearSection2DExtraOverlays([]); return; }
    const shown = activeTool === 'section' && show3DOverlay
      ? [...inactiveSectionPlanes.filter((p) => p.enabled && !p.box), ...boxCapPlanes]
      : [];
    renderer.clearSection2DExtraOverlays(shown.map((p) => p.id));
    for (const plane of shown) {
      const cap = extraCaps[plane.id];
      if (!cap || !cap.signature.endsWith(`:${capSignature(plane)}`)) continue;
      if (!capOverlayHasContent(cap)) { renderer.clearSection2DOverlay(plane.id); continue; }
      const isBoxFace = boxCapPlanes.includes(plane);
      const { polygons, lines } = capOverlayInput(cap, showHiddenLines, isBoxFace ? boxFillMode : fillMode);
      renderer.uploadSection2DOverlay(
        polygons, lines, plane.axis, plane.position, planeRange(plane, sectionBoundsRef?.current) ?? undefined,
        plane.flipped, capOverlayBasis(plane.custom), plane.id,
      );
    }
    renderer.requestRender();
  }, [extraCaps, inactiveSectionPlanes, boxCapPlanes, boxFillMode, activeTool, isInitialized, coordinateInfo, show3DOverlay, showHiddenLines, fillMode, geometryHeld, rendererRef, sectionBoundsRef]);

  // Re-render when visibility (incl. per-element opacity), selection, or section plane changes, and once post-load work settles so deferred post-passes engage.
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !isInitialized) return;

    renderer.requestRender();
    if (!loading && !geometryStreamingActive && !isSceneSettled()) {
      return afterSceneSettled((settled) => { if (settled) rendererRef.current?.requestRender(); });
    }
  }, [hiddenEntities, isolatedEntities, ghostExceptEntities, elementOpacity, selectedEntityId, selectedEntityIds, selectedModelIndex, isInitialized, sectionPlane, inactiveSectionPlanes, activeTool, sectionRange, coordinateInfo?.buildingRotation, geometryHeld, loading, geometryStreamingActive, rendererRef]);
}

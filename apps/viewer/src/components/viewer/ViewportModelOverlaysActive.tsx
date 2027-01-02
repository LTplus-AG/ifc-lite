/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Model-dependent 3D symbolic, alignment, LandXML and terrain-road renderer overlays.
 * Lazy-mounted by `ViewportModelOverlaysHost` once a model is present.
 */

import { Suspense, useMemo, type MutableRefObject, type ReactElement, type RefObject } from 'react';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer/core';
import { useViewerStore, type SectionPlane } from '@/store';
import { useSymbolicAnnotations, useSymbolicAnnotationsRichData, type SectionClipForGrid } from '@/hooks/useSymbolicAnnotations';
import { useAlignmentLines3D } from '@/hooks/useAlignmentLines3D';
import { useLandXmlRendererOverlay } from '@/hooks/useLandXmlOverlayLines';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useLatch } from '@/lib/use-latch';
import { useViewportSymbolicUploads } from './useViewportSymbolicUploads';

const TerrainRoadsActive = lazyChunk(() => import('./TerrainRoadsActive').then((m) => ({ default: m.TerrainRoadsActive })));

export interface ViewportModelOverlaysActiveProps {
  rendererRef: RefObject<Renderer | null>;
  isInitialized: boolean;
  gpuRecoveryEpoch: number;
  coordinateInfo: CoordinateInfo | undefined;
  sectionPlane: SectionPlane;
  sectionRange: { min: number; max: number } | null;
  hiddenEntities: Set<number>;
  isolatedEntities: Set<number> | null;
  annotationLineVertexCountRef: MutableRefObject<number>;
  gridLineVertexCountRef?: MutableRefObject<number>;
}

export function ViewportModelOverlaysActive({
  rendererRef, isInitialized, gpuRecoveryEpoch, coordinateInfo,
  sectionPlane, sectionRange, hiddenEntities, isolatedEntities, annotationLineVertexCountRef, gridLineVertexCountRef,
}: ViewportModelOverlaysActiveProps): ReactElement | null {
  const hasSitePlan = useLatch(useViewerStore((s) => s.siteStreetscapePlan !== null));
  const ifcAnnotationsVisible = useViewerStore((s) => s.typeVisibility.ifcAnnotations);
  const ifcGridVisible = useViewerStore((s) => s.typeVisibility.ifcGrid);

  const annotationFallbackY = useMemo(() => {
    const bounds = coordinateInfo?.shiftedBounds;
    if (!bounds) return 0;
    const { min, max } = bounds;
    return Number.isFinite(min.y) && Number.isFinite(max.y) && max.y > min.y ? (min.y + max.y) * 0.5 : 0;
  }, [coordinateInfo]);

  const gridSectionClip = useMemo<SectionClipForGrid | undefined>(() => {
    if (!sectionPlane.enabled || sectionPlane.axis !== 'down' || !sectionRange) return undefined;
    const posWorld = sectionRange.min + (sectionPlane.position / 100) * (sectionRange.max - sectionRange.min);
    return { enabled: true, posWorld, viewDepth: 1.5, axis: sectionPlane.axis };
  }, [sectionPlane.enabled, sectionPlane.axis, sectionPlane.position, sectionRange]);

  const visibility = useMemo(() => ({ hidden: hiddenEntities, isolated: isolatedEntities }), [hiddenEntities, isolatedEntities]);
  const symbolicInput = { enabled: ifcAnnotationsVisible, gridEnabled: ifcGridVisible, gridSectionClip, fallbackY: annotationFallbackY, visibility };
  const symbolicLineChannels = useSymbolicAnnotations(symbolicInput);
  const { texts: annotationTexts3D, fills: annotationFills3D } = useSymbolicAnnotationsRichData(symbolicInput);
  const alignmentVertices3D = useAlignmentLines3D();

  useViewportSymbolicUploads({
    rendererRef, isInitialized, gpuRecoveryEpoch,
    annotation: symbolicLineChannels.annotation, alignment: alignmentVertices3D,
    grid: symbolicLineChannels.grid, gridVisible: ifcGridVisible, gridCountRef: gridLineVertexCountRef,
    annotationCountRef: annotationLineVertexCountRef, fills: annotationFills3D, texts: annotationTexts3D,
  });
  useLandXmlRendererOverlay(rendererRef, isInitialized, gpuRecoveryEpoch);
  return hasSitePlan ? (
    <Suspense fallback={null}>
      <TerrainRoadsActive {...{ rendererRef, isInitialized, gpuRecoveryEpoch, hiddenEntities, isolatedEntities }} />
    </Suspense>
  ) : null;
}

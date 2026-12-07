/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Model-dependent 3D symbolic, alignment, and LandXML renderer overlays.
 * Lazy-mounted by `ViewportModelOverlaysHost` once a model is present so
 * `useSymbolicAnnotations`, `lib/overlay-parse/*`, `useAlignmentLines3D`, and
 * `useLandXmlRendererOverlay` stay off the cold startup bundle.
 */

import { useMemo, type MutableRefObject, type RefObject } from 'react';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer/core';
import { useViewerStore, type SectionPlane } from '@/store';
import {
  useSymbolicAnnotations,
  useSymbolicAnnotationsRichData,
  type SectionClipForGrid,
} from '@/hooks/useSymbolicAnnotations';
import { useAlignmentLines3D } from '@/hooks/useAlignmentLines3D';
import { useLandXmlRendererOverlay } from '@/hooks/useLandXmlOverlayLines';
import { useViewportSymbolicUploads } from './useViewportSymbolicUploads';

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
}

export function ViewportModelOverlaysActive({
  rendererRef,
  isInitialized,
  gpuRecoveryEpoch,
  coordinateInfo,
  sectionPlane,
  sectionRange,
  hiddenEntities,
  isolatedEntities,
  annotationLineVertexCountRef,
}: ViewportModelOverlaysActiveProps): null {
  const ifcAnnotationsVisible = useViewerStore((s) => s.typeVisibility.ifcAnnotations);
  const ifcGridVisible = useViewerStore((s) => s.typeVisibility.ifcGrid);

  const annotationFallbackY = useMemo(() => {
    const bounds = coordinateInfo?.shiftedBounds;
    if (!bounds) return 0;
    const min = bounds.min.y;
    const max = bounds.max.y;
    if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return 0;
    return (min + max) * 0.5;
  }, [coordinateInfo]);

  const gridSectionClip = useMemo<SectionClipForGrid | undefined>(() => {
    if (!sectionPlane.enabled || sectionPlane.axis !== 'down' || !sectionRange) {
      return undefined;
    }
    const posWorld = sectionRange.min + (sectionPlane.position / 100) * (sectionRange.max - sectionRange.min);
    const GRID_CLIP_HALF_BAND_M = 1.5;
    return {
      enabled: true,
      posWorld,
      viewDepth: GRID_CLIP_HALF_BAND_M,
      axis: sectionPlane.axis,
    };
  }, [sectionPlane.enabled, sectionPlane.axis, sectionPlane.position, sectionRange]);

  const symbolicVisibility = useMemo(
    () => ({ hidden: hiddenEntities, isolated: isolatedEntities }),
    [hiddenEntities, isolatedEntities],
  );
  const symbolicLineChannels = useSymbolicAnnotations({
    enabled: ifcAnnotationsVisible,
    gridEnabled: ifcGridVisible,
    gridSectionClip,
    fallbackY: annotationFallbackY,
    visibility: symbolicVisibility,
  });
  const { texts: annotationTexts3D, fills: annotationFills3D } = useSymbolicAnnotationsRichData({
    enabled: ifcAnnotationsVisible,
    gridEnabled: ifcGridVisible,
    gridSectionClip,
    fallbackY: annotationFallbackY,
    visibility: symbolicVisibility,
  });
  const alignmentVertices3D = useAlignmentLines3D();
  useViewportSymbolicUploads({
    rendererRef,
    isInitialized,
    gpuRecoveryEpoch,
    annotation: symbolicLineChannels.annotation,
    alignment: alignmentVertices3D,
    grid: symbolicLineChannels.grid,
    gridVisible: ifcGridVisible,
    annotationCountRef: annotationLineVertexCountRef,
    fills: annotationFills3D,
    texts: annotationTexts3D,
  });

  useLandXmlRendererOverlay(rendererRef, isInitialized, gpuRecoveryEpoch);
  return null;
}

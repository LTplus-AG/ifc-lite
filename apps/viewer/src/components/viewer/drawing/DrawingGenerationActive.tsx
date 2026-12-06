/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy 2D drawing generation + extra section-cap engine, mounted by
 * `DrawingRuntimeHost` once the Drawing panel opens, the Section tool activates,
 * or a drawing exists. Keeps `useDrawingGeneration` and `@ifc-lite/drawing-2d`
 * off the initial viewer boot bundle.
 */

import { useEffect, useMemo } from 'react';
import type { GeometryResult } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { useIfc } from '@/hooks/useIfc';
import { usePlacementCoordinateInfo } from '@/hooks/usePlacementCoordinateInfo';
import { useDrawingGeneration } from '@/hooks/useDrawingGeneration';
import { useExtraSectionCaps } from '@/hooks/useExtraSectionCaps';
import { placedViewGeometry } from '@/lib/model-placement/view-geometry';
import { publishDrawingRuntime } from '@/lib/drawing/drawing-runtime';
import { isDrawingPanelShown } from '@/lib/section-drawing-settled';

export interface DrawingGenerationActiveProps {
  mergedGeometry?: GeometryResult | null;
  computedIsolatedIds?: Set<number> | null;
}

export function DrawingGenerationActive({
  mergedGeometry,
  computedIsolatedIds,
}: DrawingGenerationActiveProps = {}): null {
  const panelVisible = useViewerStore(isDrawingPanelShown);
  const sourceDrawing = useViewerStore((s) => s.drawing2D);
  const setDrawing = useViewerStore((s) => s.setDrawing2D);
  const setDrawingStatus = useViewerStore((s) => s.setDrawing2DStatus);
  const setDrawingProgress = useViewerStore((s) => s.setDrawing2DProgress);
  const setDrawingError = useViewerStore((s) => s.setDrawing2DError);
  const displayOptions = useViewerStore((s) => s.drawing2DDisplayOptions);
  const typeVisibility = useViewerStore((s) => s.typeVisibility);
  const sectionPlane = useViewerStore((s) => s.sectionPlane);
  const activeTool = useViewerStore((s) => s.activeTool);
  const models = useViewerStore((s) => s.models);
  const { geometryResult: legacyGeometryResult, ifcDataStore } = useIfc();

  const placement = useViewerStore((state) => state.modelPlacement);
  const placedCoordinateInfo = usePlacementCoordinateInfo((mergedGeometry ?? legacyGeometryResult)?.coordinateInfo);
  const drawingActive = panelVisible || (activeTool === 'section' && displayOptions.show3DOverlay);
  const geometryResult = useMemo(() => {
    const source = mergedGeometry ?? legacyGeometryResult;
    return source && drawingActive ? { ...placedViewGeometry(source), coordinateInfo: placedCoordinateInfo ?? source.coordinateInfo } : source;
    // placement invalidates placedViewGeometry when a model moves or rotates
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mergedGeometry, legacyGeometryResult, placement, placedCoordinateInfo, drawingActive]);

  const hiddenEntities = useViewerStore((s) => s.hiddenEntities);
  const isolatedEntities = useViewerStore((s) => s.isolatedEntities);
  const { generateDrawing, isRegenerating } = useDrawingGeneration({
    geometryResult, ifcDataStore, sectionPlane, displayOptions, typeVisibility,
    combinedHiddenIds: hiddenEntities, combinedIsolatedIds: isolatedEntities, computedIsolatedIds,
    models, panelVisible, activeTool, drawing: sourceDrawing,
    setDrawing, setDrawingStatus, setDrawingProgress, setDrawingError,
  });

  useExtraSectionCaps(geometryResult, computedIsolatedIds);

  const sourceCoordinateInfo = (mergedGeometry ?? legacyGeometryResult)?.coordinateInfo;
  useEffect(() => {
    publishDrawingRuntime({ geometryResult, sourceCoordinateInfo, generateDrawing, isRegenerating });
    return () => publishDrawingRuntime(null);
  }, [geometryResult, sourceCoordinateInfo, generateDrawing, isRegenerating]);

  return null;
}

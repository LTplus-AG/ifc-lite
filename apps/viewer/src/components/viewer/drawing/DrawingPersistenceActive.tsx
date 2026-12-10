/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Active 2D drawing persistence bridge, lazy-mounted once a model loads. */

import { useMemo } from 'react';
import type { GeometryResult } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { usePlacementCoordinateInfo } from '@/hooks/usePlacementCoordinateInfo';
import { useDrawing2DPersistence, useRestoredSectionPlane } from '@/hooks/useDrawing2DPersistence';
import { useDrawingMarkupRestoreOnLoad } from '@/hooks/useDrawingMarkupRestoreOnLoad';
import { isDrawingPanelShown } from '@/lib/section-drawing-settled';

export function DrawingPersistenceActive({ mergedGeometry }: { mergedGeometry?: GeometryResult | null } = {}): null {
  const legacyGeometryResult = useViewerStore((s) => s.geometryResult);
  const activeModelGeometry = useViewerStore((s) => (s.activeModelId ? s.models.get(s.activeModelId)?.geometryResult ?? null : null));
  const panelVisible = useViewerStore(isDrawingPanelShown);
  const activeTool = useViewerStore((s) => s.activeTool);
  const show3DOverlay = useViewerStore((s) => s.drawing2DDisplayOptions.show3DOverlay);
  const source = mergedGeometry ?? legacyGeometryResult ?? activeModelGeometry;
  const placedCoordinateInfo = usePlacementCoordinateInfo(source?.coordinateInfo);
  const drawingActive = panelVisible || (activeTool === 'section' && show3DOverlay);
  const geometryResult = useMemo(
    () => (source && drawingActive ? { ...source, coordinateInfo: placedCoordinateInfo ?? source.coordinateInfo } : source),
    [source, drawingActive, placedCoordinateInfo],
  );
  useDrawing2DPersistence();
  useDrawingMarkupRestoreOnLoad();
  useRestoredSectionPlane(geometryResult);
  return null;
}

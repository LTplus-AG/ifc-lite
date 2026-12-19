/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useRef } from 'react';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { Button } from '@/components/ui/button';
import { useVisibilityState } from '@/hooks/useViewerSelectors';
import { useTranslation } from '@/i18n';
import { effectiveIsolatedIds } from '@/lib/effective-isolation';
import { intersectRayWithHorizontalPlane } from '@/lib/geo/cesium-placement';
import { viewerPointToPlacementWorld } from '@/lib/geo/placement-rotation';
import { isGeometryLoadStreaming } from '@/lib/pick-gating';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { useViewerStore } from '@/store';
import type { TypeHiddenIds } from '../type-hidden-index';
import { createZoomSurfacePicker } from '../zoomSurface';
import { rayFromPointerEvent } from './placement-gizmo-geometry';

interface RotationPivotPickerProps {
  modelId: string;
  coordinateInfo?: CoordinateInfo;
  groundY: number;
  typeHidden?: TypeHiddenIds;
  computedIsolatedIds?: Set<number> | null;
}

export function RotationPivotPicker({
  modelId, coordinateInfo, groundY, typeHidden, computedIsolatedIds,
}: RotationPivotPickerProps) {
  const { t } = useTranslation();
  const { hiddenEntities, isolatedEntities } = useVisibilityState(typeHidden);
  const pending = useRef(false);
  // Draft identity also scopes a GPU pick that finishes after cancellation,
  // model replacement, reset or a subsequent pick session.
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      const state = useViewerStore.getState();
      if (event.defaultPrevented || event.key !== 'Escape' || state.cesiumPlacementDraftModelId !== modelId) return;
      event.preventDefault();
      event.stopPropagation();
      state.updateCesiumPlacementDraft({ pickingRotationPivot: false });
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [modelId]);

  async function pick(event: React.MouseEvent<HTMLButtonElement>) {
    if (pending.current) return;
    const renderer = getGlobalRenderer();
    const canvas = renderer?.getCanvas();
    const rect = canvas?.getBoundingClientRect();
    if (!renderer || !canvas || !rect || rect.width <= 0 || rect.height <= 0) return;
    const keyboard = event.detail === 0 && event.clientX === 0 && event.clientY === 0;
    const clientX = keyboard ? rect.left + rect.width / 2 : event.clientX;
    const clientY = keyboard ? rect.top + rect.height / 2 : event.clientY;
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const camera = renderer.getCamera();
    const select = createZoomSurfacePicker(renderer, camera, () => ({
      isStreaming: isGeometryLoadStreaming(useViewerStore.getState()),
      hiddenIds: hiddenEntities,
      isolatedIds: effectiveIsolatedIds(computedIsolatedIds, isolatedEntities),
    }));
    const { cesiumPlacementDraft: draft } = useViewerStore.getState();
    const ray = rayFromPointerEvent(clientX, clientY);
    pending.current = true;
    try {
      const surface = select(x, y) ?? await select.probed?.(x, y);
      const state = useViewerStore.getState();
      if (!state.cesiumPlacementEditMode || state.cesiumPlacementDraftModelId !== modelId
        || state.cesiumPlacementDraft !== draft || !draft?.pickingRotationPivot) return;
      const point = surface ?? (ray && intersectRayWithHorizontalPlane(ray, groundY));
      if (!point || ![point.x, point.y, point.z].every(Number.isFinite)) return;
      state.updateCesiumPlacementDraft({
        rotationPivot: { kind: 'point', world: viewerPointToPlacementWorld(point, coordinateInfo) },
        pickingRotationPivot: false,
      });
    } catch (error) {
      console.warn('[placement] Could not pick a rotation pivot', error);
    } finally {
      pending.current = false;
    }
  }

  return (
    <>
      <Button type="button" variant="ghost" className="absolute inset-0 z-23 h-full w-full cursor-crosshair hover:bg-transparent"
        aria-label={t('cesiumGeo.placement.pivotPick')} onClick={pick} />
      <output className="pointer-events-none absolute left-1/2 top-3 z-24 -translate-x-1/2 rounded-md border bg-background px-3 py-2 text-xs shadow">
        {t('cesiumGeo.placement.pivotPickHint')}
      </output>
    </>
  );
}

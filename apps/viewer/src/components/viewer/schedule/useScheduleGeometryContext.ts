/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useMemo } from 'react';
import { useTranslation } from '@/i18n';
import { storedFlatElements } from '@/lib/geometry-backing/stored-flat-evidence';
import { keepsFlatMeshesStored, ModelShapesUnreadableError } from '@/lib/geometry-backing/stored-flat-meshes';
import { storedShapesDisplaced } from '@/lib/geometry-backing/stored-shapes-frame';
import { placementFor } from '@/lib/model-placement/state';
import { useViewerStore, type ViewerState } from '@/store';
import { resolveScheduleSourceModelId } from '@/store/slices/schedule-edit-helpers';
import type { FederatedModel } from '@/store/types';
import type { GenerateModelContext, StoredElementHeightBand } from './generate-schedule.js';

type ScheduleGeometryState = Pick<
  ViewerState,
  'models' | 'getMutationView' | 'resolveGlobalIdInModel' | 'toGlobalId' | 'modelPlacement'
>;

export interface ScheduleGeometryAvailability {
  readonly hasGeometry: boolean;
  readonly unavailableReason?: string;
}

const NO_SCHEDULE_GEOMETRY: ScheduleGeometryAvailability = { hasGeometry: false };

/**
 * O(1) availability check for the `IfcElement` height-slice strategy on one model.
 * Avoids collecting or retaining per-element stored height rows until Height is requested.
 */
export function scheduleGeometryAvailabilityForModel(
  state: ScheduleGeometryState,
  model: FederatedModel | undefined,
): ScheduleGeometryAvailability {
  if (!model) return NO_SCHEDULE_GEOMETRY;
  const meshes = model.geometryResult?.meshes ?? [];
  if (keepsFlatMeshesStored(model)) {
    if (storedShapesDisplaced(state, model)) {
      return {
        hasGeometry: false,
        unavailableReason: new ModelShapesUnreadableError(model, undefined, 'modelLoad.shapesDisplaced').message,
      };
    }
    if (meshes.length > 0) return { hasGeometry: true };
    for (const { renderBox } of storedFlatElements(state, model)) {
      if (renderBox) return { hasGeometry: true };
    }
    return NO_SCHEDULE_GEOMETRY;
  }
  return meshes.length > 0 ? { hasGeometry: true } : NO_SCHEDULE_GEOMETRY;
}

/**
 * Geometry context for the `IfcElement` height-slice strategy on one model.
 * Includes stored flat elements when the model was reopened from OPFS (#14770),
 * and reports a refusal reason instead of returning partial geometry when those
 * stored shapes are displaced (e.g. while the model is turned).
 */
export function scheduleGeometryContextForModel(
  state: ScheduleGeometryState,
  model: FederatedModel | undefined,
): GenerateModelContext | null {
  if (!model) return null;
  const meshes = model.geometryResult?.meshes ?? [];
  const idOffset = model.idOffset ?? 0;
  if (keepsFlatMeshesStored(model)) {
    if (storedShapesDisplaced(state, model)) {
      return {
        meshes: [],
        idOffset,
        geometryUnavailableReason: new ModelShapesUnreadableError(model, undefined, 'modelLoad.shapesDisplaced').message,
      };
    }
    const storedElements: StoredElementHeightBand[] = [];
    for (const { globalId, renderBox } of storedFlatElements(state, model)) {
      if (!renderBox) continue;
      const localId = state.resolveGlobalIdInModel(model.id, globalId)?.expressId;
      if (localId === undefined) continue;
      storedElements.push({
        localId,
        minY: renderBox.min[1],
        maxY: renderBox.max[1],
        ifcType: model.ifcDataStore?.entities?.getTypeName?.(localId) || 'IfcElement',
      });
    }
    if (meshes.length === 0 && storedElements.length === 0) return null;
    return { meshes, idOffset, storedElements };
  }
  if (meshes.length === 0) return null;
  return { meshes, idOffset };
}

/**
 * Subscribe only to shape-affecting revisions, geometry content updates, and heading —
 * never re-rendering or rebuilding stored height rows on unrelated property edits.
 */
function useScheduleGeometryInvalidation(sourceModelId: string | null) {
  const { locale } = useTranslation();
  const mutationView = useViewerStore((s) => (sourceModelId ? s.mutationViews.get(sourceModelId) ?? null : null));
  const shapeRevision = useViewerStore((s) => {
    if (!sourceModelId) return 0;
    void s.mutationVersion;
    return s.mutationViews.get(sourceModelId)?.getShapeRevision() ?? 0;
  });
  const geometryContentVersion = useViewerStore((s) => (sourceModelId ? s.geometryContentVersion : 0));
  const heading = useViewerStore((s) => (sourceModelId ? placementFor(s.modelPlacement, sourceModelId).rotation.angle : 0));
  return { mutationView, shapeRevision, geometryContentVersion, heading, locale };
}

/** O(1) availability of height-slice geometry for the active schedule source model. */
export function useScheduleGeometryAvailability(
  models: ReadonlyMap<string, FederatedModel>,
  activeModelId: string | null,
  enabled = true,
): ScheduleGeometryAvailability {
  const sourceModelId = enabled ? resolveScheduleSourceModelId(models, activeModelId) : null;
  const { mutationView, shapeRevision, geometryContentVersion, heading, locale } = useScheduleGeometryInvalidation(sourceModelId);
  return useMemo(() => {
    if (!sourceModelId) return NO_SCHEDULE_GEOMETRY;
    return scheduleGeometryAvailabilityForModel(useViewerStore.getState(), models.get(sourceModelId));
    // Recompute only when geometry, shape edits, model heading, or UI locale change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [models, sourceModelId, mutationView, shapeRevision, geometryContentVersion, heading, locale]);
}

/** Mesh inputs for the geometry-slice schedule strategy, scoped to one model. */
export function useScheduleGeometryContext(
  models: ReadonlyMap<string, FederatedModel>,
  activeModelId: string | null,
  enabled = true,
): GenerateModelContext | null {
  const sourceModelId = enabled ? resolveScheduleSourceModelId(models, activeModelId) : null;
  const { mutationView, shapeRevision, geometryContentVersion, heading, locale } = useScheduleGeometryInvalidation(sourceModelId);
  return useMemo(() => {
    if (!sourceModelId) return null;
    return scheduleGeometryContextForModel(useViewerStore.getState(), models.get(sourceModelId));
    // Recompute only when geometry, shape edits, model heading, or UI locale change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [models, sourceModelId, mutationView, shapeRevision, geometryContentVersion, heading, locale]);
}

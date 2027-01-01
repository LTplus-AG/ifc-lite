/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The georeference edit session's non-visual state: the live draft, its
 * deltas against the saved anchor, the map-absolute guard, and the
 * apply/reset/nudge actions. Extracted from the former `CesiumPlacementEditor`
 * monolith (#5505) so both halves that need it — `CesiumPlacementGizmo` (the
 * scene-mounted drag handles, which also needs screen projection) and
 * `GeoreferenceTab` (the docked `placement` panel's content) — read the same
 * derived numbers without duplicating the map-absolute-guard math. The
 * underlying draft itself already lives in the store (`cesiumPlacementDraft`),
 * so two independent calls to this hook stay in lock-step for free.
 */
import { isFeatureEnabled } from '@/lib/features';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import { usePlacementProjectionKind } from '@/lib/geo/use-placement-projection-kind';
import { toast } from '@/components/ui/toast';
import { useTranslation } from '@/i18n';
import { getMapUnitScale, metersToMapUnits } from '@/lib/geo/cesium-placement';
import { effectiveMapConversionForGeometry } from '@/lib/geo/map-absolute';
import { useViewerStore, type CesiumPlacementDraft } from '@/store';
import { shownRefusal } from '@/lib/refusal';
import { canMutate } from '@/store/mutation-permission';
import type { Vec3 } from '@ifc-lite/geometry';
import { placementDraftConversion, placementTransformOf, samePlacementTransform } from '@/lib/geo/placement-draft';
import { placementPivotWorld, rotatePlacementAboutPivot } from '@/lib/geo/placement-rotation';
import { axisAngleDegrees, normalizeDegrees, round2 } from './cesium-placement-math';

export interface CesiumPlacementControllerProps {
  modelId: string;
  mapConversion: MapConversion;
  baseMapConversion: MapConversion;
  projectedCRS?: ProjectedCRS;
  coordinateInfo?: CoordinateInfo;
  lengthUnitScale?: number;
}

export function useCesiumPlacementController({
  modelId,
  mapConversion,
  baseMapConversion,
  projectedCRS,
  coordinateInfo,
  lengthUnitScale: statedLengthUnitScale,
}: CesiumPlacementControllerProps) {
  const lengthUnitScale = statedLengthUnitScale ?? 1;
  const { t } = useTranslation();
  const projectionKind = usePlacementProjectionKind(projectedCRS);
  // An IfcRigidOperation or WKT-defined CRS is read-only: the exporter writes
  // IfcMapConversion edits only (see GeoreferencingPanel).
  const readOnlyCoordinateOperation = baseMapConversion.operation === 'rigidOperation'
    || Boolean(projectedCRS?.wellKnownText);
  // The georeference is written into the model, so a host that switched editing off (`lib/features`) leaves it read-only.
  const switchedOff = !isFeatureEnabled('edit.model');
  const canEdit = !switchedOff && projectionKind === 'projected' && !readOnlyCoordinateOperation;
  const editMode = useViewerStore((s) => s.cesiumPlacementEditMode);
  const draftModelId = useViewerStore((s) => s.cesiumPlacementDraftModelId);
  const draft = useViewerStore((s) => s.cesiumPlacementDraft);
  const beginDraft = useViewerStore((s) => s.beginCesiumPlacementDraft);
  const updateStoredDraft = useViewerStore((s) => s.updateCesiumPlacementDraft);
  const resetDraft = useViewerStore((s) => s.resetCesiumPlacementDraft);
  const setEditMode = useViewerStore((s) => s.setCesiumPlacementEditMode);
  const setActiveTool = useViewerStore((s) => s.setActiveTool);
  const setGeorefFields = useViewerStore((s) => s.setGeorefFields);

  // Bootstrap a real draft in the store as soon as editing starts. Without
  // this, the gizmo and Georeference tab can disagree on the baseline.
  // Both callers run this effect, which is idempotent per model (#5505).
  // A draft without changes follows its saved base, so that undoing an applied
  // move does not leave that move behind as a pending one.
  const draftBase = useRef<MapConversion | null>(null);
  useEffect(() => {
    if (!editMode || !canEdit) return;
    const previousBase = draftBase.current;
    draftBase.current = baseMapConversion;
    if (draftModelId !== modelId || !draft) {
      beginDraft(modelId, baseMapConversion);
    } else if (previousBase && previousBase !== baseMapConversion
      && samePlacementTransform(draft, placementTransformOf(previousBase))
      && !samePlacementTransform(draft, placementTransformOf(baseMapConversion))) {
      updateStoredDraft(placementTransformOf(baseMapConversion));
    }
  }, [baseMapConversion, beginDraft, canEdit, draft, draftModelId, editMode, modelId, updateStoredDraft]);

  const activeDraft = useMemo<CesiumPlacementDraft>(() => draftModelId === modelId && draft
    ? draft
    : placementTransformOf(mapConversion), [draft, draftModelId, modelId, mapConversion]);

  const mapUnitScale = getMapUnitScale(projectedCRS, lengthUnitScale);
  const mapUnitSuffix = mapUnitScale === 1 ? 'm' : 'map units';
  const baseAngle = axisAngleDegrees(baseMapConversion);
  const activeAngle = axisAngleDegrees(activeDraft);
  const deltaE = activeDraft.eastings - baseMapConversion.eastings;
  const deltaN = activeDraft.northings - baseMapConversion.northings;
  const deltaH = activeDraft.orthogonalHeight - baseMapConversion.orthogonalHeight;
  const deltaAngle = normalizeDegrees(activeAngle - baseAngle);
  const dirty = Math.abs(deltaE) > 1e-6 || Math.abs(deltaN) > 1e-6 || Math.abs(deltaH) > 1e-6 || Math.abs(deltaAngle) > 1e-6;
  const nudgeStep = round2(metersToMapUnits(1, projectedCRS, lengthUnitScale));

  // See CesiumPlacementEditor's original note (still true): both the gizmo's
  // preview and the drag math must evaluate the map-absolute guard (#2526)
  // against the SAME anchor, `{ session baseline, ...current draft }`.
  const guardConversion: MapConversion = useMemo(
    () => placementDraftConversion(baseMapConversion, activeDraft),
    [baseMapConversion, activeDraft],
  );

  const mapAbsoluteActive = useMemo(
    () => effectiveMapConversionForGeometry(guardConversion, mapUnitScale, coordinateInfo, statedLengthUnitScale) !== guardConversion,
    [guardConversion, mapUnitScale, coordinateInfo, statedLengthUnitScale],
  );

  const updateDraft = useCallback((values: Partial<CesiumPlacementDraft>) => {
    const current = useViewerStore.getState();
    if (canEdit && current.cesiumPlacementEditMode && current.cesiumPlacementDraftModelId === modelId) updateStoredDraft(values);
  }, [canEdit, modelId, updateStoredDraft]);

  const handleReset = useCallback(() => {
    if (canEdit) beginDraft(modelId, baseMapConversion);
  }, [baseMapConversion, beginDraft, canEdit, modelId]);

  const handleApply = useCallback(() => {
    if (!canEdit || !dirty || !canMutate(useViewerStore.getState(), modelId)) return;
    // Preserve prior origin on unchanged draft fields so a horizontal-only nudge does not confirm an unstated 0 height (#15192).
    const movedE = Math.abs(deltaE) > 1e-6;
    const movedN = Math.abs(deltaN) > 1e-6;
    const movedH = Math.abs(deltaH) > 1e-6;
    const turned = Math.abs(deltaAngle) > 1e-6;
    const refused = setGeorefFields(modelId, 'mapConversion', [
      { field: 'eastings', value: activeDraft.eastings, oldValue: baseMapConversion.eastings, explicit: movedE },
      { field: 'northings', value: activeDraft.northings, oldValue: baseMapConversion.northings, explicit: movedN },
      { field: 'orthogonalHeight', value: activeDraft.orthogonalHeight, oldValue: baseMapConversion.orthogonalHeight, explicit: movedH },
      // MapConversion's cos/sin pair is optional in the IFC schema. A value the file does not state is recorded as
      // missing, so that undo removes it and leaves no axis value behind that the file does not state (#14814).
      // Written only when the model was turned: a move alone states no rotation the file does not (#14849).
      ...(turned ? [
        { field: 'xAxisAbscissa', value: activeDraft.xAxisAbscissa, oldValue: baseMapConversion.xAxisAbscissa, explicit: true },
        { field: 'xAxisOrdinate', value: activeDraft.xAxisOrdinate, oldValue: baseMapConversion.xAxisOrdinate, explicit: true },
      ] : []),
    ]);
    if (refused) {
      toast.error(shownRefusal(refused, t));
      return;
    }
    resetDraft();
    toast.success(t('cesiumGeo.placement.toastApplied'));
  }, [activeDraft, baseMapConversion, canEdit, deltaAngle, deltaE, deltaH, deltaN, dirty, modelId, resetDraft, setGeorefFields, t]);

  const nudge = useCallback((eastDelta: number, northDelta: number) => {
    updateDraft({
      eastings: round2(activeDraft.eastings + eastDelta),
      northings: round2(activeDraft.northings + northDelta),
    });
  }, [activeDraft.eastings, activeDraft.northings, updateDraft]);

  const nudgeHeight = useCallback((heightDelta: number) => {
    updateDraft({ orthogonalHeight: round2(activeDraft.orthogonalHeight + heightDelta) });
  }, [activeDraft.orthogonalHeight, updateDraft]);

  const rotationPivotWorld = useMemo(
    () => placementPivotWorld(activeDraft.rotationPivot, coordinateInfo),
    [activeDraft.rotationPivot, coordinateInfo],
  );
  const setRotationAngle = useCallback((angle: number, start: MapConversion = guardConversion, pivot: Vec3 = rotationPivotWorld) => {
    const changes = rotatePlacementAboutPivot(start, angle, pivot, projectedCRS, lengthUnitScale, coordinateInfo);
    if (!changes) return false;
    updateDraft(changes);
    return true;
  }, [coordinateInfo, guardConversion, lengthUnitScale, projectedCRS, rotationPivotWorld, updateDraft]);

  const nudgeRotation = (angleDelta: number) => setRotationAngle(activeAngle + angleDelta);

  const handleClose = useCallback(() => {
    setEditMode(false);
    setActiveTool('select');
    resetDraft();
  }, [resetDraft, setActiveTool, setEditMode]);

  const beginEditing = useCallback(() => {
    if (canEdit) setEditMode(true);
  }, [canEdit, setEditMode]);

  return {
    editMode: editMode && canEdit, canEdit, switchedOff, readOnlyCoordinateOperation, draftModelId, draft, activeDraft, updateDraft,
    mapUnitScale, mapUnitSuffix, activeAngle, deltaE, deltaN, deltaH, deltaAngle,
    dirty, nudgeStep, guardConversion, mapAbsoluteActive,
    handleReset, handleApply, handleClose, beginEditing,
    nudge, nudgeHeight, nudgeRotation, setRotationAngle, rotationPivotWorld,
  };
}

export type CesiumPlacementController = ReturnType<typeof useCesiumPlacementController>;

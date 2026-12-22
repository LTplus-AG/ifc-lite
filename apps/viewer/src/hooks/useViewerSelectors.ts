/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Organized store selectors for the Viewport component
 * Groups 47+ store subscriptions into logical categories for better maintainability
 * Extracted from Viewport.tsx for reusability
 */

import { useMemo, useRef } from 'react';
import { shallow } from 'zustand/shallow';
import { modelHiddenEntities } from '../lib/visibility/model-hidden-entities.js';
import { resolveViewHiddenEntities, retypedClasses, withClassHiddenRetypes } from '../lib/visibility/structural-view.js';
import { classFilterActive, type RetypedClasses } from '../store/typeVisibilityFilter.js';
import { useViewerStore } from '../store/index.js';
import { withTypeHidden, type TypeHiddenIds } from '../components/viewer/type-hidden-index.js';
import { useStoreyContextVisibility } from './useStoreyContext.js';
import { effectiveGhostExcept, isSnapXrayActive } from '../lib/snap/corner-assist.js';

/**
 * Selection-related store state and actions
 */
export function useSelectionState() {
  const selectedEntityId = useViewerStore((state) => state.selectedEntityId);
  const selectedEntityIds = useViewerStore((state) => state.selectedEntityIds);
  const setSelectedEntityId = useViewerStore((state) => state.setSelectedEntityId);
  const setSelectedEntity = useViewerStore((state) => state.setSelectedEntity);
  const toggleSelection = useViewerStore((state) => state.toggleSelection);
  const models = useViewerStore((state) => state.models);

  return {
    selectedEntityId,
    selectedEntityIds,
    setSelectedEntityId,
    setSelectedEntity,
    toggleSelection,
    models,
  };
}

/**
 * Visibility-related store state (hidden/isolated entities), as the 3D
 * viewport draws it: model visibility, the workspace storey context and the
 * ids type visibility hides (`typeHidden`, #10264) folded in. The store's own
 * `hiddenEntities` is never written.
 */
export function useVisibilityState(typeHidden?: TypeHiddenIds) {
  const structuralViewMode = useViewerStore((s) => s.structuralViewMode);
  const ifcDataStore = useViewerStore((s) => s.ifcDataStore);
  const mutationViews = useViewerStore((s) => s.mutationViews);
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const userHiddenEntities = useViewerStore((state) => state.hiddenEntities);
  const models = useViewerStore((state) => state.models);
  const geometryContentVersion = useViewerStore((state) => state.geometryContentVersion);
  const toGlobalId = useViewerStore((state) => state.toGlobalId);
  const typeVisibility = useViewerStore((state) => state.typeVisibility);
  const viewHidden = useMemo(() => {
    const masked = resolveViewHiddenEntities({ models, ifcDataStore, mutationViews, structuralViewMode,
      hiddenEntities: modelHiddenEntities(models, userHiddenEntities, toGlobalId), toGlobalId });
    return withClassHiddenRetypes({ models, ifcDataStore, mutationViews, toGlobalId }, masked, typeVisibility);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- edits change the mutation views in place, and a geometry batch can land in a hidden model's mesh list in place
  }, [models, userHiddenEntities, toGlobalId, geometryContentVersion, structuralViewMode, ifcDataStore, mutationVersion, mutationViews, typeVisibility]);
  // Separate, so a streamed batch's type-hidden ids do not re-run the structural mask over every entity.
  const hiddenEntities = useMemo(() => withTypeHidden(viewHidden, typeHidden), [viewHidden, typeHidden]);
  const isolatedEntities = useViewerStore((state) => state.isolatedEntities);
  const userGhostExcept = useViewerStore((state) => state.ghostExceptEntities);
  // The Model workspace hides (or ghosts) the storeys above the one being
  // drawn on, on top of the user's own sets (#6232 D9).
  const { hidden, ghostExcept } = useStoreyContextVisibility({ hidden: hiddenEntities, ghostExcept: userGhostExcept });
  // X-ray while picking a snap point (#11504): everything translucent, without writing the store's channel.
  const snapXray = useViewerStore((s) => isSnapXrayActive(s));

  return {
    hiddenEntities: hidden,
    isolatedEntities,
    ghostExceptEntities: effectiveGhostExcept(snapXray, ghostExcept),
  };
}

const NO_RETYPES: RetypedClasses = new Map();

/** `retypedClasses` for the mesh filters. Keeps its identity until a retype
 *  changes the contents, and stays empty while no class filter is active, so
 *  edits that cannot move a mesh do not rebuild filtered meshes, drawings or caps. */
export function useRetypedClasses(): RetypedClasses {
  const active = useViewerStore((s) => classFilterActive(s.typeVisibility, s.structuralViewMode));
  const models = useViewerStore((s) => s.models);
  const ifcDataStore = useViewerStore((s) => s.ifcDataStore);
  const mutationViews = useViewerStore((s) => s.mutationViews);
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const toGlobalId = useViewerStore((s) => s.toGlobalId);
  const previous = useRef(NO_RETYPES);
  return useMemo(() => {
    if (!active) return NO_RETYPES;
    const next = retypedClasses({ models, ifcDataStore, mutationViews, toGlobalId });
    if (!shallow(previous.current, next)) previous.current = next;
    return previous.current;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a retype edits its mutation view in place
  }, [active, models, ifcDataStore, mutationViews, mutationVersion, toGlobalId]);
}

/**
 * Tool-related store state and actions
 */
export function useToolState() {
  const activeTool = useViewerStore((state) => state.activeTool);
  const sectionPlane = useViewerStore((state) => state.sectionPlane);
  const sectionPickMode = useViewerStore((state) => state.sectionPickMode);
  const setSectionPlaneFromFace = useViewerStore((state) => state.setSectionPlaneFromFace);
  const setSectionPickMode = useViewerStore((state) => state.setSectionPickMode);
  const setSectionPickPreview = useViewerStore((state) => state.setSectionPickPreview);
  const setSectionCustomDistance = useViewerStore((state) => state.setSectionCustomDistance);

  return {
    activeTool,
    sectionPlane,
    sectionPickMode,
    setSectionPlaneFromFace,
    setSectionPickMode,
    setSectionPickPreview,
    setSectionCustomDistance,
  };
}

/**
 * Measurement-related store state and actions
 */
export function useMeasurementState() {
  // Basic measurement state
  const measurements = useViewerStore((state) => state.measurements);
  const activeMeasurement = useViewerStore((state) => state.activeMeasurement);

  // Measurement actions
  const startMeasurement = useViewerStore((state) => state.startMeasurement);
  const updateMeasurement = useViewerStore((state) => state.updateMeasurement);
  const finalizeMeasurement = useViewerStore((state) => state.finalizeMeasurement);
  const cancelMeasurement = useViewerStore((state) => state.cancelMeasurement);
  const updateMeasurementScreenCoords = useViewerStore((state) => state.updateMeasurementScreenCoords);

  // Snap state
  const snapEnabled = useViewerStore((state) => state.snapEnabled);
  const setSnapTarget = useViewerStore((state) => state.setSnapTarget);
  const setSnapVisualization = useViewerStore((state) => state.setSnapVisualization);

  // Edge lock state for magnetic snapping
  const edgeLockState = useViewerStore((state) => state.edgeLockState);
  const setEdgeLock = useViewerStore((state) => state.setEdgeLock);
  const updateEdgeLockPosition = useViewerStore((state) => state.updateEdgeLockPosition);
  const clearEdgeLock = useViewerStore((state) => state.clearEdgeLock);
  const incrementEdgeLockStrength = useViewerStore((state) => state.incrementEdgeLockStrength);

  // Orthogonal constraint for shift+drag measurements
  const measurementConstraintEdge = useViewerStore((state) => state.measurementConstraintEdge);
  const setMeasurementConstraintEdge = useViewerStore((state) => state.setMeasurementConstraintEdge);
  const updateConstraintActiveAxis = useViewerStore((state) => state.updateConstraintActiveAxis);
  const clearMeasurementConstraintEdge = useViewerStore((state) => state.clearMeasurementConstraintEdge);

  return {
    // State
    measurements,
    activeMeasurement,
    snapEnabled,
    edgeLockState,
    measurementConstraintEdge,

    // Actions
    startMeasurement,
    updateMeasurement,
    finalizeMeasurement,
    cancelMeasurement,
    updateMeasurementScreenCoords,
    setSnapTarget,
    setSnapVisualization,
    setEdgeLock,
    updateEdgeLockPosition,
    clearEdgeLock,
    incrementEdgeLockStrength,
    setMeasurementConstraintEdge,
    updateConstraintActiveAxis,
    clearMeasurementConstraintEdge,
  };
}

/**
 * Camera-related store actions
 */
export function useCameraState() {
  const updateCameraRotationRealtime = useViewerStore((state) => state.updateCameraRotationRealtime);
  const updateScaleRealtime = useViewerStore((state) => state.updateScaleRealtime);
  const setCameraCallbacks = useViewerStore((state) => state.setCameraCallbacks);

  return {
    updateCameraRotationRealtime,
    updateScaleRealtime,
    setCameraCallbacks,
  };
}

/**
 * Hover/tooltip-related store state and actions
 */
export function useHoverState() {
  const hoverTooltipsEnabled = useViewerStore((state) => state.hoverTooltipsEnabled);
  const hoverHighlightEnabled = useViewerStore((state) => state.hoverHighlightEnabled);
  const setHoverState = useViewerStore((state) => state.setHoverState);
  const clearHover = useViewerStore((state) => state.clearHover);
  const setHoverHighlightEnabled = useViewerStore((state) => state.setHoverHighlightEnabled);

  return {
    hoverTooltipsEnabled,
    hoverHighlightEnabled,
    setHoverState,
    clearHover,
    setHoverHighlightEnabled,
  };
}

/**
 * Theme-related store state
 */
export function useThemeState() {
  const theme = useViewerStore((state) => state.theme);
  const isMobile = useViewerStore((state) => state.isMobile);
  const visualEnhancementsEnabled = useViewerStore((state) => state.visualEnhancementsEnabled);
  const contactShadingQuality = useViewerStore((state) => state.contactShadingQuality);
  const contactShadingIntensity = useViewerStore((state) => state.contactShadingIntensity);
  const contactShadingRadius = useViewerStore((state) => state.contactShadingRadius);
  const separationLinesEnabled = useViewerStore((state) => state.separationLinesEnabled);
  const separationLinesQuality = useViewerStore((state) => state.separationLinesQuality);
  const separationLinesIntensity = useViewerStore((state) => state.separationLinesIntensity);
  const separationLinesRadius = useViewerStore((state) => state.separationLinesRadius);

  return {
    theme,
    isMobile,
    visualEnhancementsEnabled,
    contactShadingQuality,
    contactShadingIntensity,
    contactShadingRadius,
    separationLinesEnabled,
    separationLinesQuality,
    separationLinesIntensity,
    separationLinesRadius,
  };
}

/**
 * Context menu-related store actions
 */
export function useContextMenuState() {
  const openContextMenu = useViewerStore((state) => state.openContextMenu);

  return {
    openContextMenu,
  };
}

/**
 * Color update-related store state and actions
 */
export function useColorUpdateState() {
  const pendingColorUpdates = useViewerStore((state) => state.pendingColorUpdates);
  const pendingMeshColorUpdates = useViewerStore((state) => state.pendingMeshColorUpdates);
  const pendingMeshRemovals = useViewerStore((state) => state.pendingMeshRemovals);
  const pendingMeshTranslations = useViewerStore((state) => state.pendingMeshTranslations);
  const clearPendingColorUpdates = useViewerStore((state) => state.clearPendingColorUpdates);
  const clearPendingMeshColorUpdates = useViewerStore((state) => state.clearPendingMeshColorUpdates);
  const clearPendingMeshRemovals = useViewerStore((state) => state.clearPendingMeshRemovals);
  const pruneGeometryMeshes = useViewerStore((state) => state.pruneGeometryMeshes);
  const clearPendingMeshTranslations = useViewerStore((state) => state.clearPendingMeshTranslations);
  const pendingMeshRotations = useViewerStore((state) => state.pendingMeshRotations);
  const clearPendingMeshRotations = useViewerStore((state) => state.clearPendingMeshRotations);

  return {
    pendingColorUpdates,
    pendingMeshColorUpdates,
    pendingMeshRemovals,
    pendingMeshTranslations,
    pendingMeshRotations,
    clearPendingColorUpdates,
    clearPendingMeshColorUpdates,
    clearPendingMeshRemovals,
    pruneGeometryMeshes,
    clearPendingMeshTranslations,
    clearPendingMeshRotations,
  };
}

/**
 * IFC data store state
 */
export function useIfcDataState() {
  const ifcDataStore = useViewerStore((state) => state.ifcDataStore);

  return {
    ifcDataStore,
  };
}

/**
 * All viewport-related selectors combined
 * Use individual hooks above for more granular control
 */
export function useViewerSelectors() {
  return {
    selection: useSelectionState(),
    visibility: useVisibilityState(),
    tools: useToolState(),
    measurement: useMeasurementState(),
    camera: useCameraState(),
    hover: useHoverState(),
    theme: useThemeState(),
    contextMenu: useContextMenuState(),
    colorUpdates: useColorUpdateState(),
    ifcData: useIfcDataState(),
  };
}

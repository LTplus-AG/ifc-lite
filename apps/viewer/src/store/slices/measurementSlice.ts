/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Measurement state slice
 */

import type { StateCreator } from 'zustand';
import type { Measurement } from '../types.js';
import type { ViewerState } from '../index.js';
import { EDGE_LOCK_DEFAULTS } from '../constants.js';
import { createSnapAssistSlice } from './snapAssistSlice.js';
import { createMeasurePointSlice, NO_MEASURE_POINT } from './measurePointSlice.js';
import { getDefaultEdgeLockState, gestureReset, snapStateReset } from './measureGesture.js';
import type { MeasurementSlice } from './measurementSlice.types.js';
import { computeReprojectedMeasurementState, type _ReprojectedKindsMatch } from './measurementSlice.reprojection.js';
import { createMeasurementModeActions } from './measurementSlice.modes.js';

// Monotonic counter to prevent ID collisions under rapid measurement creation
let measurementCounter = 0;

export type { MeasurementSlice, _ReprojectedKindsMatch };

export { getDefaultEdgeLockState };

export const createMeasurementSlice: StateCreator<MeasurementSlice, [], [], MeasurementSlice> = (set, get) => {
  // Finishing a measurement un-hides it (#5893) — a stale chip-hidden `sceneState.measurements.visible: false` would otherwise draw nothing.
  const revealMeasurements = (): void => { (get() as Partial<ViewerState>).setMeasurementsVisible?.(true); };
  const resetMeasureGesture = (): void => set(gestureReset);
  const nextMeasurementId = (prefix: string): string => {
    measurementCounter++; // combined with timestamp to guarantee unique IDs
    return `${prefix}-${Date.now()}-${measurementCounter}`;
  };

  return {
  // Initial state
  measurements: [],
  activeMeasurement: null,
  snapTarget: null,
  snapEnabled: true,
  geoReadoutEnabled: false,
  snapVisualization: null,
  edgeLockState: getDefaultEdgeLockState(),
  measurementConstraintEdge: null,
  measureReferencePoint: null,
  measureMode: 'drag',
  measureGestureEpoch: 0,
  activePolyline: null,
  polylineMeasurements: [],
  angleKind: 'points',
  activeAngle: null,
  angleMeasurements: [],
  activeRadius: null,
  radiusMeasurements: [],
  ...createMeasurePointSlice(set),
  ...createSnapAssistSlice(set),

  // Drag-based measurement actions
  startMeasurement: (point) => set({
    activeMeasurement: {
      start: point,
      current: point,
      distance: 0,
    },
  }),

  updateMeasurement: (point) => set((state) => {
    if (!state.activeMeasurement) return {};
    const start = state.activeMeasurement.start;
    const distance = Math.sqrt(
      Math.pow(point.x - start.x, 2) +
      Math.pow(point.y - start.y, 2) +
      Math.pow(point.z - start.z, 2)
    );
    return {
      activeMeasurement: {
        start,
        current: point,
        distance,
      },
    };
  }),

  finalizeMeasurement: () => {
    set((state) => {
      if (!state.activeMeasurement) return {};
      const measurement: Measurement = { id: nextMeasurementId('m'), start: state.activeMeasurement.start, end: state.activeMeasurement.current, distance: state.activeMeasurement.distance };
      return {
        measurements: [...state.measurements, measurement],
        activeMeasurement: null,
        snapTarget: null,
        measurementConstraintEdge: null,
      };
    });
    revealMeasurements();
  },

  cancelMeasurement: resetMeasureGesture,

  deleteMeasurement: (id) => set((state) => ({
    measurements: state.measurements.filter((m) => m.id !== id),
  })),

  // "Clear all" is a gesture reset too (#8786).
  clearMeasurements: () => set((state) => ({
    ...gestureReset(state),
    measurements: [],
    activeMeasurement: null,
    snapTarget: null,
    // "Clear all" clears every kind of measurement the panel lists,
    // including any polyline sequence still in progress — a partial
    // click-sequence left behind by "clear" would be a stale trap.
    activePolyline: null,
    polylineMeasurements: [],
    activeAngle: null,
    angleMeasurements: [],
    activeRadius: null,
    radiusMeasurements: [],
    ...NO_MEASURE_POINT,
  })),

  updateMeasurementScreenCoords: (projectToScreen, viewMoved = true) => {
    const next = computeReprojectedMeasurementState(get(), projectToScreen, viewMoved);
    if (next) set(next);
  },

  // Snap actions
  setSnapTarget: (snapTarget) => set({ snapTarget }),
  setSnapVisualization: (snapVisualization) => set({ snapVisualization }),
  // Hover stops with Snap off, so nothing else would drop its lock or glyph (#8881)
  toggleSnap: () => set((state) => (state.snapEnabled ? { snapEnabled: false, ...snapStateReset() } : { snapEnabled: true })),

  // Geo readout actions
  toggleGeoReadout: () => set((state) => ({ geoReadoutEnabled: !state.geoReadoutEnabled })),

  setMeasureReferencePoint: (measureReferencePoint) => set({ measureReferencePoint }),

  // Edge lock actions
  setEdgeLock: (edge, meshExpressId, edgeT = EDGE_LOCK_DEFAULTS.INITIAL_T) => set({
    edgeLockState: {
      edge,
      meshExpressId,
      edgeT,
      lockStrength: EDGE_LOCK_DEFAULTS.INITIAL_STRENGTH,
      isCorner: false,
      cornerValence: 0,
    },
  }),

  updateEdgeLockPosition: (edgeT, isCorner, cornerValence) => set((state) => ({
    edgeLockState: {
      ...state.edgeLockState,
      edgeT,
      isCorner,
      cornerValence,
    },
  })),

  clearEdgeLock: () => set({ edgeLockState: getDefaultEdgeLockState() }),

  incrementEdgeLockStrength: () => set((state) => ({
    edgeLockState: {
      ...state.edgeLockState,
      lockStrength: Math.min(
        state.edgeLockState.lockStrength + EDGE_LOCK_DEFAULTS.STRENGTH_INCREMENT,
        EDGE_LOCK_DEFAULTS.MAX_STRENGTH
      ),
    },
  })),

  // Orthogonal constraint actions
  setMeasurementConstraintEdge: (edge) => set({ measurementConstraintEdge: edge }),
  updateConstraintActiveAxis: (axis) => set((state) => {
    if (!state.measurementConstraintEdge) return {};
    return {
      measurementConstraintEdge: {
        ...state.measurementConstraintEdge,
        activeAxis: axis,
      },
    };
  }),
  clearMeasurementConstraintEdge: () => set({ measurementConstraintEdge: null }),

  ...createMeasurementModeActions(set, { nextMeasurementId, revealMeasurements, resetMeasureGesture }),

  resetMeasureGesture,

  resetAllMeasurementState: () => set((state) => ({
    ...gestureReset(state),
    measurements: [],
    activeMeasurement: null,
    snapTarget: null,
    snapVisualization: null,
    edgeLockState: getDefaultEdgeLockState(),
    measurementConstraintEdge: null,
    // #2199 §5: RENDERER-space datum belongs to the scene it was picked in —
    // a new file is a new scene, so (unlike clearMeasurements) this must go.
    measureReferencePoint: null,
    measureMode: 'drag',
    activePolyline: null,
    polylineMeasurements: [],
    angleKind: 'points',
    activeAngle: null,
    angleMeasurements: [],
    activeRadius: null,
    radiusMeasurements: [],
    ...NO_MEASURE_POINT,
  })),
  };
};

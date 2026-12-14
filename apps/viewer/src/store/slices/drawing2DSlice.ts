/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * 2D Drawing generation state slice: manages state for generating and
 * viewing 2D architectural drawings (floor plans, sections, elevations) from the 3D model.
 */

import type { StateCreator } from 'zustand';
import type { GraphicOverrideRule } from '@ifc-lite/drawing-2d';
import { BUILT_IN_PRESETS } from '@ifc-lite/drawing-2d';
import { createDxfUnderlayActions } from './drawing2DSlice.dxfActions';
import { createAnnotation2DActions } from './drawing2DSlice.annotationActions';
import { createDimension2DActions, getDefaultDimension2DState } from './drawing2DDimensions';
import type { Drawing2DSlice, Drawing2DState, Measure2DResult } from './drawing2DSlice.types';
export type { Dimension2D, Dimension2DOrientation } from './drawing2DDimensions';
export type {
  Annotation2DTool,
  CloudAnnotation2D,
  Drawing2DSlice,
  Drawing2DState,
  Drawing2DStatus,
  DrawnSectionPlane,
  DxfUnderlayState,
  Measure2DResult,
  Point2D,
  PolygonArea2DResult,
  SelectedAnnotation2D,
  TagAnnotation2D,
  TextAnnotation2D,
} from './drawing2DSlice.types';
import { validateDrawingDisplayOptions } from '@/lib/drawing/projection-depth';
import { DEFAULT_SCAN_SECTION_THICKNESS } from '@/hooks/scanSectionDefaults';
import { DEFAULT_SCAN_OUTLINE_MAX_GAP } from '@/lib/scan-outline/scan-outline-defaults';
import { isDegenerateMeasurement } from './drawing2DDegenerateGuards';

/**
 * Single source of truth for `drawing2DDisplayOptions` defaults. Both the
 * slice initializer and `drawing2DSlice.teardown.ts` call this so
 * the two paths can't drift — the same pattern `POINT_CLOUD_DEFAULTS` uses.
 */
const getDefaultDisplayOptions = (): Drawing2DState['drawing2DDisplayOptions'] => ({
  showHiddenLines: true,
  showHatching: true,
  showAnnotations: true,
  show3DOverlay: true, // Show 3D overlay by default
  scale: 100, // 1:100 default
  useSymbolicRepresentations: false, // Default to section cut (Body geometry)
  showIfcAnnotations: true, // Mirror the 3D Class Visibility default
  constructionProjectionDepth: null,
  showConstructionProjection: null, // Reference projection (issue #979): follows the cut, on for plans (#8802)
  showScanSection: true, // Scan overlay (issue #1805) — on by default, no-op without a loaded point cloud
  scanSectionThickness: DEFAULT_SCAN_SECTION_THICKNESS,
  scanSectionOpacity: 0.9,
  scanSectionIncludeInExport: true,
  scanSectionOutline: false,
  scanSectionOutlineMaxGap: DEFAULT_SCAN_OUTLINE_MAX_GAP,
  showPrintPreview: false,
});

export const getDefaultDrawing2DState = (): Drawing2DState => ({
  drawing2D: null,
  drawing2DPlane: null,
  drawing2DStatus: 'idle',
  drawing2DProgress: 0,
  drawing2DPhase: '',
  drawing2DError: null,
  drawing2DPanelVisible: false,
  drawing2DSvgContent: null,
  drawing2DDisplayOptions: getDefaultDisplayOptions(),
  // Graphic overrides
  graphicOverridePresets: BUILT_IN_PRESETS,
  activePresetId: 'preset-3d-colors', // Default to IFC Materials
  customOverrideRules: [],
  overridesEnabled: true,
  overridesPanelVisible: false,
  // 2D Measure
  measure2DMode: false,
  measure2DStart: null,
  measure2DCurrent: null,
  measure2DShiftLocked: false,
  measure2DLockedAxis: null,
  measure2DResults: [],
  measure2DSnapPoint: null,
  // Annotation tools
  annotation2DActiveTool: 'none',
  annotation2DCursorPos: null,
  polygonArea2DPoints: [],
  polygonArea2DResults: [],
  tagAnnotations2D: [],
  textAnnotations2D: [],
  textAnnotation2DEditing: null,
  cloudAnnotation2DPoints: [],
  cloudAnnotations2D: [],
  ...getDefaultDimension2DState(),
  // Selection
  selectedAnnotation2D: null,
  // DXF underlays
  dxfUnderlays: [],
});

export const createDrawing2DSlice: StateCreator<Drawing2DSlice, [], [], Drawing2DSlice> = (set, get) => ({
  // Initial state
  ...getDefaultDrawing2DState(),

  // Drawing Actions
  setDrawing2D: (drawing, plane) => set({
    drawing2D: drawing,
    drawing2DPlane: drawing ? plane ?? null : null,
    drawing2DStatus: drawing ? 'ready' : 'idle',
    drawing2DError: null,
  }),

  setDrawing2DStatus: (status) => set({ drawing2DStatus: status }),

  setDrawing2DProgress: (progress, phase) => set({
    drawing2DProgress: progress,
    drawing2DPhase: phase,
  }),

  setDrawing2DError: (error) => set({
    drawing2DError: error,
    drawing2DStatus: error ? 'error' : 'idle',
  }),

  setDrawing2DPanelVisible: (visible) => set({ drawing2DPanelVisible: visible }),

  toggleDrawing2DPanel: () => set((state) => ({ drawing2DPanelVisible: !state.drawing2DPanelVisible })),

  setDrawing2DSvgContent: (svg) => set({ drawing2DSvgContent: svg }),

  updateDrawing2DDisplayOptions: (options) => set((state) => ({
    drawing2DDisplayOptions: { ...state.drawing2DDisplayOptions, ...validateDrawingDisplayOptions(options) },
  })),

  // Only the drawing-generation fields, NOT the whole slice: this is called
  // by "View 2D" (SectionPanel.tsx) purely to force regeneration with
  // current settings, so it must leave graphic overrides, DXF underlays,
  // and all annotation/measurement state (which `getDefaultDrawing2DState()`
  // would wipe) untouched.
  clearDrawing2D: () => set({
    drawing2D: null,
    drawing2DPlane: null,
    drawing2DStatus: 'idle',
    drawing2DProgress: 0,
    drawing2DPhase: '',
    drawing2DError: null,
    drawing2DSvgContent: null,
  }),

  // Graphic Override Actions
  setActivePreset: (presetId) => set({ activePresetId: presetId }),

  addCustomRule: (rule) => set((state) => ({
    customOverrideRules: [...state.customOverrideRules, rule],
  })),

  updateCustomRule: (ruleId, updates) => set((state) => ({
    customOverrideRules: state.customOverrideRules.map((rule) =>
      rule.id === ruleId ? { ...rule, ...updates } : rule
    ),
  })),

  removeCustomRule: (ruleId) => set((state) => ({
    customOverrideRules: state.customOverrideRules.filter((rule) => rule.id !== ruleId),
  })),

  clearCustomRules: () => set({ customOverrideRules: [] }),

  setOverridesEnabled: (enabled) => set({ overridesEnabled: enabled }),

  toggleOverridesEnabled: () => set((state) => ({ overridesEnabled: !state.overridesEnabled })),

  setOverridesPanelVisible: (visible) => set({ overridesPanelVisible: visible }),

  toggleOverridesPanel: () => set((state) => ({ overridesPanelVisible: !state.overridesPanelVisible })),

  getActiveOverrideRules: () => {
    const state = get();
    if (!state.overridesEnabled) return [];

    const presetRules: GraphicOverrideRule[] = [];

    // Get rules from active preset
    if (state.activePresetId) {
      const preset = state.graphicOverridePresets.find((p) => p.id === state.activePresetId);
      if (preset) {
        presetRules.push(...preset.rules);
      }
    }

    // Combine with custom rules and sort by priority
    const allRules = [...presetRules, ...state.customOverrideRules];
    return allRules
      .filter((rule) => rule.enabled)
      .sort((a, b) => a.priority - b.priority);
  },

  // 2D Measure Actions
  setMeasure2DMode: (enabled) => set({
    measure2DMode: enabled,
    // Clear measurement state when disabling
    ...(enabled ? {} : {
      measure2DStart: null,
      measure2DCurrent: null,
      measure2DShiftLocked: false,
      measure2DLockedAxis: null,
      measure2DSnapPoint: null,
    }),
  }),

  toggleMeasure2DMode: () => {
    const state = get();
    set({
      measure2DMode: !state.measure2DMode,
      // Clear measurement state when disabling
      ...(!state.measure2DMode ? {} : {
        measure2DStart: null,
        measure2DCurrent: null,
        measure2DShiftLocked: false,
        measure2DLockedAxis: null,
        measure2DSnapPoint: null,
      }),
    });
  },

  setMeasure2DStart: (point) => set({ measure2DStart: point }),

  setMeasure2DCurrent: (point) => set({ measure2DCurrent: point }),

  setMeasure2DShiftLocked: (locked, axis = null) => set({
    measure2DShiftLocked: locked,
    measure2DLockedAxis: locked ? axis : null,
  }),

  addMeasure2DResult: (result) => set((state) => ({
    measure2DResults: [...state.measure2DResults, result],
  })),

  removeMeasure2DResult: (id) => set((state) => ({
    measure2DResults: state.measure2DResults.filter((r) => r.id !== id),
  })),

  clearMeasure2DResults: () => set({ measure2DResults: [] }),

  setMeasure2DSnapPoint: (point) => set({ measure2DSnapPoint: point }),

  completeMeasure2D: () => {
    const state = get();
    if (state.measure2DStart && state.measure2DCurrent) {
      const start = state.measure2DStart;
      const end = state.measure2DCurrent;
      const dx = end.x - start.x;
      const dy = end.y - start.y;
      const distance = Math.sqrt(dx * dx + dy * dy);

      // Ignore zero-length measurements (click without drag)
      if (isDegenerateMeasurement(distance)) {
        // Reset state without saving the measurement
        set({
          measure2DStart: null,
          measure2DCurrent: null,
          measure2DShiftLocked: false,
          measure2DLockedAxis: null,
          measure2DSnapPoint: null,
        });
        return;
      }

      const result: Measure2DResult = {
        id: `measure-${Date.now()}`,
        start,
        end,
        distance,
      };

      set({
        measure2DResults: [...state.measure2DResults, result],
        measure2DStart: null,
        measure2DCurrent: null,
        measure2DShiftLocked: false,
        measure2DLockedAxis: null,
        measure2DSnapPoint: null,
      });
    }
  },

  cancelMeasure2D: () => set({
    measure2DStart: null,
    measure2DCurrent: null,
    measure2DShiftLocked: false,
    measure2DLockedAxis: null,
    measure2DSnapPoint: null,
  }),

  ...createAnnotation2DActions(set, get),
  ...createDxfUnderlayActions(set),
  ...createDimension2DActions(set, get),
});

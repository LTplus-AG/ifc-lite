/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * UI state slice
 */

import type { StateCreator } from 'zustand';
import type { StandaloneArtifactLibraries } from '@/lib/storage/artifact-backup.js';
import { RIBBON_COLLAPSED_STORAGE_KEY, RIBBON_CONTEXTUAL_TABS_STORAGE_KEY, UI_DEFAULTS, type RibbonTabId } from '../constants.js';
import { createGeometryLoadSettings, geometryLoadSettingsInitialState, type GeometryLoadSettingsActions, type GeometryLoadSettingsState } from './geometryLoadSettings.js';
import type { ContactShadingQuality, SeparationLinesQuality } from '@ifc-lite/renderer';
import type { FederatedModel, PointerInput } from '../types.js';
import { hasRetainedShapeOnlyModel } from '../retainedGeometry.js';
import { hasUnboundedStreamingModel } from '../unboundedStreaming.js';
import { isToolAvailable } from '@/lib/features/tools.js';
import type { GeometryResult } from '@ifc-lite/geometry';
import type { CesiumPlacementDraft } from './cesiumSlice.js';
import { applyThemeClasses, hasLoadedModel, initialPointerInput, initialShowPerformanceStats, persistShowPerformanceStats } from './uiSlice.helpers.js';
import type { NavigationPreset } from '@/lib/navigation/presets.js';
import type { WheelZoomSensitivity } from '@/lib/navigation/wheel-input.js';
import { persistThemePreference, resolveTheme, systemPrefersDark, type ResolvedTheme, type ThemePreference } from '@/lib/theme-preference.js';
import { DESKTOP_FORM_FACTOR, type FormFactor } from '@/lib/layout/form-factor.js';
import type { SelectedDirectrixSegment } from '@/lib/analytic/segment-selection.js';
import { getInitialHierarchyMode, getInitialNavigationPreset, getInitialWheelZoomSensitivity, persistHierarchyMode, persistNavigationPreset, persistWheelZoomSensitivity } from './uiPreferences.js';

/** The resolved theme the chrome and the canvas paint in. */
export type ThemeMode = ResolvedTheme;
export type { GeometryReloadReason } from './geometryLoadSettings.js';

export type HierarchyMode = 'spatial' | 'type' | 'ifc-type' | 'material' | 'groups' | 'presentation-layers';

/**
 * One-shot target for "jump to a property and edit it" flows (issue #1107).
 * Armed when a property is added from the bSDD card, consumed by the
 * Properties panel once the user arrives on the Properties tab — it scrolls
 * the row into view, highlights it and enters edit mode, then clears itself.
 * Identified by the same (raw) modelId + expressId the selection carries, so
 * a stale focus left over from a different entity is simply never matched.
 */
export interface PropertyFocusTarget {
  modelId: string;
  entityId: number;
  psetName: string;
  propName: string;
}

/** Transient saved identities, resolved by the native editor at consumption (#7167). */
export type ArtifactEditorTarget =
  | { kind: 'lens'; id: string }
  | { kind: 'chart'; id: string; dashboardId: string };

/**
 * Tools that require edit mode to function. Entering one flips
 * `editEnabled` on; leaving edit mode forces these back to `'select'`.
 * Keep in sync between `setActiveTool` and `setEditEnabled` — duplicating
 * the check is how the two states drift in "enter edit, switch tool, exit".
 */
const AUTHORING_TOOLS: ReadonlySet<string> = new Set([
  'cesium-placement',
  'command',
]);

/** The authoring session and collab gate, reached through the combined `get()`. */
interface WorkspaceCrossSlice {
  canCollabEdit?: () => boolean;
  workspaceMode?: 'view' | 'model';
  enterModelWorkspace?: () => boolean;
  exitModelWorkspace?: () => void;
}

/**
 * Cross-slice surface UISlice reaches into via the combined Zustand
 * `get()` to decide whether toggling a load-time setting needs a
 * reload (only meaningful while a model is in scope).
 */
export interface UICrossSliceState {
  models: Map<string, FederatedModel>;
  geometryResult: GeometryResult | null;
  /**
   * Cesium placement draft state owned by `CesiumSlice`. UISlice
   * reaches in to clear it when global edit mode flips off, so that
   * "exit edit" really exits everything (the placement editor, the
   * draft values, the active tool) in a single atomic update.
   */
  cesiumPlacementEditMode: boolean;
  cesiumPlacementDraftModelId: string | null;
  cesiumPlacementDraft: CesiumPlacementDraft | null;
}

export interface UISlice extends GeometryLoadSettingsState, GeometryLoadSettingsActions {
  // State
  leftPanelCollapsed: boolean;
  rightPanelCollapsed: boolean;
  /** Runtime only: an explicit panel action lifted that side's empty-start-screen
   *  fold (`useEmptyStartFold.ts`) instead of writing the stored layout. */
  startFoldLifted: { left: boolean; right: boolean };
  activeTool: string;
  /** The input the viewport saw last, which words the Measure hint (#8879). */
  pointerInput: PointerInput;
  /** Note the input the viewport saw; a no-op when it is unchanged. */
  setPointerInput: (input: PointerInput) => void;
  /**
   * Global edit mode. When `true`, all in-place editing affordances (inline
   * property/attribute editors, future geometry manipulators, georeference
   * placement, the Model workspace's draw tools) are unlocked; `false` (default) is
   * strictly read-only. One pill in the main toolbar, not per-panel toggles.
   */
  editEnabled: boolean;
  /** Active tab in the Properties panel. Controlled so in-app flows (e.g.
   *  adding a bSDD property) can jump back to "properties" — issue #1107. */
  propertiesActiveTab: 'properties' | 'quantities' | 'bsdd' | 'raw-step';
  /** Active grouping tab shared by the Hierarchy panel and Ribbon. */
  hierarchyMode: HierarchyMode;
  /** One-shot reveal of a presentation-layer header from the inspector (#9273). */
  pendingPresentationLayerReveal: { nodeId: string; modelId: string; selectionRevision: number } | null;
  /** One-shot "scroll to + highlight + edit this property" request, armed by
   *  the bSDD add flow and consumed by the Properties panel. Null when idle. */
  pendingPropertyFocus: PropertyFocusTarget | null;
  pendingArtifactEditor: ArtifactEditorTarget | null;
  /** Unfinished native backup imports belong to the tab, across panel remounts. */
  pendingStandaloneArtifactImport: StandaloneArtifactLibraries | null;
  contentStorageActionBusy: boolean;
  /** The stored setting: `system` follows the operating system. */
  themePreference: ThemePreference;
  /** Derived from `themePreference` (and the system theme for `system`). */
  theme: ThemeMode;
  /** Derived: `formFactor.mode !== 'desktop'`, written only by `setFormFactor`. */
  isMobile: boolean;
  /** The classified window (#9718), from `useMobileLayoutMode`. */
  formFactor: FormFactor;
  hoverTooltipsEnabled: boolean;
  showPerformanceStats: boolean;
  navigationPreset: NavigationPreset;
  wheelZoomSensitivity: WheelZoomSensitivity; // every view's wheel zoom, saved per browser (#9507)
  visualEnhancementsEnabled: boolean;
  /** Show exact authored swept-disk directrices for selected IFC products. */
  centrelineOverlayEnabled: boolean;
  selectedDirectrixSegment: SelectedDirectrixSegment | null;
  contactShadingQuality: ContactShadingQuality;
  contactShadingIntensity: number;
  contactShadingRadius: number;
  separationLinesEnabled: boolean;
  separationLinesQuality: SeparationLinesQuality;
  separationLinesIntensity: number;
  separationLinesRadius: number;
  /** Ribbon collapsed to its tab strip (Office-style double-click). */
  ribbonCollapsed: boolean;
  /**
   * Ribbon tab showing in the band. Lives in the store, not the component,
   * so non-React drivers (walkthrough, command palette) can open a tab;
   * deliberately NOT persisted, so every session still starts on Home.
   */
  ribbonTab: RibbonTabId;
  /**
   * Ribbon tabs follow the working context: a selection opens Elements,
   * edit mode opens Author, an empty scene opens File, and dropping the
   * context returns the user to the tab they came from. Persisted opt-out.
   */
  ribbonContextualTabs: boolean;

  // Actions
  setLeftPanelCollapsed: (collapsed: boolean) => void;
  setRightPanelCollapsed: (collapsed: boolean) => void;
  setStartFoldLifted: (lifted: { left: boolean; right: boolean }) => void;
  setActiveTool: (tool: string, via?: import('@/lib/analytics-ui-events').ToolChangeVia) => void; // via: see withToolTelemetry (#5618)
  setEditEnabled: (enabled: boolean) => void;
  toggleEditEnabled: () => void;
  setPropertiesActiveTab: (tab: 'properties' | 'quantities' | 'bsdd' | 'raw-step') => void;
  setHierarchyMode: (mode: HierarchyMode) => void;
  /** Arm (or clear, with null) the one-shot property-focus request. */
  setPendingPropertyFocus: (focus: PropertyFocusTarget | null) => void;
  setPendingArtifactEditor: (target: ArtifactEditorTarget | null) => void;
  setTheme: (preference: ThemePreference) => void;
  toggleTheme: () => void;
  /** The system theme changed; re-resolve when the preference follows it. */
  syncSystemTheme: (prefersDark: boolean) => void;
  setFormFactor: (formFactor: FormFactor) => void;
  toggleHoverTooltips: () => void;
  setShowPerformanceStats: (enabled: boolean) => void;
  setNavigationPreset: (preset: NavigationPreset) => void;
  setWheelZoomSensitivity: (sensitivity: WheelZoomSensitivity) => void;
  setVisualEnhancementsEnabled: (enabled: boolean) => void;
  setCentrelineOverlayEnabled: (enabled: boolean) => void;
  setSelectedDirectrixSegment: (segment: SelectedDirectrixSegment | null) => void;
  setContactShadingQuality: (quality: ContactShadingQuality) => void;
  setContactShadingIntensity: (intensity: number) => void;
  setContactShadingRadius: (radius: number) => void;
  setSeparationLinesEnabled: (enabled: boolean) => void;
  setSeparationLinesQuality: (quality: SeparationLinesQuality) => void;
  setSeparationLinesIntensity: (intensity: number) => void;
  setSeparationLinesRadius: (radius: number) => void;
  /** Collapse/expand the ribbon band and persist the choice. */
  setRibbonCollapsed: (collapsed: boolean) => void;
  /** Open a ribbon tab (session-local). */
  setRibbonTab: (tab: RibbonTabId) => void;
  /** Turn contextual tab following on/off and persist the choice. */
  setRibbonContextualTabs: (enabled: boolean) => void;

  /**
   * When true, `AnonymizedExportDialog` should auto-open. Set by the entity
   * context menu ("Export anonymized…") and the Command Palette
   * (`export:anonymized`) — the two entry points that are not the export
   * toolbar dropdown itself. Consumed once then cleared by the dialog
   * (mirrors `flavorDialogRequested`, `extensionsSlice.ts`).
   */
  anonymizedExportRequested: boolean;
  setAnonymizedExportRequested: (requested: boolean) => void;
}

export const createUISlice: StateCreator<UISlice & UICrossSliceState, [], [], UISlice> = (set, get) => ({
  ...geometryLoadSettingsInitialState,
  ...createGeometryLoadSettings(set, get, () => hasLoadedModel(get())),
  // Initial state
  leftPanelCollapsed: false,
  rightPanelCollapsed: false,
  startFoldLifted: { left: false, right: false },
  activeTool: UI_DEFAULTS.ACTIVE_TOOL,
  pointerInput: initialPointerInput(),
  setPointerInput: (input) => { if (get().pointerInput !== input) set({ pointerInput: input }); },
  editEnabled: false,
  propertiesActiveTab: 'properties',
  hierarchyMode: getInitialHierarchyMode(),
  pendingPresentationLayerReveal: null,
  pendingPropertyFocus: null,
  pendingArtifactEditor: null,
  pendingStandaloneArtifactImport: null,
  contentStorageActionBusy: false,
  themePreference: UI_DEFAULTS.THEME_PREFERENCE,
  theme: resolveTheme(UI_DEFAULTS.THEME_PREFERENCE, systemPrefersDark()),
  isMobile: false,
  formFactor: DESKTOP_FORM_FACTOR,
  hoverTooltipsEnabled: UI_DEFAULTS.HOVER_TOOLTIPS_ENABLED,
  showPerformanceStats: initialShowPerformanceStats(),
  navigationPreset: getInitialNavigationPreset(),
  wheelZoomSensitivity: getInitialWheelZoomSensitivity(),
  visualEnhancementsEnabled: UI_DEFAULTS.VISUAL_ENHANCEMENTS_ENABLED,
  centrelineOverlayEnabled: false,
  selectedDirectrixSegment: null,
  contactShadingQuality: UI_DEFAULTS.CONTACT_SHADING_QUALITY,
  contactShadingIntensity: UI_DEFAULTS.CONTACT_SHADING_INTENSITY,
  contactShadingRadius: UI_DEFAULTS.CONTACT_SHADING_RADIUS,
  separationLinesEnabled: UI_DEFAULTS.SEPARATION_LINES_ENABLED,
  separationLinesQuality: UI_DEFAULTS.SEPARATION_LINES_QUALITY,
  separationLinesIntensity: UI_DEFAULTS.SEPARATION_LINES_INTENSITY,
  separationLinesRadius: UI_DEFAULTS.SEPARATION_LINES_RADIUS,
  ribbonCollapsed: UI_DEFAULTS.RIBBON_COLLAPSED,
  ribbonTab: UI_DEFAULTS.RIBBON_TAB,
  ribbonContextualTabs: UI_DEFAULTS.RIBBON_CONTEXTUAL_TABS,
  anonymizedExportRequested: false,

  // Actions
  setLeftPanelCollapsed: (leftPanelCollapsed) => set({ leftPanelCollapsed }),
  setRightPanelCollapsed: (rightPanelCollapsed) => set({ rightPanelCollapsed }),
  setStartFoldLifted: (startFoldLifted) => set({ startFoldLifted }),
  setActiveTool: (activeTool) => {
    // Authoring tools require edit mode; entering one flips the global
    // toggle on so the rest of the UI (Properties panel, future
    // manipulators) stays in sync — read-only tools leave it alone.
    //
    // Leaving 'measure' must discard any in-progress gesture — MeasureOverlay
    // only mounts while activeTool === 'measure' (ToolOverlays.tsx), so this
    // is the one place a stray drag/polyline sequence could be left stranded.
    // Entering it resets too, so a press begun in another tool places no
    // Measure point on release (#8786).
    // Routed through measurementSlice's resetMeasureGesture, the one place that knows
    // what "in-progress gesture" means (see measurementSlice.ts's measureMode doc).
    const crossingMeasure = (get().activeTool === 'measure') !== (activeTool === 'measure');
    // A host may switch a tool off (lib/features). Measuring snaps to meshes; a retained model's are shape-only (#7955 M2).
    const { models } = get();
    const unboundedReadOnly = Boolean(models && hasUnboundedStreamingModel(models));
    if (!isToolAvailable(activeTool) || (activeTool === 'measure' && (unboundedReadOnly || Boolean(models && hasRetainedShapeOnlyModel(models))))) return;
    if (AUTHORING_TOOLS.has(activeTool)) {
      if (unboundedReadOnly) return;
      // Collab role gate: in a shared session only editor/admin may
      // unlock authoring. Viewers/commenters can still pick read-only
      // tools, so we only block the authoring branch.
      const cross = get() as unknown as WorkspaceCrossSlice;
      if (cross.canCollabEdit && !cross.canCollabEdit()) return;
      if (crossingMeasure) (get() as unknown as { resetMeasureGesture?: () => void }).resetMeasureGesture?.();
      // Authoring happens in the Model workspace; no editable model, no tool.
      if (cross.workspaceMode !== 'model' && cross.enterModelWorkspace && !cross.enterModelWorkspace()) return;
      set({ activeTool, editEnabled: true });
      return;
    }
    if (crossingMeasure) (get() as unknown as { resetMeasureGesture?: () => void }).resetMeasureGesture?.();
    set({ activeTool });
  },
  setEditEnabled: (editEnabled) => {
    // Data edits no longer need this flag (#9296). Turning edit mode on is
    // for geometry and authoring, so it enters Model, which keeps the flag in
    // step; the bare flag is for a UISlice composed without the session slice.
    const cross = get() as unknown as WorkspaceCrossSlice;
    if (editEnabled) {
      const { models } = get();
      if ((models && hasUnboundedStreamingModel(models)) || (cross.canCollabEdit && !cross.canCollabEdit())) return;
      if (cross.enterModelWorkspace) cross.enterModelWorkspace();
      else set({ editEnabled: true });
      return;
    }
    if (cross.workspaceMode === 'model' && cross.exitModelWorkspace) {
      cross.exitModelWorkspace();
      return;
    }
    // Flipping edit mode off must clear every authoring sub-state that
    // depends on it — otherwise the viewer ends up "not in edit mode" but
    // still carrying a georef draft or a half-drawn slab polygon.
    set((s) => ({
      editEnabled: false,
      activeTool: AUTHORING_TOOLS.has(s.activeTool) ? 'select' : s.activeTool,
      cesiumPlacementEditMode: false,
      cesiumPlacementDraftModelId: null,
      cesiumPlacementDraft: null,
    }));
  },
  toggleEditEnabled: () => {
    const cross = get() as unknown as WorkspaceCrossSlice;
    if (cross.workspaceMode === 'model') cross.exitModelWorkspace?.();
    else if (cross.enterModelWorkspace) cross.enterModelWorkspace();
    else get().setEditEnabled(!get().editEnabled);
  },

  setPropertiesActiveTab: (propertiesActiveTab) => set({ propertiesActiveTab }),

  setHierarchyMode: (mode) => {
    set({ hierarchyMode: mode, ...(mode !== 'presentation-layers' ? { pendingPresentationLayerReveal: null } : {}) });
    persistHierarchyMode(mode);
  },

  setPendingPropertyFocus: (pendingPropertyFocus) => set({ pendingPropertyFocus }),
  setPendingArtifactEditor: (pendingArtifactEditor) => set({ pendingArtifactEditor }),

  setTheme: (themePreference) => {
    const theme = resolveTheme(themePreference);
    applyThemeClasses(theme);
    persistThemePreference(themePreference);
    set({ themePreference, theme });
  },

  toggleTheme: () => {
    get().setTheme(get().theme === 'dark' ? 'light' : 'dark');
  },

  syncSystemTheme: (prefersDark) => {
    if (get().themePreference !== 'system') return;
    const theme = resolveTheme('system', prefersDark);
    if (theme === get().theme) return;
    applyThemeClasses(theme);
    set({ theme });
  },

  setFormFactor: (formFactor) => set({ formFactor, isMobile: formFactor.mode !== 'desktop' }),
  toggleHoverTooltips: () => set((state) => ({ hoverTooltipsEnabled: !state.hoverTooltipsEnabled })),
  setShowPerformanceStats: (showPerformanceStats) => {
    persistShowPerformanceStats(showPerformanceStats);
    set({ showPerformanceStats });
  },
  setNavigationPreset: (navigationPreset) => {
    persistNavigationPreset(navigationPreset);
    set({ navigationPreset });
  },
  setWheelZoomSensitivity: (wheelZoomSensitivity) => {
    persistWheelZoomSensitivity(wheelZoomSensitivity);
    set({ wheelZoomSensitivity });
  },
  setVisualEnhancementsEnabled: (visualEnhancementsEnabled) => set({ visualEnhancementsEnabled }),
  setCentrelineOverlayEnabled: (centrelineOverlayEnabled) => set({ centrelineOverlayEnabled }),
  setSelectedDirectrixSegment: (selectedDirectrixSegment) => set({ selectedDirectrixSegment }),
  setContactShadingQuality: (contactShadingQuality) => set({ contactShadingQuality }),
  setContactShadingIntensity: (contactShadingIntensity) => set({ contactShadingIntensity }),
  setContactShadingRadius: (contactShadingRadius) => set({ contactShadingRadius }),
  setSeparationLinesEnabled: (separationLinesEnabled) => set({ separationLinesEnabled }),
  setSeparationLinesQuality: (separationLinesQuality) => set({ separationLinesQuality }),
  setSeparationLinesIntensity: (separationLinesIntensity) => set({ separationLinesIntensity }),
  setSeparationLinesRadius: (separationLinesRadius) => set({ separationLinesRadius }),

  setRibbonCollapsed: (ribbonCollapsed) => {
    try {
      localStorage.setItem(RIBBON_COLLAPSED_STORAGE_KEY, String(ribbonCollapsed));
    } catch (err) {
      console.warn('[ribbon-collapsed] persist failed; in-memory only', err);
    }
    set({ ribbonCollapsed });
  },

  setRibbonTab: (ribbonTab) => set({ ribbonTab }),

  setRibbonContextualTabs: (ribbonContextualTabs) => {
    try {
      localStorage.setItem(RIBBON_CONTEXTUAL_TABS_STORAGE_KEY, String(ribbonContextualTabs));
    } catch (err) {
      console.warn('[ribbon-contextual-tabs] persist failed; in-memory only', err);
    }
    set({ ribbonContextualTabs });
  },

  setAnonymizedExportRequested: (anonymizedExportRequested) => set({ anonymizedExportRequested: anonymizedExportRequested && !hasUnboundedStreamingModel(get().models) }),
});

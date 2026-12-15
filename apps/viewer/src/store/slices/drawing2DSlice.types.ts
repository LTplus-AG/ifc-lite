/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * State and action types for the 2D drawing slice (`drawing2DSlice.ts`):
 * annotation records, DXF underlay state, `Drawing2DState` and the full
 * `Drawing2DSlice` contract. Re-exported from `drawing2DSlice.ts`, which
 * stays the import path for consumers.
 */

import type { Drawing2D, DxfPlacement, DxfUnderlay, GraphicOverrideRule, GraphicOverridePreset } from '@ifc-lite/drawing-2d';
import type { DxfReferenceFrame } from '@/hooks/dxfReferencePlane';
import type { SectionPlane } from '../section-types';
import type { Dimension2DActions, Dimension2DState } from './drawing2DDimensions';

export type Drawing2DStatus = 'idle' | 'generating' | 'ready' | 'error';

/** The semantic cut a drawing was generated at (see `drawnSectionPlane`). */
export type DrawnSectionPlane = Pick<SectionPlane, 'axis' | 'position' | 'flipped' | 'custom'>;

/** Active 2D annotation tool */
export type Annotation2DTool = 'none' | 'measure' | 'polygon-area' | 'text' | 'cloud' | 'tag' | 'dimension';

/** Point in 2D drawing coordinates */
export interface Point2D {
  x: number;
  y: number;
}

/** Measurement result */
export interface Measure2DResult {
  id: string;
  start: Point2D;
  end: Point2D;
  distance: number; // in drawing units (typically meters)
}

/** Polygon area measurement result */
export interface PolygonArea2DResult {
  id: string;
  points: Point2D[];  // Closed polygon vertices (drawing coords)
  area: number;       // Computed area in m²
  perimeter: number;  // Computed perimeter in m
}

/** Text box annotation */
export interface TextAnnotation2D {
  id: string;
  position: Point2D;       // Top-left corner (drawing coords)
  text: string;
  fontSize: number;        // Font size in screen px (default 14)
  color: string;           // Text color (default '#000000')
  backgroundColor: string; // Background fill
  borderColor: string;     // Border color
}

/** Cloud (revision cloud) annotation */
export interface CloudAnnotation2D {
  id: string;
  points: Point2D[];  // Rectangle corners (drawing coords, 2 points: topLeft, bottomRight)
  color: string;      // Cloud stroke color (default '#E53935')
  label: string;      // Optional label text inside cloud
}

/** Entity-bound markup; labels are always resolved from current IFC data. */
export interface TagAnnotation2D {
  id: string;
  modelId: string;
  entityId: number;
  anchor: Point2D;
  offset: Point2D;
  template: 'auto';
}

/** Reference to a selected annotation */
export interface SelectedAnnotation2D {
  type: 'measure' | 'polygon' | 'text' | 'cloud' | 'tag' | 'dimension';
  id: string;
}

/** An imported DXF reference underlay with its viewer state (issue #1782) */
export interface DxfUnderlayState {
  id: string;
  /** Display name (file name) */
  name: string;
  /** Parsed + converted geometry in drawing space */
  underlay: DxfUnderlay;
  /** Master visibility toggle for the 2D drawing panel underlay */
  visible: boolean;
  /**
   * Visibility toggle for the 3D viewport overlay (issue #2043, follow-up
   * to #1782/#1929's 2D-only underlay). Independent of `visible` — the
   * user loads a DXF once and then chooses where it shows, per the issue's
   * explicit rejection of a load-time 2D-vs-3D choice. Defaults to `true`
   * in both contexts (`addDxfUnderlay` below), matching `visible`.
   */
  visible3D: boolean;
  /** Render opacity (0-1), shared by the 2D and 3D renderers */
  opacity: number;
  /** Per-DXF-layer visibility, seeded from the DXF layer table */
  layerVisibility: Record<string, boolean>;
  /** User placement (offset/rotation/scale) in drawing space */
  placement: DxfPlacement;
  /**
   * Whether this underlay's raw coordinates are map/CRS (eastings,
   * northings) rather than IFC world coordinates — issue #1929, made
   * TRI-STATE by the PR #1965 review round:
   *
   *   - `true` / `false`: explicit — written ONLY by the user flipping the
   *     "Align to model georeference" checkbox (`setDxfUnderlayGeoreferenced`).
   *     Always wins, regardless of whether an anchor georeference is
   *     currently available.
   *   - `undefined` ("auto"): follow anchor georeference availability,
   *     resolved LAZILY at render time (`resolveEffectiveGeoreferenced` in
   *     `dxfUnderlayMath.ts`, fed by `useDxfMapToWorldTransform`'s
   *     `available` flag) instead of once at import time. This closes the
   *     race where a combined model+DXF drop ingests the DXF before the
   *     model has finished loading (`ViewportContainer.handleDrop` fires
   *     `ingestDxfFiles` concurrently with model loading — see
   *     `dxfIngest.ts`'s module doc) and also covers the anchor being
   *     removed/re-added later in the session.
   *
   * `addDxfUnderlay` defaults a caller that doesn't explicitly request
   * `'auto'` to `false`, NEVER to `undefined` — see its doc below. Only
   * `ingestDxfFile` (the DXF-import feature itself) opts a freshly-created
   * entry into `'auto'`; every other construction path, including a
   * hypothetical future load/migration path for entries that predate this
   * field, is conservative by construction and never starts following the
   * anchor on its own. `dxfUnderlayToDrawing`/`dxfUnderlayDrawingBounds`
   * apply the inverse IfcMapConversion (the federation anchor's, via
   * `resolveDxfExportGeoreference`) before the existing world→drawing
   * mapping and per-underlay placement, gated on the EFFECTIVE (tri-state
   * resolved) value, not the raw field.
   */
  georeferenced?: boolean;
  referenceFrame?: DxfReferenceFrame;
}

export interface Drawing2DState extends Dimension2DState {
  /** Current drawing data (null when not generated) */
  drawing2D: Drawing2D | null;
  /**
   * The cut `drawing2D` was generated at, published with it by `setDrawing2D`
   * and cleared with it. The live `sectionPlane` moves first; until the next
   * drawing lands, export and the canvas describe this one (`drawnSectionPlane`).
   */
  drawing2DPlane: DrawnSectionPlane | null;
  /** Generation status */
  drawing2DStatus: Drawing2DStatus;
  /** Generation progress (0-100) */
  drawing2DProgress: number;
  /** Progress phase description */
  drawing2DPhase: string;
  /** Error message if generation failed */
  drawing2DError: string | null;
  /** Whether the 2D panel is visible */
  drawing2DPanelVisible: boolean;
  /** SVG content for export (cached) */
  drawing2DSvgContent: string | null;
  /** Display options */
  drawing2DDisplayOptions: {
    showHiddenLines: boolean;
    showHatching: boolean;
    showAnnotations: boolean;
    show3DOverlay: boolean;
    scale: number;
    /** Use authored symbolic representations (Plan/Annotation) when available instead of section cut */
    useSymbolicRepresentations: boolean;
    /**
     * Whether to overlay IfcAnnotation curves, text, and fills on the 2D
     * section view. Filtered to annotations whose world position falls
     * inside the section's view-range on the cut axis (issue #812 follow-up
     * to the IfcAnnotation text feature).
     */
    showIfcAnnotations: boolean;
    /**
     * Construction projection (issue #979): project geometry beyond the cut
     * as reference lines — thin solid for the visible floor side, dashed for
     * overhead elements (beams, roofs, eaves). Cardinal Down, Front and Side sections.
     * `null` until the user chooses: then it follows the cut, on for a plan and
     * off for a section (#8802). `true`/`false` is an explicit choice that holds
     * on every cut. Resolve it with `constructionProjectionEnabled`.
     */
    showConstructionProjection: boolean | null;
    /** Manual background depth in metres; null selects automatic bands (#6615). */
    constructionProjectionDepth: number | null;
    /**
     * Point-cloud "scan" overlay on the 2D section view (issue #1805): a
     * thin band of loaded scan points around the cut plane, projected into
     * drawing space and drawn as dots. Default on — with no point cloud
     * loaded the layer contributes nothing, so the toggle only matters
     * once a scan is present.
     */
    showScanSection: boolean;
    /** Full slab thickness (metres) around the section plane. */
    scanSectionThickness: number;
    /** Dot opacity, 0..1. */
    scanSectionOpacity: number;
    /** Include the scan layer's dots in SVG export/print. */
    scanSectionIncludeInExport: boolean;
    /**
     * Vector outline (#6871): trace closed rings from the slab points and
     * draw them as lines; the DXF export writes them on their own layer.
     */
    scanSectionOutline: boolean;
    /** Widest gap (metres) the outline bridges, about a wall thickness. */
    scanSectionOutlineMaxGap: number;
    /**
     * Print preview (#5496): forces the direct-mode canvas to white paper
     * with black ink regardless of the active app theme, previewing what
     * exports already produce. Off by default — the canvas otherwise
     * follows the theme (dark paper in dark theme).
     */
    showPrintPreview: boolean;
  };
  /** Available graphic override presets */
  graphicOverridePresets: GraphicOverridePreset[];
  /** Currently active preset ID (null = no preset) */
  activePresetId: string | null;
  /** Custom user-defined override rules */
  customOverrideRules: GraphicOverrideRule[];
  /** Whether to apply graphic overrides */
  overridesEnabled: boolean;
  /** Panel visibility for override editor */
  overridesPanelVisible: boolean;

  // 2D Measure Tool
  /** Whether measure mode is active */
  measure2DMode: boolean;
  /** Start point of current measurement (drawing coords) */
  measure2DStart: Point2D | null;
  /** Current/end point of measurement (drawing coords) */
  measure2DCurrent: Point2D | null;
  /** Whether shift is held for orthogonal constraint */
  measure2DShiftLocked: boolean;
  /** Axis locked to when shift is held ('x' | 'y' | null) */
  measure2DLockedAxis: 'x' | 'y' | null;
  /** Completed measurements */
  measure2DResults: Measure2DResult[];
  /** Current snap point (if snapping to geometry) */
  measure2DSnapPoint: Point2D | null;

  // Annotation Tool System
  /** Active annotation tool (none = pan mode) */
  annotation2DActiveTool: Annotation2DTool;
  /** Current cursor position in drawing coords for preview rendering */
  annotation2DCursorPos: Point2D | null;

  // Polygon Area Measurement
  /** Points being placed for in-progress polygon */
  polygonArea2DPoints: Point2D[];
  /** Completed polygon area measurements */
  polygonArea2DResults: PolygonArea2DResult[];

  // Text Annotations
  /** Placed text annotations */
  tagAnnotations2D: TagAnnotation2D[];
  textAnnotations2D: TextAnnotation2D[];
  /** ID of text annotation currently being edited (null = none) */
  textAnnotation2DEditing: string | null;

  // Cloud Annotations
  /** Rectangle corners being placed for in-progress cloud (0-2 points) */
  cloudAnnotation2DPoints: Point2D[];
  /** Completed cloud annotations */
  cloudAnnotations2D: CloudAnnotation2D[];

  // Selection
  /** Currently selected annotation (null = none) */
  selectedAnnotation2D: SelectedAnnotation2D | null;

  // DXF Reference Underlays (issue #1782)
  /** Imported DXF underlays rendered beneath the generated drawing */
  dxfUnderlays: DxfUnderlayState[];
}

export interface Drawing2DSlice extends Drawing2DState, Dimension2DActions {
  // Drawing Actions
  setDrawing2D: (drawing: Drawing2D | null, plane?: DrawnSectionPlane) => void;
  setDrawing2DStatus: (status: Drawing2DStatus) => void;
  setDrawing2DProgress: (progress: number, phase: string) => void;
  setDrawing2DError: (error: string | null) => void;
  setDrawing2DPanelVisible: (visible: boolean) => void;
  toggleDrawing2DPanel: () => void;
  setDrawing2DSvgContent: (svg: string | null) => void;
  updateDrawing2DDisplayOptions: (options: Partial<Drawing2DState['drawing2DDisplayOptions']>) => void;
  clearDrawing2D: () => void;

  // Graphic Override Actions
  setActivePreset: (presetId: string | null) => void;
  addCustomRule: (rule: GraphicOverrideRule) => void;
  updateCustomRule: (ruleId: string, updates: Partial<GraphicOverrideRule>) => void;
  removeCustomRule: (ruleId: string) => void;
  clearCustomRules: () => void;
  setOverridesEnabled: (enabled: boolean) => void;
  toggleOverridesEnabled: () => void;
  setOverridesPanelVisible: (visible: boolean) => void;
  toggleOverridesPanel: () => void;
  /** Get all active rules (preset + custom) sorted by priority */
  getActiveOverrideRules: () => GraphicOverrideRule[];

  // 2D Measure Actions
  setMeasure2DMode: (enabled: boolean) => void;
  toggleMeasure2DMode: () => void;
  setMeasure2DStart: (point: Point2D | null) => void;
  setMeasure2DCurrent: (point: Point2D | null) => void;
  setMeasure2DShiftLocked: (locked: boolean, axis?: 'x' | 'y' | null) => void;
  addMeasure2DResult: (result: Measure2DResult) => void;
  removeMeasure2DResult: (id: string) => void;
  clearMeasure2DResults: () => void;
  setMeasure2DSnapPoint: (point: Point2D | null) => void;
  /** Complete current measurement and add to results */
  completeMeasure2D: () => void;
  /** Cancel current measurement */
  cancelMeasure2D: () => void;

  // Annotation Tool Actions
  /** Set active annotation tool (also manages measure2DMode for backward compat) */
  setAnnotation2DActiveTool: (tool: Annotation2DTool) => void;
  /** Update cursor position for annotation previews */
  setAnnotation2DCursorPos: (pos: Point2D | null) => void;

  // Polygon Area Actions
  addPolygonArea2DPoint: (point: Point2D) => void;
  completePolygonArea2D: (area: number, perimeter: number) => void;
  cancelPolygonArea2D: () => void;
  removePolygonArea2DResult: (id: string) => void;
  clearPolygonArea2DResults: () => void;

  // Text Annotation Actions
  addTagAnnotation2D: (tag: TagAnnotation2D) => void;
  updateTagAnnotation2D: (id: string, offset: Point2D) => void;
  addTextAnnotation2D: (annotation: TextAnnotation2D) => void;
  updateTextAnnotation2D: (id: string, updates: Partial<TextAnnotation2D>) => void;
  removeTextAnnotation2D: (id: string) => void;
  setTextAnnotation2DEditing: (id: string | null) => void;
  clearTextAnnotations2D: () => void;

  // Cloud Annotation Actions
  addCloudAnnotation2DPoint: (point: Point2D) => void;
  completeCloudAnnotation2D: (label?: string) => void;
  cancelCloudAnnotation2D: () => void;
  removeCloudAnnotation2D: (id: string) => void;
  clearCloudAnnotations2D: () => void;

  // Selection Actions
  /** Set the selected annotation (null to deselect) */
  setSelectedAnnotation2D: (sel: SelectedAnnotation2D | null) => void;
  /** Delete the currently selected annotation */
  deleteSelectedAnnotation2D: () => void;
  /** Move an annotation to a new origin position (used during drag) */
  moveAnnotation2D: (sel: SelectedAnnotation2D, newOrigin: Point2D) => void;

  // Bulk Actions
  /** Clear all annotations (measurements, polygons, text, clouds, dimensions) */
  clearAllAnnotations2D: () => void;

  // DXF Underlay Actions (issue #1782)
  /**
   * Register an imported DXF underlay; returns its id. `options.georeferenced`
   * (issue #1929, made tri-state by the PR #1965 review) seeds the
   * per-underlay "DXF is in map/CRS coordinates" toggle:
   *   - omitted, or `true`/`false`: written verbatim (default `false` when
   *     omitted — the pre-#1929, always-safe behaviour for any call site
   *     that isn't the DXF-ingest feature itself).
   *   - `'auto'`: stored as `undefined`, meaning "follow anchor
   *     georeference availability, resolved at render time" — only
   *     `ingestDxfFile` passes this, so an entry only ever starts in auto
   *     mode when it was created by THIS feature's own import path.
   */
  addDxfUnderlay: (underlay: DxfUnderlay, options?: { georeferenced?: boolean | 'auto'; referenceFrame?: DxfReferenceFrame }) => string;
  removeDxfUnderlay: (id: string) => void;
  setDxfUnderlayVisible: (id: string, visible: boolean) => void;
  /** Toggle the 3D viewport overlay independently of the 2D underlay (issue #2043) */
  setDxfUnderlayVisible3D: (id: string, visible3D: boolean) => void;
  setDxfUnderlayOpacity: (id: string, opacity: number) => void;
  /** Toggle one DXF layer within an underlay */
  toggleDxfUnderlayLayer: (id: string, layerName: string) => void;
  updateDxfUnderlayPlacement: (id: string, placement: Partial<DxfPlacement>) => void;
  /** Flip whether an underlay's coordinates are map/CRS vs. IFC world (issue #1929) */
  setDxfUnderlayGeoreferenced: (id: string, georeferenced: boolean) => void;
  clearDxfUnderlays: () => void;
}

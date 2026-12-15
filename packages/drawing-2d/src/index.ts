/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * @ifc-lite/drawing-2d
 *
 * 2D architectural drawing generation from IFC models.
 * Generates section cuts, floor plans, and elevations with:
 * - Cut lines (geometry intersected by section plane)
 * - Projection lines (visible geometry beyond cut)
 * - Hidden lines (occluded geometry, dashed)
 * - Silhouettes and feature edges
 * - Hatching (material-based fill patterns by IFC type)
 * - Vector output (SVG)
 */

// ═══════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════

export type {
  // Vector types
  Vec2,
  Vec3,
  Point2D,
  Line2D,
  Polyline2D,
  Polygon2D,
  Bounds2D,

  // Configuration
  SectionAxis,
  SectionPlaneConfig,
  SectionConfig,

  // Line classification
  LineCategory,
  VisibilityState,

  // Drawing elements
  DrawingLine,
  DrawingPolygon,

  // Intermediate results
  CutSegment,
  MeshCutResult,
  SectionCutResult,

  // Complete output
  Drawing2D, AnnotationText, LevelMarker,

  // Edge data
  EdgeData,

  // Profile extraction
  ProfileEntry,

  // Mesh outline (winding-robust footprint, issue #979)
  MeshOutline2D,

  // Utility types
  EntityKey,
} from './types.js';

export { DEFAULT_SECTION_CONFIG, isPolygonCutLine, makeEntityKey, parseEntityKey, type AnnotationFill, type AnnotationFillStyle } from './types.js';

// ═══════════════════════════════════════════════════════════════════════════
// SECTION CUTTING
// ═══════════════════════════════════════════════════════════════════════════

export { SectionCutter, cutMeshesStreaming, type StreamingSectionCutterOptions } from './section-cutter.js';

// ═══════════════════════════════════════════════════════════════════════════
// POLYGON BUILDING
// ═══════════════════════════════════════════════════════════════════════════

export { PolygonBuilder, simplifyPolygon, polygonBounds } from './polygon-builder.js';
export { joinLikeCuts, type LikeCutKey, type OutlineRun } from './cut-join.js';
export { sameMaterialCutKey, cutOutlineRuns } from './cut-join-style.js';

// ═══════════════════════════════════════════════════════════════════════════
// LINE MERGING
// ═══════════════════════════════════════════════════════════════════════════

export { mergeDrawingLines, mergeCollinearLines, deduplicateLines, splitLineAtParams } from './line-merger.js';
export type { LineMergerOptions } from './line-merger.js';

// ═══════════════════════════════════════════════════════════════════════════
// EDGE EXTRACTION
// ═══════════════════════════════════════════════════════════════════════════

export { EdgeExtractor } from './edge-extractor.js';

// ═══════════════════════════════════════════════════════════════════════════
// PROFILE PROJECTION (clean silhouettes from WASM profiles)
// ═══════════════════════════════════════════════════════════════════════════

export { projectProfiles } from './profile-projector.js';

// ═══════════════════════════════════════════════════════════════════════════
// CONSTRUCTION PROJECTION BANDS (issue #979)
// ═══════════════════════════════════════════════════════════════════════════

export {
  classifyDepthRange,
  classifySegmentBand,
  bandVisibility,
  outlineToProjectionLines,
} from './projection-bands.js';
export { signedDepth, signedAxisDepth, projectPointForPlane, getViewDirectionForPlane } from './projection-depth.js';
export type { ProjectionBand, ProjectionBandDepths } from './projection-bands.js';

// Current-floor scoping + feature-element exclusion (issue #979 follow-up)
export { currentFloorBands, storeyFloorsFromMeshes, StoreyFloorLevels } from './storey-bands.js';
export type { StoreyFloorMesh } from './storey-bands.js';
export { storeyCutElevation } from './storey-cut.js';
export type { StoreyCut, StoreyCutFrame } from './storey-cut.js';
export { isFeatureElementType } from './feature-elements.js';

// ═══════════════════════════════════════════════════════════════════════════
// HIDDEN LINE REMOVAL
// ═══════════════════════════════════════════════════════════════════════════

export { HiddenLineClassifier } from './hidden-line.js';
export type { VisibilitySegment, VisibilityResult, HiddenLineOptions } from './hidden-line.js';

// ═══════════════════════════════════════════════════════════════════════════
// STYLES (HATCHING & LINE WEIGHTS)
// ═══════════════════════════════════════════════════════════════════════════

export {
  HATCH_PATTERNS,
  getHatchPattern,
  LINE_STYLES,
  TYPE_LINE_WEIGHTS,
  getLineStyle,
  COMMON_SCALES,
  getRecommendedScale,
  PAPER_SIZES,
} from './styles.js';
export { resolveDrawingPen } from './drawing-pen.js';

export type {
  HatchPatternType,
  HatchPattern,
  LineStyle,
  DrawingScale,
  PaperSize,
} from './styles.js';

// ═══════════════════════════════════════════════════════════════════════════
// HATCH GENERATION
// ═══════════════════════════════════════════════════════════════════════════

export { HatchGenerator } from './hatch-generator.js';
export type { HatchLine, HatchResult, CustomHatchSettings } from './hatch-generator.js';

// ═══════════════════════════════════════════════════════════════════════════
// SVG EXPORT
// ═══════════════════════════════════════════════════════════════════════════

export { escapeXml, entityIdAttr, svgNum } from './xml-escape.js';
export { SVGExporter, exportToSVG, type SVGExportOptions } from './svg-exporter.js';
export { createAnnotationTextLayer } from './svg-annotation-text.js';

// Scaled PDF export (issue #2042): pure scale/extent arithmetic only; the
// viewer assembles the PDF with jsPDF, which is not a dependency of this package.
export {
  computePdfScaleLayout, worldPointToPdfMm, worldLengthToPdfMm, flipBounds2D, formatScaleFactorLabel,
  // The ratio a sheet PRINTS: the same number as the filename, hedged with
  // "about" when 2 decimals had to round it (#2042).
  formatSheetScaleLabel,
} from './pdf-scale.js';
export type { PdfScaleTransform, PdfPage, PdfScaleLayout, AxisFlip } from './pdf-scale.js';

// ═══════════════════════════════════════════════════════════════════════════
// TO-SCALE 3D-VIEW EXPORT (issue #2042)
// ═══════════════════════════════════════════════════════════════════════════

// Synthetic camera section plane (orthonormal basis, placed in front of the
// model) + the world bounds helper that folds `MeshData.origin`.
// `worldBoundsCorners` stays package-private: `buildCameraSectionPlane` does
// the corner work itself and no external consumer exists, so publishing it
// would only be permanent semver liability (PR #1871 review).
export { buildCameraSectionPlane, worldBoundsOfMeshes } from './view-plane.js';
export type { CameraFrame, CameraSectionPlane, WorldBounds3D } from './view-plane.js';

// CPU half-space clip standing in for the GPU section clip.
export { clipMeshToHalfSpace, clipMeshesToHalfSpace } from './half-space-clip.js';
export type {
  HalfSpaceClipResult,
  HalfSpaceClipBatchResult,
  WorldSegment,
} from './half-space-clip.js';

// World segments -> classified drawing lines (feeds `GeneratorOptions.extraLines`).
export { projectWorldLineSeeds } from './world-line-seeds.js';
export type { WorldLineSeed } from './world-line-seeds.js';

// Flat-shaded RGBA underlay for the to-scale PDF: the surfaces the viewport
// shows, placed under the vector line work. `raster-core.ts` (the primitives
// this shares with the hidden-line depth raster) stays package-private.
export {
  buildColorRaster,
  fitRasterPixels,
  DEFAULT_SHADING_DPI,
  MAX_SHADING_PIXELS,
  MAX_SHADING_DIMENSION_PX,
} from './color-raster.js';
export type { ColorRaster, ColorRasterOptions, RasterFit } from './color-raster.js';

// ═══════════════════════════════════════════════════════════════════════════
// DXF EXPORT (issue #1861)
// ═══════════════════════════════════════════════════════════════════════════

// Only the exporter facade is public. The low-level writer internals
// (DxfWriter, sanitizeDxfLayerName, cssToAci, linetype/justification types)
// stay package-private: an unused public export is permanent semver liability.
export { DXFExporter, dxfPaperAxes, exportToDXF, isDxfDimensionExportable } from './dxf-exporter.js';
export type { DXFExportOptions, DXFPolylineLayer, DXFText, DXFTextLayer, DXFUnderlayOptions } from './dxf-exporter.js';
export { encodeDxfCp1252, type Cp1252EncodeResult } from './dxf/encoding.js'; // public: $DWGCODEPAGE ANSI_1252, not UTF-8

// ═══════════════════════════════════════════════════════════════════════════
// GPU ACCELERATION
// ═══════════════════════════════════════════════════════════════════════════

export { GPUSectionCutter, isGPUComputeAvailable } from './gpu-section-cutter.js';

// ═══════════════════════════════════════════════════════════════════════════
// HIGH-LEVEL GENERATOR
// ═══════════════════════════════════════════════════════════════════════════

export { createSectionConfig } from './section-config.js';
export { Drawing2DGenerator, generateFloorPlan, generateSection, type GeneratorOptions, type GeneratorProgress } from './drawing-generator.js';
export type { DrawingMeshSource, DrawingPass } from './drawing-mesh-source.js';
export { DrawingSession } from './drawing-session.js';
export type { DrawingOcclusionNeeds, DrawingSessionOptions } from './drawing-session.js';

// ═══════════════════════════════════════════════════════════════════════════
// MATH UTILITIES
// ═══════════════════════════════════════════════════════════════════════════

export {
  // Constants
  EPSILON,

  // Vec3 operations
  vec3,
  vec3Add,
  vec3Sub,
  vec3Scale,
  vec3Dot,
  vec3Cross,
  vec3Length,
  vec3Normalize,
  vec3Lerp,
  vec3Equals,
  vec3Distance,

  // Point2D operations
  point2D,
  point2DAdd,
  point2DSub,
  point2DScale,
  point2DDot,
  point2DLength,
  point2DDistance,
  point2DLerp,
  point2DEquals,
  point2DNormalize,
  point2DCross,

  // Line operations
  lineLength,
  lineMidpoint,
  lineDirection,
  linesCollinear,
  projectPointOnLine,

  // Bounds operations
  boundsEmpty,
  boundsExtendPoint,
  boundsExtendLine,
  boundsCenter,
  boundsSize,
  boundsValid,

  // Plane operations
  signedDistanceToPlane,
  getAxisNormal,
  getProjectionAxes,
  projectTo2D,
  projectTo2DBasis,

  // Polygon operations
  polygonSignedArea,
  isCounterClockwise,
  reversePolygon,
  ensureCCW,
  ensureCW,
} from './math.js';

// ═══════════════════════════════════════════════════════════════════════════
// OPENING HANDLING
// ═══════════════════════════════════════════════════════════════════════════

export {
  OpeningRelationshipBuilder,
  OpeningFilter,
  buildOpeningRelationships,
  getOpeningsForHost,
  getFillingElement,
  isOpeningElement,
  isDoorOrWindow,
} from './openings/index.js';

export type {
  // Opening types
  OpeningInfo,
  OpeningRelationships,
  VoidRelationship,
  FillRelationship,
  DoorOperationType,
  WindowPartitioningType,
  EntityMetadata,
  DrawingContext,
} from './types.js';

// ═══════════════════════════════════════════════════════════════════════════
// ARCHITECTURAL SYMBOLS
// ═══════════════════════════════════════════════════════════════════════════

export { DoorSymbolGenerator, WindowSymbolGenerator, SymbolRenderer, generateDoorSymbol, generateWindowSymbol, generateStairArrow, withoutSymbolizedBodies } from './symbols/index.js';
export { buildElevationOpeningLines, frameOf as openingFrameOf, type Frame as OpeningFrame } from './symbols/elevation-opening-lines.js';
export { buildOpeningSymbols, type PlanSymbol, type PlanOpeningInfo, type PlanSymbolOptions } from './symbols/opening-symbols.js';
export { createAnnotationFillLayer } from './svg-annotation-fill.js';
export { planGridSymbols, sectionGridSymbols, withGridSymbols, gridSymbolLayerSvg, GRID_DASH_PATTERN, GRID_TAG_FONT_SCALE } from './grid-symbols.js';
export type { GridAxisWorld, GridSymbol } from './grid-symbols.js';
export { buildLevelMarkers, withLevelMarkers, supportsLevelMarkers, formatLevel, boundsWithLevelMarkerExtents, createLevelMarkerLayer, estimateLevelLabelWidth, fitSheetViewportForLevelMarkers, placeLevelMarkerOnSheet, type LevelStorey, type LevelMarkerOptions, type PlacedLevelMarker } from './level-markers.js';

export type {
  // Symbol types
  ArchitecturalSymbol,
  SymbolType,
  SymbolParameters,
  DoorSwingParameters,
  SlidingDoorParameters,
  WindowFrameParameters,
  StairArrowParameters,
} from './types.js';

// ═══════════════════════════════════════════════════════════════════════════
// LINE STYLING & LAYERS
// ═══════════════════════════════════════════════════════════════════════════

export {
  LineWeightAssigner,
  LINE_WEIGHT_CONFIG,
  IFC_TYPE_WEIGHTS,
  LineStyler,
  DASH_PATTERNS,
  LayerMapper,
  DEFAULT_LAYERS,
  getLayerForIfcType,
} from './styling/index.js';

export type {
  // Styling types
  ArchitecturalLine,
  LineWeight,
  LineWeightConfig,
  SemanticLineType,
  LayerDefinition,
  AIALayerCode,
  ArchitecturalDrawing2D,
  // LineStyle shadows the style module's LineStyle, hence the alias
  LineStyle as ArchitecturalLineStyle,
} from './types.js';

// ═══════════════════════════════════════════════════════════════════════════
// OBJECT STYLES (Revit-like per-category graphic configuration)
// ═══════════════════════════════════════════════════════════════════════════

export {
  DEFAULT_OBJECT_STYLES,
  LINE_PATTERN_DASH_ARRAYS,
  resolveObjectStyle,
  isIfcTypeVisible,
  getHiddenIfcTypes,
} from './object-styles.js';

export type {
  LinePatternPreset,
  ObjectStyleLineProps,
  ObjectStyleHatch,
  ObjectStyle,
  ObjectStylesConfig,
  ObjectStyleOverride,
  ObjectStyleOverrides,
} from './object-styles.js';

// ═══════════════════════════════════════════════════════════════════════════
// GRAPHIC OVERRIDES
// ═══════════════════════════════════════════════════════════════════════════

export {
  // Engine
  GraphicOverrideEngine,
  createOverrideEngine,

  // Criteria helpers
  ifcTypeCriterion,
  propertyCriterion,
  andCriteria,
  orCriteria,

  // Built-in presets
  BUILT_IN_PRESETS,
  VIEW_3D_PRESET,
  ARCHITECTURAL_PRESET,
  FIRE_SAFETY_PRESET,
  STRUCTURAL_PRESET,
  MEP_PRESET,
  MONOCHROME_PRESET,
  getBuiltInPreset,
  getPresetsByCategory,
} from './graphic-overrides/index.js';

export type {
  // Override types
  LineWeightPreset,
  LineStylePreset,
  DashPattern,
  CriteriaOperator,
  CriteriaType,
  OverrideCriterion,
  OverrideCriteria,
  GraphicStyle,
  GraphicOverrideRule,
  GraphicOverridePreset,
  ElementData,
  ResolvedGraphicStyle,
  OverrideResult,
} from './graphic-overrides/index.js';

// ═══════════════════════════════════════════════════════════════════════════
// DXF IMPORT (reference underlays, issue #1782)
// ═══════════════════════════════════════════════════════════════════════════

export {
  importDxf,
  parseDxf,
  convertDxfToUnderlay,
  applyDxfPlacement,
  aciToCss,
  DEFAULT_DXF_PLACEMENT, DXF_TEXT_LINE_HEIGHT_FACTOR, dxfTextLineOffset,
} from './dxf/index.js';

export type {
  DxfDocument,
  DxfEntity,
  DxfLayerInfo,
  DxfUnderlay,
  DxfUnderlayLayer,
  DxfUnderlayPath,
  DxfUnderlayFill,
  DxfUnderlayText,
  DxfPlacement,
} from './dxf/index.js';

// ═══════════════════════════════════════════════════════════════════════════
// DRAWING SHEETS (Paper, Frames, Title Blocks, Scale Bars)
// ═══════════════════════════════════════════════════════════════════════════

export {
  // Paper sizes
  PAPER_SIZE_REGISTRY,
  getPaperSizesByCategory,
  getDefaultPaperSize,

  // Frames
  FRAME_PRESETS,
  createFrame,
  getDefaultFrame,

  // Title blocks
  DEFAULT_TITLE_BLOCK_FIELDS,
  TITLE_BLOCK_PRESETS,
  createTitleBlock,
  getDefaultTitleBlock,
  updateTitleBlockField,

  // Scale bar
  DEFAULT_SCALE_BAR,
  DEFAULT_NORTH_ARROW, northArrowRotationFromTrueNorth, resolveNorthArrow,
  calculateOptimalScaleBarLength,
  calculateOptimalDivisions,

  // Sheet utilities
  calculateViewportBounds,
  calculateDrawingTransform,
  calculateDrawingTransformForAxis,

  // Scale stamp: the sheet's own record of the scale it was drawn at (#2042).
  // Grows the page around an EXISTING to-scale layout and returns its
  // transform untouched, unlike `calculateDrawingTransform`, which re-fits.
  addScaleStamp,

  // Sheet renderers
  renderFrame,
  renderTitleBlock,
} from './sheet/index.js';

export type {
  // Paper types
  PaperOrientation,
  PaperSizeCategory,
  PaperSizeDefinition,

  // Frame types
  FrameStyle,
  FrameBorderConfig,
  FrameMargins,
  DrawingFrame,

  // Title block types
  TitleBlockPosition,
  TitleBlockLayout,
  TitleBlockField,
  TitleBlockLogo,
  RevisionEntry,
  TitleBlockConfig,

  // Scale bar types
  ScaleBarConfig,
  NorthArrowStyle,
  NorthArrowConfig,

  // Sheet types
  ViewportBounds,
  DrawingSheet,
  SheetCreationOptions,

  // Scale stamp types
  ScaleStampRect,
  ScaleStampText,
  ScaleStampBar,
  ScaleStamp,
  StampedSheetLayout,

  // Renderer types
  FrameRenderResult,
  FrameInnerBounds,
  TitleBlockRenderResult,
  TitleBlockExtras,
} from './sheet/index.js';

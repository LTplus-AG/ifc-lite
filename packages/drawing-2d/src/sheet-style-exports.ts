/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Public re-exports for sheet composition and styling: object styles, graphic
 * overrides, DXF underlays and drawing sheets. `index.ts` re-exports all of it.
 */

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

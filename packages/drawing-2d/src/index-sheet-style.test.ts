/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pins the package entry's object-style, graphic-override, DXF-import and
 * drawing-sheet exports to the modules they come from. A dropped or
 * rebound value export fails at runtime; a dropped type export, or one
 * rebound to a differently shaped type, fails the test typecheck. Rebinding
 * matters because `index.ts` reaches these through `export *`, which a local
 * export of the same name shadows without a compile error.
 */

import { describe, expectTypeOf, it, expect } from 'vitest';
import * as dxf from './dxf/index.js';
import * as overrides from './graphic-overrides/index.js';
import * as api from './index.js';
import * as objectStyles from './object-styles.js';
import * as sheet from './sheet/index.js';

const VALUE_EXPORTS: ReadonlyArray<readonly [string, Record<string, unknown>, readonly string[]]> = [
  ['object-styles', objectStyles, [
    'DEFAULT_OBJECT_STYLES', 'LINE_PATTERN_DASH_ARRAYS', 'resolveObjectStyle', 'isIfcTypeVisible', 'getHiddenIfcTypes',
  ]],
  ['graphic-overrides', overrides, [
    'GraphicOverrideEngine', 'createOverrideEngine', 'ifcTypeCriterion', 'propertyCriterion', 'andCriteria',
    'orCriteria', 'BUILT_IN_PRESETS', 'VIEW_3D_PRESET', 'ARCHITECTURAL_PRESET', 'FIRE_SAFETY_PRESET',
    'STRUCTURAL_PRESET', 'MEP_PRESET', 'MONOCHROME_PRESET', 'getBuiltInPreset', 'getPresetsByCategory',
  ]],
  ['dxf', dxf, [
    'importDxf', 'parseDxf', 'convertDxfToUnderlay', 'applyDxfPlacement', 'aciToCss', 'DEFAULT_DXF_PLACEMENT',
    'DXF_TEXT_LINE_HEIGHT_FACTOR', 'dxfTextLineOffset',
  ]],
  ['sheet', sheet, [
    'PAPER_SIZE_REGISTRY', 'getPaperSizesByCategory', 'getDefaultPaperSize', 'FRAME_PRESETS', 'createFrame',
    'getDefaultFrame', 'DEFAULT_TITLE_BLOCK_FIELDS', 'TITLE_BLOCK_PRESETS', 'createTitleBlock',
    'getDefaultTitleBlock', 'updateTitleBlockField', 'DEFAULT_SCALE_BAR', 'DEFAULT_NORTH_ARROW',
    'northArrowRotationFromTrueNorth', 'resolveNorthArrow', 'calculateOptimalScaleBarLength',
    'calculateOptimalDivisions', 'calculateViewportBounds', 'calculateDrawingTransform',
    'calculateDrawingTransformForAxis', 'addScaleStamp', 'renderFrame', 'renderTitleBlock',
  ]],
];

describe('package entry: sheet and style exports (#13375)', () => {
  it.each(VALUE_EXPORTS)('re-exports the %s values unchanged', (_name, source, names) => {
    const entry = api as unknown as Record<string, unknown>;
    for (const name of names) {
      expect(source[name], name).toBeDefined();
      expect(entry[name], name).toBe(source[name]);
    }
  });

  it('re-exports every type unchanged', () => {
    expectTypeOf<[
      api.LinePatternPreset, api.ObjectStyleLineProps, api.ObjectStyleHatch, api.ObjectStyle,
      api.ObjectStylesConfig, api.ObjectStyleOverride, api.ObjectStyleOverrides
    ]>().toEqualTypeOf<[
      objectStyles.LinePatternPreset, objectStyles.ObjectStyleLineProps,
      objectStyles.ObjectStyleHatch, objectStyles.ObjectStyle, objectStyles.ObjectStylesConfig,
      objectStyles.ObjectStyleOverride, objectStyles.ObjectStyleOverrides
    ]>();
    expectTypeOf<[
      api.LineWeightPreset, api.LineStylePreset, api.DashPattern, api.CriteriaOperator,
      api.CriteriaType, api.OverrideCriterion, api.OverrideCriteria, api.GraphicStyle,
      api.GraphicOverrideRule, api.GraphicOverridePreset, api.ElementData, api.ResolvedGraphicStyle,
      api.OverrideResult
    ]>().toEqualTypeOf<[
      overrides.LineWeightPreset, overrides.LineStylePreset, overrides.DashPattern,
      overrides.CriteriaOperator, overrides.CriteriaType, overrides.OverrideCriterion,
      overrides.OverrideCriteria, overrides.GraphicStyle, overrides.GraphicOverrideRule,
      overrides.GraphicOverridePreset, overrides.ElementData, overrides.ResolvedGraphicStyle,
      overrides.OverrideResult
    ]>();
    expectTypeOf<[
      api.DxfDocument, api.DxfEntity, api.DxfLayerInfo, api.DxfUnderlay, api.DxfUnderlayLayer,
      api.DxfUnderlayPath, api.DxfUnderlayFill, api.DxfUnderlayText, api.DxfPlacement
    ]>().toEqualTypeOf<[
      dxf.DxfDocument, dxf.DxfEntity, dxf.DxfLayerInfo, dxf.DxfUnderlay, dxf.DxfUnderlayLayer,
      dxf.DxfUnderlayPath, dxf.DxfUnderlayFill, dxf.DxfUnderlayText, dxf.DxfPlacement
    ]>();
    expectTypeOf<[
      api.PaperOrientation, api.PaperSizeCategory, api.PaperSizeDefinition, api.FrameStyle,
      api.FrameBorderConfig, api.FrameMargins, api.DrawingFrame, api.TitleBlockPosition,
      api.TitleBlockLayout, api.TitleBlockField, api.TitleBlockLogo, api.RevisionEntry,
      api.TitleBlockConfig, api.ScaleBarConfig, api.NorthArrowStyle, api.NorthArrowConfig,
      api.ViewportBounds, api.DrawingSheet, api.SheetCreationOptions, api.ScaleStampRect,
      api.ScaleStampText, api.ScaleStampBar, api.ScaleStamp, api.StampedSheetLayout,
      api.FrameRenderResult, api.FrameInnerBounds, api.TitleBlockRenderResult, api.TitleBlockExtras
    ]>().toEqualTypeOf<[
      sheet.PaperOrientation, sheet.PaperSizeCategory, sheet.PaperSizeDefinition, sheet.FrameStyle,
      sheet.FrameBorderConfig, sheet.FrameMargins, sheet.DrawingFrame, sheet.TitleBlockPosition,
      sheet.TitleBlockLayout, sheet.TitleBlockField, sheet.TitleBlockLogo, sheet.RevisionEntry,
      sheet.TitleBlockConfig, sheet.ScaleBarConfig, sheet.NorthArrowStyle, sheet.NorthArrowConfig,
      sheet.ViewportBounds, sheet.DrawingSheet, sheet.SheetCreationOptions, sheet.ScaleStampRect,
      sheet.ScaleStampText, sheet.ScaleStampBar, sheet.ScaleStamp, sheet.StampedSheetLayout,
      sheet.FrameRenderResult, sheet.FrameInnerBounds, sheet.TitleBlockRenderResult,
      sheet.TitleBlockExtras
    ]>();
  });
});

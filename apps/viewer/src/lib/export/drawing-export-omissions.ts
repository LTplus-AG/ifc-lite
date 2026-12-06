/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/i18n/catalogues/section-2d.register';
import { isDxfDimensionExportable, type DXFExportOptions } from '@ifc-lite/drawing-2d';
import type { TranslationKey } from '@/i18n';

export type DrawingExportFormat = 'pdf' | 'dxf' | 'svg' | 'print';
export type DrawingExportOmission = 'markups' | 'otherCutDimensions' | 'rasterReferences' | 'requestedScale';

export interface DrawingExportContent {
  /** Raw current-cut graphics supplied to the writers, including rejected dimensions. */
  dimensionGraphics?: DXFExportOptions['dimensions'];
  markupCounts: Readonly<{ measurements: number; areas: number; texts: number; clouds: number; dimensions?: number }>;
  /** Dimensions drawn on another cut (`isDimensionOnPlane`), which every export leaves out. */
  otherCutDimensionCount?: number;
  /** Count only underlays the drawing actually shows (opacity > 0). */
  visibleUnderlayCount: number;
  /** Visible, available, non-edge-on PDF/image references. DXF has no raster embedding. */
  visibleRasterReferenceCount?: number;
  /** Null unless a sheet is enabled and present. Sheet PDF embeds underlays. */
  sheetScale: number | null;
  requestedScale?: number;
}

export const DRAWING_OMISSION_LABEL_KEYS = {
  markups: 'section2d.export.omission.markups',
  otherCutDimensions: 'section2d.export.omission.otherCutDimensions',
  rasterReferences: 'section2d.export.omission.rasterReferences',
  requestedScale: 'section2d.export.omission.requestedScale',
} as const satisfies Record<DrawingExportOmission, TranslationKey>;

/** #6615: vector references export everywhere; only DXF omits raster references. Dimensions on the current cut export everywhere; those from another cut nowhere. */
export function drawingExportOmissions(
  content: DrawingExportContent,
  format: DrawingExportFormat,
): DrawingExportOmission[] {
  const omissions: DrawingExportOmission[] = [];
  const { markupCounts, otherCutDimensionCount = 0, visibleRasterReferenceCount = 0, sheetScale, requestedScale } = content;
  const graphics = content.dimensionGraphics ?? [];
  const currentLinearCount = Math.max(0, (markupCounts.dimensions ?? 0) - otherCutDimensionCount);
  const unknown = Math.max(0, markupCounts.measurements + currentLinearCount - graphics.length);
  const rejected = graphics.filter(g => !isDxfDimensionExportable(g)).length;
  // DXF writes no sheet, so it carries them either way (#12678).
  const includesOrdinaryMarkups = format === 'dxf' || ((format === 'svg' || format === 'print') && sheetScale === null);
  const unsupportedMarkup = includesOrdinaryMarkups ? 0 : markupCounts.areas + markupCounts.texts + markupCounts.clouds;
  if (unknown + rejected + unsupportedMarkup > 0) {
    omissions.push('markups');
  }
  // SVG/Print already give the counted #10167 notice after successful output.
  // Keep rejected/unknown current-cut graphics in the preflight, without a second other-cut notice.
  if (otherCutDimensionCount > 0 && (format === 'pdf' || format === 'dxf')) omissions.push('otherCutDimensions');
  if (visibleRasterReferenceCount > 0 && format === 'dxf') {
    omissions.push('rasterReferences');
  }
  if (format === 'pdf' && sheetScale !== null && requestedScale !== undefined && requestedScale !== sheetScale) {
    omissions.push('requestedScale');
  }
  return omissions;
}

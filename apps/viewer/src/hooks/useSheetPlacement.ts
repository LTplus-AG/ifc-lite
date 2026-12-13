/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useMemo } from 'react';
import type { Drawing2D, DrawingSheet } from '@ifc-lite/drawing-2d';
import { resolveSheetTransform, sheetBoundsForDrawing } from '@/lib/drawing/sheet-transform';
import type { CachedSheetTransform } from '@/lib/drawing/sheet-geometry-key';
import type { SheetPlacement } from '@/lib/drawing2d-markup/drawing-view-mapping';
import type { SectionAxis } from '@/hooks/pdfSectionLayout';

/** The active sheet plus Pin View state: what `resolveSheetTransform` needs. */
export interface SheetPlacementSource {
  sheet: DrawingSheet;
  isPinned: boolean;
  cached: CachedSheetTransform | null;
}

/** Drawing metres to paper millimetres for the 2D canvas's input and markup
 *  hooks, resolved the way `Drawing2DCanvas` places the cut. Null without a sheet. */
export function useSheetPlacement(drawing: Drawing2D | null, axis: SectionAxis, source?: SheetPlacementSource): SheetPlacement | null {
  const sheet = source?.sheet;
  const isPinned = source?.isPinned ?? false;
  // Only a pinned resolve reads the cache; the canvas rewrites it on every unpinned draw, so keying on it would re-resolve each render.
  const cached = isPinned ? source?.cached ?? null : null;
  return useMemo(() => (drawing && sheet ? resolveSheetTransform({
    sheet, axis, isPinned, cached,
    drawingBounds: sheetBoundsForDrawing(drawing),
    levelMarkers: drawing.levelMarkers,
  }).transform : null), [drawing, axis, sheet, isPinned, cached]);
}

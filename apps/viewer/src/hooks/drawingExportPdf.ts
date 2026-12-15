/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolvedElementTags } from '@/lib/drawing/element-tags';
import { drawElementTagsPdf } from '@/lib/drawing/element-tag-export';
import { drawDxfUnderlaysPdf } from '@/lib/export/drawing-vector-underlays';
import { snapshotDrawingReferences, rasterizeReferenceLayer } from '@/lib/export/drawing-raster-references';
import { posthog, trackExportCompleted } from '@/lib/analytics';
import { sanitizeFilename } from '@/lib/export/download';
import { recordActivity } from '@/lib/activity/activity-journal';
import { pdfLineStyleFor } from '@/lib/export/pdf-line-style';
import { drawPlanSymbolsPdf, planSymbolStyleFor, snapshotPlanSymbolStyles } from '@/lib/drawing/plan-symbol-export';
import {
  formatScaleFactorLabel,
  makeEntityKey,
  isPolygonCutLine,
  withoutSymbolizedBodies,
  type Drawing2D,
  type PdfScaleLayout,
  type DrawingSheet,
  type RasterFit,
} from '@ifc-lite/drawing-2d';
import { computePdfSectionLayout, makeSectionMapPoint } from '@/hooks/pdfSectionLayout';
import type { DxfUnderlayRenderData } from '@/hooks/useDxfUnderlay';
import { useViewerStore } from '@/store';
import { rasterizeSvgToPngDataUrl, SHEET_PDF_DPI } from './drawing-svg-raster';
import { drawSheetSvgAsVector } from '@/lib/export/sheet-pdf-vector';
import type { CutPolygonStyleContext } from '@/components/viewer/drawing/cut-polygon-style';
import { drawCutPolygonsPdf, isPagePoint, prepareCutPolygonsPdf, type PdfCutPolygon } from '@/lib/export/section-pdf-cut-polygons';
import { boundsWithDimensions, drawDimensionsPdf } from '@/lib/export/dimension-export';
import { boundsWithLevelMarkers, drawLevelMarkersPdf, preparePdfLevelMarkers } from '@/lib/export/level-marker-export';
import type { ExportDimensionGraphics } from '@/hooks/useExportDimensions';
import type { DrawingSvg } from './drawingExportSvg.js';
import type { NativeDrawingArtifact, UseDrawingExportParams } from './useDrawingExport.js';

/** A requested 1:N scale whose page layout is out of range (shown with the scale-specific message). */
export class InvalidPdfScaleError extends Error {}

export interface DrawingPdfContext {
  drawing: Drawing2D;
  placementDrawing?: Pick<Drawing2D, 'bounds' | 'geometryBounds'> | null;
  displayOptions: UseDrawingExportParams['displayOptions'];
  sectionPlane: UseDrawingExportParams['sectionPlane'];
  sheetEnabled: boolean;
  activeSheet: DrawingSheet | null;
  dxfUnderlays: readonly DxfUnderlayRenderData[];
  writerDimensionGraphicsAt: ExportDimensionGraphics;
  cutPolygonStyleContext: () => CutPolygonStyleContext;
  generateSheetSVG: () => DrawingSvg | null;
  warn?: (message: string) => void;
}

// Export scaled PDF (issue #2042): a true-vector PDF sized so the
// requested scale ("1:N") is EXACT — the page itself is sized to the
// drawing extent + margin (via computePdfScaleLayout) rather than fit
// into a fixed named paper size, so the scale can never be silently
// shrunk to make the drawing fit (see pdf-scale.ts for why that matters).
//
// Scope, deliberately smaller than the SVG export: cut-polygon fills and
// outlines (same colours as the SVG, via resolveCutPolygonStyle) and
// drawing LINES, live element tags and dimensions. Not yet included: text/cloud annotations, and the
// point-cloud scan overlay. Those are straightforward follow-ups once this scale
// plumbing is reviewed; see the PR description. Reference raster pages and
// DXF vectors are included beneath these strokes (#6615).
//
// The drawing-sheet frame / title block / scale bar are NOT on that list
// any more, and this path is not where they will arrive. It is the
// NON-SHEET path: since #2941/#2942 the sheet case returns from the
// branch at the top of `handleExportPDF` and never reaches here. This
// path is still the only PDF export for the "as displayed" / scaled
// drawing (#2042) and is not dead — it is the only true-vector PDF of
// the DRAWING the viewer emits, so the branch above is where the raster
// trade-off is written down. (Not the only vector PDF in the app:
// `lib/lists/export/pdf.ts` writes a Lists/schedule report through
// `jspdf-autotable` with no `addImage` at all. That is a table, not a
// drawing. The 3D view export, `lib/export/view-pdf/`, IS a raster.)
export async function createDrawingPdfArtifact(
  ctx: DrawingPdfContext,
  scaleFactor?: number,
  deliver?: (artifact: NativeDrawingArtifact) => void,
): Promise<NativeDrawingArtifact> {
  const {
    drawing,
    placementDrawing,
    displayOptions,
    sectionPlane,
    sheetEnabled,
    activeSheet,
    dxfUnderlays,
    writerDimensionGraphicsAt,
    cutPolygonStyleContext,
    generateSheetSVG,
  } = ctx;
  const warnings: string[] = [];
  const warn = (message: string) => { warnings.push(message); ctx.warn?.(message); };

  // Drawing Sheet mode (#2941: frame/title block/scale bar missing from
  // the PDF; #2942: nothing in the PDF is to scale). Root cause for both:
  // this handler never checked `sheetEnabled`/`activeSheet` at all — it
  // always ran the raw-drawing "v1" path below, which lays the cut
  // geometry onto a page sized by `computePdfSectionLayout` (fit-to-page)
  // at `displayOptions.scale` (the on-screen "as displayed" scale), never
  // the sheet's own paper size (activeSheet.paper, see
  // generateSheetSVG) or its own scale (activeSheet.scale.factor). SVG/DXF/Print
  // all branch on `sheetEnabled && activeSheet` (e.g. handleExportSVG);
  // PDF alone didn't. The sheet layout only exists inside
  // `generateSheetSVG`, so this branch reuses that SVG rather than
  // re-deriving a second sheet layout for jsPDF's vector primitives.
  //
  // HOW THE SVG BECOMES THE PDF. `drawSheetSvgAsVector` draws the sheet SVG
  // through svg2pdf onto a page of the sheet's own size. The SVG's user unit
  // is the paper millimetre and the page is a millimetre page, so every
  // stroke width is a print-millimetre width and the output is
  // resolution-independent, with real selectable text (made WinAnsi-safe
  // first, #11449). The only raster in the sheet is an embedded
  // registered-reference or logo image, which svg2pdf places as an image.
  //
  // FALLBACK. If the vector writer throws (a malformed SVG, an svg2pdf
  // failure), the sheet is rasterized into one PNG per page
  // ({@link SHEET_PDF_DPI}, capped by MAX_SHEET_RASTER_PIXELS) on a fresh
  // document and the user is told it is a raster. A half-drawn vector page is
  // never delivered. Before this branch existed, sheet mode fell through
  // to the v1 path below and produced vector output of the wrong drawing (no
  // frame, no title block, not the sheet's scale); the raster that replaced it
  // (#3080 records that trade-off) is now only this fallback.
  //
  // The non-sheet path below is untouched by any of this and stays true
  // vector — see `useDrawingExport.pdfVectorPaths.test.tsx`, which pins
  // both modes as vector.
  if (sheetEnabled && activeSheet) {
    const sheet = generateSheetSVG();
    if (!sheet) throw new Error('No completed native sheet is available.');
    const { widthMm, heightMm } = activeSheet.paper;
    return recordActivity({ kind: 'export', title: 'activityTray.job.export', panel: 'drawing',
      subject: `${activeSheet.name} · PDF` }, async () => {
        const { jsPDF } = await import('jspdf');
        // Compressed: a vector sheet of a large section is one path per line,
        // and the content stream is plain text that deflates many times over.
        const newSheetDoc = () => new jsPDF({
          compress: true,
          unit: 'mm',
          format: [widthMm, heightMm],
          orientation: widthMm >= heightMm ? 'landscape' : 'portrait',
        });
        let doc = newSheetDoc();
        // Vector first: every line, polygon and label of the sheet SVG is
        // drawn as PDF operators and real text, at print-mm widths.
        // `fit` stays null unless the raster fallback below ran.
        let fit: RasterFit | null = null;
        // Images the vector writer had to leave out (an unreadable logo format); the raster
        // fallback renders them through the browser, so it needs no such notice.
        let vectorNotices: string[] = [];
        try {
          vectorNotices = await drawSheetSvgAsVector(doc, sheet.svg, widthMm, heightMm);
        } catch (error) {
          // A half-drawn page must never ship, so the fallback starts on a
          // fresh document. The user is told the sheet is a raster only once
          // the raster is in, so a failed fallback reports just its failure.
          const rasterNotice = `The sheet could not be written as vector (${error instanceof Error ? error.message : String(error)}); ` +
            `it was rasterized instead. Use the SVG export for a vector sheet.`;
          doc = newSheetDoc();
          const raster = await rasterizeSvgToPngDataUrl(sheet.svg, widthMm, heightMm);
          fit = raster.fit;
          // Full paper rectangle, deliberately NOT `fit.widthPx / dpi`: the
          // image must span the sheet whatever the raster cost, or a capped
          // export would print a smaller sheet at the same nominal scale.
          doc.addImage(raster.dataUrl, 'PNG', 0, 0, widthMm, heightMm);
          warn(rasterNotice);
        }
        for (const message of vectorNotices) warn(message);
        for (const message of sheet.warnings) warn(message);

        if (fit?.capped) {
          // FLOOR, not round: 299.53 dpi renders as "reduced from 300 to
          // 300" under rounding, which reads as a no-op notice, and
          // overstating the resolution delivered is the direction that
          // misleads.
          warn(
            `Sheet rasterized at ${Math.floor(fit.effectiveDpi)} dpi instead of ` +
            `${SHEET_PDF_DPI} — a ${Math.round(widthMm)}x${Math.round(heightMm)} mm sheet ` +
            `exceeds the browser's canvas limit at full resolution. Use the SVG export ` +
            `for a vector sheet at any size.`,
          );
        }

        const stem = `${sanitizeFilename(activeSheet.name, { fallback: 'sheet' })}-${sectionPlane.axis}-${sectionPlane.position}`;
        const artifact = { blob: doc.output('blob'), filename: `${stem}.pdf`, warnings: [...warnings] };
        trackExportCompleted({ format: 'pdf', surface: 'drawing_panel' });
        posthog.capture('drawing_exported', {
          format: 'pdf',
          axis: sectionPlane.axis,
          scale_factor: activeSheet.scale.factor,
          sheet_enabled: true,
          // What the SHEET got, not what was asked for — the same
          // distinction `PdfViewExportDialog` records as `shading_dpi`.
          sheet_vector: fit === null,
          raster_dpi: fit ? Math.floor(fit.effectiveDpi) : null,
          raster_capped: fit ? fit.capped : false,
        });
        deliver?.(artifact);
        return artifact;
    });
  }

  const effectiveScale = scaleFactor ?? displayOptions.scale ?? 100;

  // Axis-specific flipping, matching the SVG "as displayed" export above.
  // The layout (page size + offsets) MUST be derived from the bounds as
  // they are actually drawn (i.e. flipped), not the raw drawing bounds —
  // see pdfSectionLayout.ts module doc: deriving it from un-flipped bounds
  // only lands the drawing on the page when bounds happen to be symmetric
  // about zero, which is not the case for a model at ordinary world
  // coordinates (showstopper found on PR #2119).
  const currentAxis = sectionPlane.axis;
  const dimensionSnapshot = writerDimensionGraphicsAt(effectiveScale, currentAxis);
  const pdfLevelMarkers = preparePdfLevelMarkers(drawing.levelMarkers, warn);
  let layout: PdfScaleLayout;
  // The direct PDF writer paints no authored annotation text or fills.
  const pdfDrawing = placementDrawing ?? drawing;
  const pdfBounds = boundsWithLevelMarkers(boundsWithDimensions(pdfDrawing.geometryBounds ?? pdfDrawing.bounds, dimensionSnapshot), pdfLevelMarkers, effectiveScale);
  try { layout = computePdfSectionLayout(pdfBounds, currentAxis, effectiveScale, 10); }
  catch (err) { throw new InvalidPdfScaleError(err instanceof Error ? err.message : String(err)); }
  const mapPoint = makeSectionMapPoint(currentAxis, layout);

  // Prepared before the reference snapshot is taken, so a throw here cannot
  // strand it.
  const shown = withoutSymbolizedBodies(drawing); // door swings stand in for their bodies (#12672)
  const pdfStyleContext = cutPolygonStyleContext();
  const cutPolygons = prepareCutPolygonsPdf(shown.cutPolygons, pdfStyleContext, mapPoint);
  const pdfSymbolStyle = snapshotPlanSymbolStyles(drawing, planSymbolStyleFor(pdfStyleContext));
  const referenceSnapshot = snapshotDrawingReferences(useViewerStore.getState(), drawing.config.plane);
  // Own mapped vectors at click time; model/reference edits during async export
  // cannot replace the geometry whose bounds/scale were used above.
  const vectorSnapshot = structuredClone(dxfUnderlays);
  const tagSnapshot = resolvedElementTags(drawing);
  return recordActivity({ kind: 'export', title: 'activityTray.job.export', panel: 'drawing',
    subject: `section-${sectionPlane.axis}-${sectionPlane.position} · PDF` }, async () => {
    try {
      const { jsPDF } = await import('jspdf');
      const { widthMm, heightMm } = layout.page;
      const doc = new jsPDF({
        unit: 'mm',
        format: [widthMm, heightMm],
        orientation: widthMm >= heightMm ? 'landscape' : 'portrait',
      });

      const raster = await rasterizeReferenceLayer(referenceSnapshot, widthMm, heightMm, mapPoint);
      if (raster) doc.addImage(raster, 'PNG', 0, 0, widthMm, heightMm);
      drawDxfUnderlaysPdf(doc, vectorSnapshot, mapPoint, 1000 / effectiveScale);

      doc.setLineCap('round');

      drawCutPolygonsPdf(doc, cutPolygons);

      // Entities whose cut polygons are all `fillable` (see its doc). Loop
      // reconstruction (`PolygonBuilder.buildLoops`) can fail for short,
      // degenerate, or ambiguous cross-sections and drop an entity's
      // `cutPolygons` entirely while `drawing.lines` still carries valid
      // `category: 'cut'` edges for that same entity (same source
      // `cutSegments`, but polygon-building is a separate, fallible
      // reconstruction, not a lockstep derivation — see #2119 review). Skip
      // cut-category lines ONLY for entities that a polygon outline
      // already covers; otherwise they are the sole remaining record of
      // that cut and must still be drawn, or the geometry silently
      // vanishes from the PDF.
      // Per entity: one damaged polygon keeps all of that entity's cut lines.
      const entityKey = ({ polygon: p }: PdfCutPolygon) => makeEntityKey(p.modelIndex, p.entityId);
      const damaged = new Set(cutPolygons.filter((p) => !p.fillable).map(entityKey));
      const entitiesWithCutPolygon = new Set(cutPolygons.map(entityKey).filter((key) => !damaged.has(key)));

      // Drawing lines (projection/hidden/silhouette/crease/boundary).
      for (const line of shown.lines) {
        if (
          isPolygonCutLine(line) &&
          entitiesWithCutPolygon.has(makeEntityKey(line.modelIndex, line.entityId))
        ) {
          continue;
        }
        if (!displayOptions.showHiddenLines && line.visibility === 'hidden') continue;

        const { start, end } = line.line;
        const p0 = mapPoint(start.x, start.y);
        const p1 = mapPoint(end.x, end.y);
        if (!isPagePoint(p0) || !isPagePoint(p1)) continue; // checked on the page, see isPagePoint

        // Shared with the to-scale 3D-view PDF (#2042) so the two writers
        // cannot drift into two different line hierarchies.
        const { lineWidthMm, dash, rgb } = pdfLineStyleFor(line.category, line.visibility, line.ifcType);
        doc.setDrawColor(...rgb);
        doc.setLineWidth(lineWidthMm);
        doc.setLineDashPattern(dash, 0);
        doc.line(p0.x, p0.y, p1.x, p1.y);
      }
      doc.setDrawColor(0, 0, 0);
      doc.setLineDashPattern([], 0);
      drawPlanSymbolsPdf(doc, drawing, mapPoint, pdfSymbolStyle); // door swings (#12672)
      drawLevelMarkersPdf(doc, pdfLevelMarkers, mapPoint);
      drawElementTagsPdf(doc, tagSnapshot, mapPoint);
      drawDimensionsPdf(doc, dimensionSnapshot, mapPoint);
      // v1 has no title block, so this filename is the SOLE record of the
      // sheet's scale — round-tripping through Math.round() here would
      // file a 1:99.5 export as "…-1-100", silently misreporting it (same
      // defect class as PR #2131's title-block scale label). Reuse that
      // formatting (round to 2dp, strip trailing zeros) instead of
      // re-deriving it.
      const stem = `section-${sectionPlane.axis}-${sectionPlane.position}-1-${formatScaleFactorLabel(effectiveScale)}`;
      const artifact = { blob: doc.output('blob'), filename: `${stem}.pdf`, warnings: [...warnings] };
      trackExportCompleted({ format: 'pdf', surface: 'drawing_panel' });
      posthog.capture('drawing_exported', {
        format: 'pdf',
        axis: sectionPlane.axis,
        scale_factor: effectiveScale,
      });
      deliver?.(artifact);
      return artifact;
    } finally { referenceSnapshot.release(); }
  });
}

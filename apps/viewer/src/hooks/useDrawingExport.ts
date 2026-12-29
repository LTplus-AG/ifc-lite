/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useMemo } from 'react';
import { elementTagsDxf } from '@/lib/drawing/element-tag-export';
import { markupsDxf, type DrawingMarkups } from '@/lib/export/drawing-markups-dxf';
import { mappedDxfUnderlayOptions } from '@/lib/export/drawing-vector-underlays';
import type React from 'react';
import { posthog, trackExportCompleted } from '@/lib/analytics';
import { downloadFile, sanitizeFilename } from '@/lib/export/download';
import { toast } from '@/components/ui/toast';
import { useTranslation, type UseTranslationResult } from '@/i18n';
import {
  GraphicOverrideEngine,
  exportToDXF,
  type Drawing2D,
  type DrawingSheet,
} from '@ifc-lite/drawing-2d';
import type { CachedSheetTransform } from '@/lib/drawing/sheet-geometry-key';
import { formatDistance } from '@/components/viewer/tools/formatDistance';
import type { PolygonArea2DResult, TextAnnotation2D, CloudAnnotation2D } from '@/store/slices/drawing2DSlice';
import type { DxfUnderlayRenderData } from '@/hooks/useDxfUnderlay';
import type { GeometryResult } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { buildDxfExportTransform, resolveDxfExportGeoreference } from '@/hooks/dxfExportGeoref';
import { createDxfDownload } from '@/hooks/dxfDownload';
export { rasterizeSvgToPngDataUrl, SHEET_PDF_DPI, MAX_SHEET_RASTER_PIXELS, MAX_SHEET_RASTER_DIMENSION_PX } from './drawing-svg-raster';
import type { ScanBandPoint } from '@/hooks/scanSectionMath';
import { svgExportScale } from '@/hooks/svgExportViewport';
import { makePropertiesGetter } from '@/hooks/drawingElementProperties';
import type { CutPolygonStyleContext } from '@/components/viewer/drawing/cut-polygon-style';
import { scanOutlineDxfLayers, type ScanOutlineLayer } from '@/lib/scan-outline/scan-outline';
import { noticeOtherCutDimensionsLeftOut, useExportDimensionGraphics, withIfcDimensionLabels, type ExportDimensionGraphics } from '@/hooks/useExportDimensions';
import { dimensionLabelMutationView, dimensionLabelStore } from '@/lib/drawing/ifc-dimension-labels';
import { generateExportDrawingSvg, generateSheetDrawingSvg, type DrawingSvg, type DrawingSvgContext } from './drawingExportSvg.js';
import { createDrawingPdfArtifact, InvalidPdfScaleError } from './drawingExportPdf.js';

function tryDrawingSvg(generate: () => DrawingSvg | null): DrawingSvg | null {
  try { return generate(); }
  catch (error) { toast.error(error instanceof Error ? error.message : String(error)); return null; }
}

export interface UseDrawingExportParams {
  drawing: Drawing2D | null;
  /** Original cut before export bounds are expanded for underlays and references. */
  sourceDrawing?: Drawing2D | null;
  /** The preview's drawing before authored annotations expand the export bounds. */
  placementDrawing?: Pick<Drawing2D, 'bounds' | 'geometryBounds'> | null;
  displayOptions: {
    showHiddenLines: boolean;
    scale: number;
    showScanSection: boolean;
    scanSectionOpacity: number;
    scanSectionIncludeInExport: boolean;
  };
  sectionPlane: { axis: 'down' | 'front' | 'side'; position: number; flipped: boolean; custom?: unknown };
  activePresetId: string | null;
  entityColorMap: Map<number, [number, number, number, number]>;
  overridesEnabled: boolean;
  overrideEngine: GraphicOverrideEngine;
  measure2DResults: Array<{ id: string; start: { x: number; y: number }; end: { x: number; y: number }; distance: number }>;
  polygonArea2DResults: PolygonArea2DResult[];
  textAnnotations2D: TextAnnotation2D[];
  cloudAnnotations2D: CloudAnnotation2D[];
  sheetEnabled: boolean;
  activeSheet: DrawingSheet | null;
  /** DXF underlays pre-mapped to drawing space, rendered beneath the drawing (issue #1782) */
  dxfUnderlays: readonly DxfUnderlayRenderData[];
  /** Legacy single-model data store — the anchor-selection fallback for the DXF georeference lookup (issue #1861); federated models come from the store's `models` map. */
  ifcDataStore: IfcDataStore | null;
  /** Geometry coordinate info (RTC offset + origin shift), for the DXF world-coordinate re-derivation (issue #1861). */
  coordinateInfo: GeometryResult['coordinateInfo'] | undefined;
  /** Point-cloud scan overlay, already in drawing space (issue #1805), and its traced outline (#6871) */
  scanSection: { points: readonly ScanBandPoint[]; outline?: ScanOutlineLayer | null };
  /** Pin View state, shared with the preview canvas. While pinned the sheet
   *  placement is HELD across a regenerate; print/export must honour the same
   *  held placement or it silently prints a different layout from the one on
   *  screen (see `resolveSheetTransform`). */
  isPinned?: boolean;
  /** The preview's pinned-transform cache. Read-only here — the preview owns
   *  the write, so exporting never perturbs what is on screen. */
  cachedSheetTransformRef?: React.MutableRefObject<CachedSheetTransform | null>;
}

export interface NativeDrawingArtifact { blob: Blob; filename: string; warnings: string[]; georeferenced?: boolean }
/** The panel's toolbar used to do nothing when no drawing was ready; it still does. */
class NoNativeDrawingError extends Error { constructor() { super('No completed native drawing is available.'); } }
export interface UseDrawingExportResult {
  createSvgArtifact(): NativeDrawingArtifact;
  createDxfArtifact(): NativeDrawingArtifact;
  createPdfArtifact(scaleFactor?: number): Promise<NativeDrawingArtifact>;
  getExportDimensionGraphics: (paperScale: number) => ReturnType<ReturnType<typeof useExportDimensionGraphics>>;
  formatDistance: (distance: number) => string;
  handleExportSVG: () => void;
  handleExportDXF: () => void;
  /**
   * Export the section as a true-vector PDF at an exact scale (issue #2042).
   * `scaleFactor` is the "N" in "1:N" (e.g. 100 for 1:100); omit to use the
   * drawing's current on-screen scale ("as displayed").
   */
  handleExportPDF: (scaleFactor?: number) => void;
  handlePrint: () => void;
}

export function createDrawingExport({
  drawing,
  sourceDrawing = drawing,
  placementDrawing,
  displayOptions,
  sectionPlane,
  activePresetId,
  entityColorMap,
  overridesEnabled,
  overrideEngine,
  polygonArea2DResults,
  textAnnotations2D,
  cloudAnnotations2D,
  sheetEnabled,
  activeSheet,
  dxfUnderlays,
  ifcDataStore,
  coordinateInfo,
  scanSection,
  isPinned = false,
  cachedSheetTransformRef,
}: UseDrawingExportParams, services: { t: UseTranslationResult['t']; dimensionGraphicsAt: ExportDimensionGraphics; warn?: (message: string) => void }): UseDrawingExportResult {
  const { t } = services;
  // Georef inputs for the DXF export (PR #1871 review, P1): placement edits
  // applied in CesiumPlacementEditor live in `georefMutations` (per model
  // id), not in `ifcDataStore`, and in a federation the georef frame is the
  // ANCHOR model's, not necessarily the legacy store's. Read the same store
  // fields ViewportContainer's Cesium georef memo reads so
  // `resolveDxfExportGeoreference` sees the identical inputs.
  const state = useViewerStore.getState();
  const { models: storeModels, anchorModelIdOverride, georefMutations } = state;
  // The writers also label the drawing's IfcAnnotation DIMENSION lines (#13078); the export menu counts only placed dimensions.
  const writerDimensionGraphicsAt = withIfcDimensionLabels(services.dimensionGraphicsAt,
    dimensionLabelStore(storeModels.size, ifcDataStore), drawing?.lines ?? [], displayOptions.showHiddenLines, dimensionLabelMutationView(state));

  // The user's markups, drawn by the direct SVG, the sheet SVG (and so the sheet PDF) and the DXF.
  const userMarkups: DrawingMarkups = { areas: polygonArea2DResults, texts: textAnnotations2D, clouds: cloudAnnotations2D };

  // One properties cache per export, shared by every cut polygon it styles.
  const cutPolygonStyleContext = (): CutPolygonStyleContext => {
    const { models, mutationViews } = useViewerStore.getState();
    return {
      useIfcMaterials: activePresetId === 'preset-3d-colors',
      entityColorMap,
      overridesEnabled,
      overrideEngine,
      getElementProperties: makePropertiesGetter(models, ifcDataStore, mutationViews),
    };
  };

  const buildSvgContext = (currentDrawing: Drawing2D): DrawingSvgContext => ({
    drawing: currentDrawing,
    sourceDrawing,
    placementDrawing,
    displayOptions,
    sectionPlane,
    activeSheet,
    dxfUnderlays,
    scanSection,
    isPinned,
    cachedSheetTransformRef,
    userMarkups,
    writerDimensionGraphicsAt,
    cutPolygonStyleContext,
  });

  const generateExportSVG = (): DrawingSvg | null => (
    drawing ? generateExportDrawingSvg(buildSvgContext(drawing)) : null
  );

  const generateSheetSVG = (): DrawingSvg | null => (
    drawing && activeSheet
      ? generateSheetDrawingSvg({ ...buildSvgContext(drawing), activeSheet })
      : null
  );
  const createSvgArtifact = (): NativeDrawingArtifact => {
    const result = sheetEnabled && activeSheet ? generateSheetSVG() : generateExportSVG();
    if (!result) throw new NoNativeDrawingError();
    const { svg, warnings } = result;
    for (const message of warnings) services.warn?.(message);
    const stem = sheetEnabled && activeSheet
      ? `${sanitizeFilename(activeSheet.name, { fallback: 'sheet' })}-${sectionPlane.axis}-${sectionPlane.position}`
      : `section-${sectionPlane.axis}-${sectionPlane.position}`;
    return { blob: new Blob([svg], { type: 'image/svg+xml' }), filename: `${stem}.svg`, warnings };
  };
  const handleExportSVG = () => {
    try { const artifact = createSvgArtifact(); downloadFile(artifact.blob, artifact.filename, 'image/svg+xml'); }
    catch (error) { if (!(error instanceof NoNativeDrawingError)) toast.error(error instanceof Error ? error.message : String(error)); return; }
    trackExportCompleted({ format: 'svg', surface: 'drawing_panel' });
    posthog.capture('drawing_exported', { format: 'svg', axis: sectionPlane.axis, sheet_enabled: sheetEnabled });
    noticeOtherCutDimensionsLeftOut(t);
  };
  // Export DXF (issue #1861). Unlike SVG, DXF has no paper space, so this
  // always exports the raw model-space drawing (sheet frame/title block are
  // not represented) — real-world metres, with a plan ('down') section
  // re-georeferenced to true IFC world coordinates (and further to
  // map/CRS coordinates when the model has an IfcMapConversion). DXF
  // reference vectors are embedded from the same mapped drawing geometry.
  // The point-cloud scan overlay (issue #1805) is likewise deliberately
  // excluded: it is a raster-like screen aid (tens of thousands of circles),
  // not vector content — SVG export carries it (opt-in) instead.
  const getExportDimensionGraphics = (paperScale: number) => services.dimensionGraphicsAt(paperScale, sectionPlane.axis);
  const createDxfArtifact = (): NativeDrawingArtifact => {
    if (!drawing) throw new NoNativeDrawingError();
    const isCustomPlane = sectionPlane.custom !== undefined;
    // Anchor-model effective georef, INCLUDING user placement edits
    // (georefMutations) — see resolveDxfExportGeoreference's docs. The
    // drawing-frame `coordinateInfo` below is unrelated: it undoes the
    // render-frame shift and stays the merged drawing's regardless of which
    // model anchors the georef.
    const georeference = resolveDxfExportGeoreference({
      models: storeModels,
      legacyDataStore: ifcDataStore,
      legacyCoordinateInfo: coordinateInfo,
      anchorModelIdOverride,
      georefMutations,
    });
    const coordinateTransform = buildDxfExportTransform({
      coordinateInfo,
      sectionAxis: sectionPlane.axis,
      isCustomPlane,
      flipped: sectionPlane.flipped,
      georeference,
    });
    const isGeoreferenced = georeference !== null && sectionPlane.axis === 'down' && !isCustomPlane;
    // R12 has no $INSUNITS (see dxf/writer.ts); state the unit — and the
    // target CRS when the export is actually map-projected — in the 999
    // comment every DXF reader shows a human but none need to parse.
    const metadataComment = isGeoreferenced
      ? `ifc-lite section export - units: metres, CRS: ${georeference!.projectedCRS.name || 'unknown'}`
      : undefined;
    const markups = markupsDxf(userMarkups, drawing, svgExportScale(displayOptions.scale), coordinateTransform);
    const dxf = exportToDXF(drawing, {
      plotPenColors: true,
      showHiddenLines: displayOptions.showHiddenLines,
      coordinateTransform,
      metadataComment,
      underlays: [...mappedDxfUnderlayOptions(dxfUnderlays, sectionPlane.axis), elementTagsDxf(drawing, 3.5 * displayOptions.scale / 1000)],
      // The traced scan outline (#6871) on its own layer, through the same
      // georeference transform as the cut.
      polylineLayers: [...(displayOptions.showScanSection ? scanOutlineDxfLayers(scanSection.outline) : []), ...markups.polylineLayers],
      textLayers: markups.textLayers, // text boxes, area labels, revision clouds (#12678)
      dimensions: writerDimensionGraphicsAt(displayOptions.scale, sectionPlane.axis),
    });
    const stem = `section-${sectionPlane.axis}-${sectionPlane.position}`;
    const artifact = createDxfDownload(dxf, `${stem}.dxf`);
    const warnings = artifact.hadUnmappable ? ['Some characters have no DXF R12 text encoding and were exported as "?".'] : [];
    for (const message of warnings) services.warn?.(message);
    return { blob: artifact.blob, filename: artifact.filename, warnings, georeferenced: isGeoreferenced };
  };
  const handleExportDXF = () => {
    let artifact: NativeDrawingArtifact;
    try { artifact = createDxfArtifact(); downloadFile(artifact.blob, artifact.filename, 'application/dxf'); }
    catch (error) { if (!(error instanceof NoNativeDrawingError)) toast.error(error instanceof Error ? error.message : String(error)); return; }
    trackExportCompleted({ format: 'dxf', surface: 'drawing_panel' });
    posthog.capture('drawing_exported', { format: 'dxf', axis: sectionPlane.axis, georeferenced: artifact.georeferenced ?? false });
  };
  const createPdfArtifact = async (scaleFactor?: number, deliver?: (artifact: NativeDrawingArtifact) => void): Promise<NativeDrawingArtifact> => {
    if (!drawing) throw new NoNativeDrawingError();
    return createDrawingPdfArtifact(
      {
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
        warn: services.warn,
      },
      scaleFactor,
      deliver,
    );
  };

  const handleExportPDF = (scaleFactor?: number) => {
    void createPdfArtifact(scaleFactor, artifact => downloadFile(artifact.blob, artifact.filename, 'application/pdf'))
      .catch((error: unknown) => {
        if (error instanceof NoNativeDrawingError) return;
        if (error instanceof InvalidPdfScaleError) { toast.error(error.message ? t('section2d.export.invalidScaleDetail', { error: error.message }) : t('section2d.export.invalidScale')); return; }
        toast.error(error instanceof Error ? t('section2d.export.pdfFailed', { error: error.message }) : t('section2d.export.pdfFailedGeneric'));
      });
  };

  // Print handler
  const handlePrint = () => {
    // Use sheet export if enabled, otherwise raw drawing export
    const result = tryDrawingSvg(() => (sheetEnabled && activeSheet) ? generateSheetSVG() : generateExportSVG());
    if (!result) return;

    // Create a new window for printing
    const printWindow = window.open('', '_blank', 'width=800,height=600');
    if (!printWindow) {
      toast.error(t('section2d.export.allowPopups'));
      return;
    }

    const rawTitle = (sheetEnabled && activeSheet)
      ? `${activeSheet.name} - ${sectionPlane.axis} at ${sectionPlane.position}%`
      : `Section Drawing - ${sectionPlane.axis} at ${sectionPlane.position}%`;
    // The sheet name is user-controlled and interpolated into the <title> of a
    // same-origin window. Without escaping, a sheet named `</title><script>…`
    // would break out of the title and execute script. Escape it (the SVG body
    // is already escaped via escapeXml; the title was the one unescaped sink).
    const title = rawTitle
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

    // Write print-friendly HTML with the SVG
    printWindow.document.write(`
      <!DOCTYPE html>
      <html>
        <head>
          <title>${title}</title>
          <style>
            @media print {
              @page { margin: ${(sheetEnabled && activeSheet) ? '0' : '1cm'}; }
              body { margin: 0; }
            }
            body {
              display: flex;
              justify-content: center;
              align-items: center;
              min-height: 100vh;
              margin: 0;
              padding: ${(sheetEnabled && activeSheet) ? '0' : '20px'};
              box-sizing: border-box;
            }
            svg {
              max-width: 100%;
              max-height: 100vh;
              width: auto;
              height: auto;
            }
          </style>
        </head>
        <body>
          ${result.svg}
          <script>
            window.onload = function() {
              window.print();
              window.onafterprint = function() { window.close(); };
            };
          </script>
        </body>
      </html>
    `);
    printWindow.document.close();
    for (const message of result.warnings) services.warn?.(message);
    noticeOtherCutDimensionsLeftOut(t);
  };

  return {
    createSvgArtifact, createDxfArtifact, createPdfArtifact,
    getExportDimensionGraphics,
    formatDistance,
    handleExportSVG,
    handleExportDXF,
    handleExportPDF,
    handlePrint,
  };
}

function useDrawingExport(params: UseDrawingExportParams): UseDrawingExportResult {
  const { t } = useTranslation();
  const models = useViewerStore(s => s.models); const anchor = useViewerStore(s => s.anchorModelIdOverride);
  const georef = useViewerStore(s => s.georefMutations); const revision = useViewerStore(s => s.mutationVersion);
  const dimensionGraphicsAt = useExportDimensionGraphics(params.measure2DResults);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `params` is a new object each render, so every field is listed; models, anchor, georef and mutation views are read from the live store
  return useMemo(() => createDrawingExport(params, { t, dimensionGraphicsAt, warn: message => toast.info(message) }), [
    t, dimensionGraphicsAt, models, anchor, georef, revision, params.drawing, params.sourceDrawing, params.placementDrawing, params.displayOptions, params.sectionPlane,
    params.activePresetId, params.entityColorMap, params.overridesEnabled, params.overrideEngine, params.measure2DResults,
    params.polygonArea2DResults, params.textAnnotations2D, params.cloudAnnotations2D, params.sheetEnabled, params.activeSheet,
    params.dxfUnderlays, params.ifcDataStore, params.coordinateInfo, params.scanSection, params.isPinned, params.cachedSheetTransformRef,
  ]);
}
export { useDrawingExport };
export default useDrawingExport;

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `handleExportPDF` writes true-vector PDFs in both modes, and this file pins
 * that, because a regression to a bitmap still succeeds, still has the right
 * page size and still looks right at 100%:
 *
 *  - SHEET mode draws `generateSheetSVG()` (frame, title block, scale bar and
 *    the drawing, all in paper millimetres) through svg2pdf as path operators
 *    and real text. It used to place one PNG across the paper (the cost of
 *    fixing #2941/#2942, recorded in #3080); the raster survives only as the
 *    fallback when the vector writer cannot draw the sheet, pinned in
 *    useDrawingExport.pdfSheetRasterCap.test.tsx.
 *  - NON-SHEET mode ("as displayed" / scaled, #2042) writes jsPDF vector
 *    primitives directly and rasterizes nothing. Routing it through the sheet
 *    path would change its page layout and scale handling, so it stays on its
 *    own writer.
 *
 * The observation is the FILE, not a spy on jsPDF: an embedded bitmap shows up
 * as a `/Subtype /Image` object and a vector stroke as a moveto, lineto and
 * stroke operator.
 */

import '@/test/setup-dom.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import * as jspdf from 'jspdf';
import {
  GraphicOverrideEngine,
  PAPER_SIZE_REGISTRY,
  FRAME_PRESETS,
  TITLE_BLOCK_PRESETS,
  DEFAULT_TITLE_BLOCK_FIELDS,
  DEFAULT_SCALE_BAR,
  DEFAULT_NORTH_ARROW,
  calculateViewportBounds,
  calculateOptimalScaleBarLength,
  type Drawing2D,
  type DrawingSheet,
} from '@ifc-lite/drawing-2d';
import { pdfPlainText } from '@/test/pdf-plain-text';
import { withAnnotationTexts } from '@/lib/drawing/annotation-texts';
import useDrawingExport from './useDrawingExport.js';
import { activityCanceller, useActivityJournal } from '@/lib/activity/activity-journal';

/** A real, renderable sheet, built from the package's own preset tables the
 *  way `sheetSlice.createDefaultSheet` does. */
function buildSheet(): DrawingSheet {
  const paper = PAPER_SIZE_REGISTRY.A3_LANDSCAPE;
  const framePreset = FRAME_PRESETS.professional;
  const titleBlockPreset = TITLE_BLOCK_PRESETS.standard;
  const scale = { name: '1:50', factor: 50, useCase: 'test' };
  const frame = { style: 'professional' as const, ...framePreset };
  const titleBlock = {
    ...titleBlockPreset,
    fields: DEFAULT_TITLE_BLOCK_FIELDS.map((f) => ({ ...f })),
    logo: null,
  };
  const viewportBounds = calculateViewportBounds(paper, frame, titleBlock);
  return {
    id: 'sheet-vector-split',
    name: 'Sheet',
    paper,
    frame,
    titleBlock,
    scaleBar: {
      ...DEFAULT_SCALE_BAR,
      totalLengthM: calculateOptimalScaleBarLength(scale.factor, viewportBounds.width * 0.3),
    },
    scale,
    northArrow: { ...DEFAULT_NORTH_ARROW },
    viewportBounds,
    revisions: [],
  };
}

/** One 4-metre horizontal line — enough for the non-sheet path to have real
 *  geometry to stroke, so "no `lines` call" can never be a vacuous pass. */
function buildDrawing(): Drawing2D {
  return {
    config: {
      plane: { axis: 'y', position: 0, flipped: false },
      projectionDepth: 10,
      includeHiddenLines: true,
      creaseAngle: 30,
      scale: 50,
    },
    lines: [
      {
        line: { start: { x: 0, y: 0 }, end: { x: 4, y: 0 } },
        category: 'projection',
        visibility: 'visible',
        entityId: 1,
        ifcType: 'IfcWall',
        modelIndex: 0,
        depth: 0,
      },
    ],
    cutPolygons: [],
    projectionPolygons: [],
    bounds: { min: { x: 0, y: 0 }, max: { x: 4, y: 0 } },
    stats: {
      cutLineCount: 0,
      projectionLineCount: 1,
      hiddenLineCount: 0,
      silhouetteLineCount: 0,
      polygonCount: 0,
      totalTriangles: 0,
      processingTimeMs: 0,
    },
  };
}

interface HarnessProps {
  sheetEnabled: boolean;
  activeSheet: DrawingSheet;
  distantLabel?: boolean;
  onReady: (fn: (scaleFactor?: number) => void) => void;
}

function Harness({ sheetEnabled, activeSheet, distantLabel, onReady }: HarnessProps): null {
  const placementDrawing = buildDrawing();
  const drawing = distantLabel ? withAnnotationTexts(placementDrawing, [{
    ownerId: 15, content: 'Distant label', alignment: 'left', x: 100, y: 3, height: 0.15, dirX: 1, dirY: 0,
  }]) : placementDrawing;
  const { handleExportPDF } = useDrawingExport({
    drawing,
    placementDrawing,
    displayOptions: {
      showHiddenLines: true,
      scale: 50,
      showScanSection: false,
      scanSectionOpacity: 0,
      scanSectionIncludeInExport: false,
    },
    sectionPlane: { axis: 'down', position: 50, flipped: false },
    activePresetId: null,
    entityColorMap: new Map(),
    overridesEnabled: false,
    overrideEngine: new GraphicOverrideEngine(),
    measure2DResults: [],
    polygonArea2DResults: [],
    textAnnotations2D: [],
    cloudAnnotations2D: [],
    // The sheet object is handed to BOTH cases on purpose: the only
    // difference between them is the toggle, so a branch that ignored
    // `sheetEnabled` and keyed off `activeSheet` alone could not pass both.
    sheetEnabled,
    activeSheet,
    dxfUnderlays: [],
    ifcDataStore: null,
    coordinateInfo: undefined,
    scanSection: { points: [] },
  });
  onReady(handleExportPDF);
  return null;
}

/**
 * Run the real `handleExportPDF` and return the PDF it actually produced, as
 * latin1 text (jsPDF writes these objects uncompressed).
 *
 * The observation is the FILE, not a spy on jsPDF's internals: `downloadFile`
 * ends at `URL.createObjectURL(blob)`, so intercepting that yields the exact
 * bytes the user would have saved. A jsPDF spy is not an option in any case —
 * `lines` and `output` are per-instance own properties installed by the
 * constructor, not entries on `jsPDF.API` (verified directly), so there is
 * nothing shared to patch. The sheet path also creates an object URL for its
 * intermediate blobs, hence the `application/pdf` filter.
 */
async function exportPdf(sheetEnabled: boolean, failDownload = false, distantLabel = false): Promise<string> {
  useActivityJournal.setState({ jobs: [] });
  // svg2pdf's Node entry looks for its jsPDF dependency on the DOM window.
  const pdfWindow = window as Window & { jspdf?: typeof jspdf };
  const priorJspdf = pdfWindow.jspdf;
  pdfWindow.jspdf = jspdf;
  const container = document.createElement('div');
  document.body.appendChild(container);
  let root: Root | null = null;
  let exportFn: ((scaleFactor?: number) => void) | null = null;

  const originalCreate = URL.createObjectURL;
  let resolvePdf!: (blob: Blob) => void;
  const pdfBlob = new Promise<Blob>((resolve) => {
    resolvePdf = resolve;
  });
  URL.createObjectURL = function (obj: Blob | MediaSource): string {
    if (obj instanceof Blob && obj.type === 'application/pdf') {
      if (failDownload) throw new Error('PDF download refused #7100');
      resolvePdf(obj);
    }
    return originalCreate.call(URL, obj);
  };

  try {
    await act(async () => {
      root = createRoot(container);
      root.render(
        <Harness
          sheetEnabled={sheetEnabled}
          distantLabel={distantLabel}
          activeSheet={buildSheet()}
          onReady={(fn) => {
            exportFn = fn;
          }}
        />,
      );
    });
    let blob: Blob | null = null;
    await act(async () => {
      exportFn!();
      const running = useActivityJournal.getState().jobs;
      assert.equal(running.length, 1, '#7100 native PDF export starts one visible job');
      assert.equal(running[0].outcome, 'running');
      assert.equal(running[0].kind, 'export');
      assert.equal(running[0].panel, 'drawing');
      assert.equal(activityCanceller(running[0].id), null, 'PDF writers have no abort contract');
      if (!failDownload) blob = await pdfBlob;
      const deadline = Date.now() + 5000;
      while (useActivityJournal.getState().jobs[0].outcome === 'running' && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      const finished = useActivityJournal.getState().jobs;
      assert.equal(finished.length, 1);
      assert.equal(finished[0].outcome, failDownload ? 'failed' : 'completed', '#7100 outcome comes from the native writer');
      assert.ok(finished[0].finishedAt);
      if (failDownload) assert.equal(finished[0].detail, 'PDF download refused #7100');
    });
    if (failDownload) return '';
    return pdfPlainText(new Uint8Array(await (blob as unknown as Blob).arrayBuffer()));
  } finally {
    URL.createObjectURL = originalCreate;
    pdfWindow.jspdf = priorJspdf;
    if (root) await act(async () => { (root as Root).unmount(); });
    container.remove();
  }
}

/** jsPDF writes an embedded bitmap as an XObject whose dictionary carries
 *  `/Subtype /Image`; a purely vector document has no such object. Probed
 *  against jsPDF 4.2 both ways — `/XObject` alone appears in both and is
 *  NOT a discriminator. */
const EMBEDDED_IMAGE = '/Subtype /Image';

/** A stroked path in an uncompressed jsPDF content stream: a moveto, a
 *  lineto, and the stroke operator, each on its own line. */
const STROKED_PATH = /\d\.? m\n[-\d. ]+ l\nS\n/;

describe('handleExportPDF — which PDFs are vector and which are raster', () => {
  for (const sheet of [false, true]) {
    it(`#7100 records native ${sheet ? 'sheet' : 'vector'} PDF download failure`, async () => {
      await exportPdf(sheet, true);
    });
  }
  it('is TRUE VECTOR in sheet mode too — frame, title block and drawing as paths and text', async () => {
    const text = await exportPdf(true);
    assert.ok(
      STROKED_PATH.test(text),
      'the sheet PDF must stroke the frame and drawing as vector paths',
    );
    assert.ok(
      !text.includes(EMBEDDED_IMAGE),
      'the sheet PDF must embed no bitmap; a page-sized PNG would look identical at 100% and only show under a loupe or a plotter',
    );
    assert.ok(/\) Tj/.test(text), 'the title block and frame labels are real text operators');
  });

  it('stays TRUE VECTOR for the non-sheet "as displayed" / scaled PDF (#2042)', async () => {
    const text = await exportPdf(false);
    assert.ok(
      STROKED_PATH.test(text),
      'the non-sheet PDF must stroke the drawing geometry as vector paths',
    );
    assert.ok(
      !text.includes(EMBEDDED_IMAGE),
      'the non-sheet PDF must embed no bitmap — it is the only resolution-independent PDF of the DRAWING the viewer emits, and routing it through the sheet raster helper would look identical at 100% zoom and only show up under a loupe',
    );
  });

  it('keeps the direct PDF page and cut placement when an undrawn annotation is distant (#12771)', async () => {
    const original = await exportPdf(false);
    const annotated = await exportPdf(false, false, true);
    const pageSize = /\/MediaBox\s*\[[^\]]+\]/;
    const originalPage = original.match(pageSize)?.[0];
    const originalPath = original.match(STROKED_PATH)?.[0];
    assert.ok(originalPage && originalPath);
    assert.equal(annotated.match(pageSize)?.[0], originalPage);
    assert.equal(annotated.match(STROKED_PATH)?.[0], originalPath);
    assert.ok(!annotated.includes('Distant label'));
  });
});

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A Drawing Sheet PDF is vector: the drawing's lines and polygons are path
 * operators at print-millimetre widths and the title block is real text, not
 * one PNG over the page. Until now `createPdfArtifact` rasterized the sheet SVG
 * at 300 dpi (#3080 recorded the trade-off); this file drives the real hook and
 * reads the finished PDF's operators back.
 *
 * Read the raw PDF text rather than a mocked jsPDF: the claim is about what a
 * reader of the file sees, and a spy on `addImage` can only prove a call did
 * not happen.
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
import { PDF_HELVETICA_CAP_HEIGHT_EM } from '@/lib/export/pdf-text-placement';
import useDrawingExport, { type UseDrawingExportResult } from './useDrawingExport.js';

// A production-only revert removes newly added modules; keep the test file loadable in that state.
function missingProductionModule(error: unknown): null {
  if (error && typeof error === 'object' && 'code' in error
    && (error.code === 'ERR_MODULE_NOT_FOUND' || error.code === 'MODULE_NOT_FOUND')) return null;
  throw error;
}
const vectorSheetWriter = await import('@/lib/export/sheet-pdf-vector.js').catch(missingProductionModule);

const ROOM = 'Sală de ședințe – Etaj 2';
// ă ș ț are outside WinAnsi and keep their base letter; the en dash is WinAnsi (0x96).
const ROOM_PRINTED = 'Sala de sedinte \x96 Etaj 2';

const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const TINY_AVIF = 'data:image/avif;base64,AAAAHGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZg==';

function buildSheet(withLogo: boolean | string = false): DrawingSheet {
  const paper = PAPER_SIZE_REGISTRY.A3_LANDSCAPE;
  const frame = { style: 'professional' as const, ...FRAME_PRESETS.professional };
  const titleBlock = {
    ...TITLE_BLOCK_PRESETS.standard,
    // Typed by the user (`manual`, as `updateTitleBlockField` sets it), so the drawing's auto title does not replace it.
    fields: DEFAULT_TITLE_BLOCK_FIELDS.map((f) => (f.id === 'drawing-title' ? { ...f, value: ROOM, manual: true } : { ...f })),
    logo: withLogo ? { source: typeof withLogo === 'string' ? withLogo : TINY_PNG, widthMm: 12, heightMm: 12, position: 'top-left' as const } : null,
  };
  const scale = { name: '1:100', factor: 100, useCase: 'test' };
  const viewportBounds = calculateViewportBounds(paper, frame, titleBlock);
  return {
    id: 'sheet-vector', name: 'Sheet 1:100', paper, frame, titleBlock,
    scaleBar: { ...DEFAULT_SCALE_BAR, totalLengthM: calculateOptimalScaleBarLength(100, viewportBounds.width * 0.3) },
    scale, northArrow: { ...DEFAULT_NORTH_ARROW }, viewportBounds, revisions: [],
  };
}

/** One 4 m wall line and one 4 m x 0.3 m cut polygon. */
function buildDrawing(): Drawing2D {
  return {
    config: { plane: { axis: 'y', position: 0, flipped: false }, projectionDepth: 10, includeHiddenLines: true, creaseAngle: 30, scale: 100 },
    lines: [{ line: { start: { x: 0, y: 0 }, end: { x: 4, y: 0 } }, category: 'projection', visibility: 'visible', entityId: 1, ifcType: 'IfcWall', modelIndex: 0, depth: 0 }],
    cutPolygons: [{
      polygon: { outer: [{ x: 0, y: 1 }, { x: 4, y: 1 }, { x: 4, y: 1.3 }, { x: 0, y: 1.3 }], holes: [] },
      ifcType: 'IfcWall', entityId: 2, modelIndex: 0, isCut: true,
    }],
    projectionPolygons: [],
    bounds: { min: { x: 0, y: 0 }, max: { x: 4, y: 1.3 } },
    stats: { cutLineCount: 0, projectionLineCount: 1, hiddenLineCount: 0, silhouetteLineCount: 0, polygonCount: 1, totalTriangles: 0, processingTimeMs: 0 },
  };
}

function Harness({ sheet, onReady }: { sheet: DrawingSheet; onReady: (e: UseDrawingExportResult) => void }): null {
  onReady(useDrawingExport({
    drawing: buildDrawing(),
    displayOptions: { showHiddenLines: true, scale: 100, showScanSection: false, scanSectionOpacity: 0, scanSectionIncludeInExport: false },
    sectionPlane: { axis: 'front', position: 50, flipped: false },
    activePresetId: null, entityColorMap: new Map(), overridesEnabled: false, overrideEngine: new GraphicOverrideEngine(),
    measure2DResults: [], polygonArea2DResults: [], textAnnotations2D: [], cloudAnnotations2D: [],
    sheetEnabled: true, activeSheet: sheet, dxfUnderlays: [], ifcDataStore: null, coordinateInfo: undefined,
    scanSection: { points: [] }, isPinned: false, cachedSheetTransformRef: { current: null },
  }));
  return null;
}

/** The sheet PDF as raw text, exported through the real hook. */
async function exportSheetPdf(sheet: DrawingSheet, capture?: { svg: string; warnings?: string[] }): Promise<string> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  let root: Root | null = null;
  let exporter: UseDrawingExportResult | null = null;
  // svg2pdf's Node entry looks for its jsPDF dependency on the DOM window.
  const pdfWindow = window as Window & { jspdf?: typeof jspdf };
  const prior = pdfWindow.jspdf;
  pdfWindow.jspdf = jspdf;
  const parse = DOMParser.prototype.parseFromString;
  DOMParser.prototype.parseFromString = function (this: DOMParser, text: string, type: DOMParserSupportedType) {
    if (capture && type === 'image/svg+xml') capture.svg = text;
    return parse.call(this, text, type);
  };
  try {
    await act(async () => {
      root = createRoot(container);
      root.render(<Harness sheet={sheet} onReady={(e) => { exporter = e; }} />);
    });
    let raw = '';
    await act(async () => {
      const artifact = await exporter!.createPdfArtifact();
      raw = pdfPlainText(new Uint8Array(await artifact.blob.arrayBuffer()));
      if (capture) capture.warnings = artifact.warnings;
    });
    return raw;
  } finally {
    DOMParser.prototype.parseFromString = parse;
    pdfWindow.jspdf = prior;
    if (root) await act(async () => { (root as Root).unmount(); });
    container.remove();
  }
}

/** The string operands of every Tj, escapes undone. */
function shownText(raw: string): string[] {
  return [...raw.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map((m) => m[1].replace(/\\(.)/g, '$1'));
}

/**
 * Every plain `x y m` / `x y l` / `S` stroke of the page, with the line width and
 * the length it has ON PAPER: the `w` operand and the segment are multiplied by the
 * product of the `cm` scales in force, then converted from points to millimetres.
 * That is what a plotter prints, whatever matrices the writer nested the path in.
 */
function effectiveStrokes(raw: string): Array<{ widthMm: number; lengthMm: number }> {
  const ptToMm = 25.4 / 72;
  const out: Array<{ widthMm: number; lengthMm: number }> = [];
  const stack: Array<{ scale: number; width: number }> = [];
  let state = { scale: 1, width: 1 };
  let from: [number, number] | null = null;
  let to: [number, number] | null = null;
  let segments = 0; // a plain line is one moveto and one lineto, not a polygon outline
  for (const line of raw.split('\n')) {
    const op = line.trim();
    if (op === 'q') stack.push({ ...state });
    else if (op === 'Q') state = stack.pop() ?? state;
    else if (op.endsWith(' cm')) state = { ...state, scale: state.scale * Math.hypot(...op.split(' ').slice(0, 2).map(Number)) };
    else if (op.endsWith(' w')) state = { ...state, width: Number(op.split(' ')[0]) };
    else if (op.endsWith(' m')) { const [x, y] = op.split(' ').map(Number); from = [x, y]; to = null; segments = 0; }
    else if (op.endsWith(' l')) { const [x, y] = op.split(' ').map(Number); to = [x, y]; segments++; }
    else if (op === 'h') segments = 99;
    else if (op === 'S' && from && to && segments === 1) {
      out.push({ widthMm: state.width * state.scale * ptToMm, lengthMm: Math.hypot(to[0] - from[0], to[1] - from[1]) * state.scale * ptToMm });
    }
  }
  return out;
}

/**
 * Every closed path the page FILLS (`f`, `f*`, `B`, `B*`, `b`, `b*`), with its extent
 * ON PAPER in millimetres (the `cm` scales in force applied, as in `effectiveStrokes`).
 * An outline-only polygon ends in `S`, and a page-background rectangle has a different
 * extent, so neither can stand in for a drawing's cut fill.
 */
function filledPolygons(raw: string): Array<{ op: string; widthMm: number; heightMm: number }> {
  const ptToMm = 25.4 / 72;
  const out: Array<{ op: string; widthMm: number; heightMm: number }> = [];
  const stack: number[] = [];
  let scale = 1;
  let points: Array<[number, number]> = [];
  let closed = false;
  for (const line of raw.split('\n')) {
    const op = line.trim();
    if (op === 'q') stack.push(scale);
    else if (op === 'Q') scale = stack.pop() ?? scale;
    else if (op.endsWith(' cm')) scale *= Math.hypot(...op.split(' ').slice(0, 2).map(Number));
    else if (op.endsWith(' m')) { const [x, y] = op.split(' ').map(Number); points = [[x, y]]; closed = false; }
    else if (op.endsWith(' l')) { const [x, y] = op.split(' ').map(Number); points.push([x, y]); }
    else if (op === 'h') closed = true;
    else if (/^(f|f\*|F|B|B\*|b|b\*)$/.test(op)) {
      if (closed && points.length >= 3) {
        const xs = points.map((p) => p[0]);
        const ys = points.map((p) => p[1]);
        out.push({ op, widthMm: (Math.max(...xs) - Math.min(...xs)) * scale * ptToMm, heightMm: (Math.max(...ys) - Math.min(...ys)) * scale * ptToMm });
      }
      points = []; closed = false;
    } else if (/^(S|s|n)$/.test(op)) { points = []; closed = false; }
  }
  return out;
}

/**
 * Where each `Tj` starts ON PAPER, in millimetres from the top-left corner: the
 * `Tm` origin carried through every `cm` in force, then PDF points (y up) to
 * paper millimetres (y down).
 */
function textOrigins(raw: string, pageHeightMm: number): Array<{ text: string; xMm: number; yMm: number }> {
  type Affine = [number, number, number, number, number, number];
  // PDF row-vector order: `m cm` makes the new CTM m x CTM, i.e. apply m first.
  const then = (m: Affine, c: Affine): Affine => [
    m[0] * c[0] + m[1] * c[2], m[0] * c[1] + m[1] * c[3],
    m[2] * c[0] + m[3] * c[2], m[2] * c[1] + m[3] * c[3],
    m[4] * c[0] + m[5] * c[2] + c[4], m[4] * c[1] + m[5] * c[3] + c[5],
  ];
  const ptToMm = 25.4 / 72;
  const out: Array<{ text: string; xMm: number; yMm: number }> = [];
  const stack: Affine[] = [];
  let ctm: Affine = [1, 0, 0, 1, 0, 0];
  let tm: Affine = [1, 0, 0, 1, 0, 0];
  for (const line of raw.split('\n')) {
    const op = line.trim();
    if (op === 'q') stack.push(ctm);
    else if (op === 'Q') ctm = stack.pop() ?? ctm;
    else if (/ (cm|Tm)$/.test(op)) {
      const m = op.split(' ').slice(0, 6).map(Number) as Affine;
      if (op.endsWith('cm')) ctm = then(m, ctm); else tm = m;
    } else {
      const shown = /^\(((?:\\.|[^\\)])*)\) Tj$/.exec(op);
      if (!shown) continue;
      const at = then(tm, ctm);
      out.push({ text: shown[1].replace(/\\(.)/g, '$1'), xMm: at[4] * ptToMm, yMm: pageHeightMm - at[5] * ptToMm });
    }
  }
  return out;
}

describe('Drawing Sheet PDF is vector, not a raster', () => {
  // svg2pdf reads only `alignment-baseline`, so text the sheet SVG centres with
  // `dominant-baseline="middle"` printed on its alphabetic baseline, half a cap
  // height too low (#13076). Centred, a capital or digit has its middle on the anchor.
  it('centres the frame grid letters and numbers on their zone, as the SVG does (#13076)', async () => {
    const sheet = buildSheet();
    const capture = { svg: '' };
    const raw = await exportSheetPdf(sheet, capture);
    const zones = capture.svg.match(/<g id="zone-references">[\s\S]*?<\/g>/)?.[0] ?? '';
    const labels = [...zones.matchAll(/<text x="([\d.-]+)" y="([\d.-]+)"[^>]* font-size="([\d.]+)"[^>]*dominant-baseline="middle"[^>]*>([^<]+)<\/text>/g)]
      .map(([, x, y, size, text]) => ({ text, x: Number(x), y: Number(y), size: Number(size) }));
    assert.equal(labels.length, 2 * (8 + 6), 'top/bottom letters and left/right numbers of the professional frame');
    const origins = textOrigins(raw, sheet.paper.heightMm);
    for (const label of labels) {
      const printed = origins
        .filter((o) => o.text === label.text && Math.abs(o.xMm - label.x) < label.size)
        .sort((a, b) => Math.abs(a.yMm - label.y) - Math.abs(b.yMm - label.y))[0];
      assert.ok(printed, `zone label ${label.text} at (${label.x}, ${label.y}) is printed`);
      const capCentreMm = printed.yMm - (PDF_HELVETICA_CAP_HEIGHT_EM / 2) * label.size;
      assert.ok(Math.abs(capCentreMm - label.y) < 0.1,
        `zone label ${label.text}: glyph centre ${capCentreMm.toFixed(3)} mm, zone centre ${label.y} mm (baseline ${printed.yMm.toFixed(3)} mm)`);
    }
  });

  // Pins jsPDF 4.2's own baseline shifts (0.35 / 0.85 / -0.15 em) on purpose: the
  // zone-label test above holds the visual invariant, this one the plumbing.
  it('moves the baseline along the text\'s own axis for rotated dimension text and DXF edge alignments (#13076)', async () => {
    assert.ok(vectorSheetWriter, 'drawSheetSvgAsVector must be available');
    const text = (attrs: string, label: string) =>
      `<text x="50" y="50" font-family="Arial, sans-serif" font-size="10" text-anchor="start" ${attrs}>${label}</text>`;
    const sheetSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">` +
      text('dominant-baseline="central" transform="rotate(90 50 50)"', 'R') +
      text('dominant-baseline="text-before-edge"', 'T') +
      text('dominant-baseline="text-after-edge"', 'B') +
      text('', 'N') +
      text('style="font-weight: bold; dominant-baseline: central"', 'S') +
      `<g dominant-baseline="middle">${text('dominant-baseline="alphabetic"', 'Z')}</g>` +
      text('style="dominant-baseline: middle; dominant-baseline: alphabetic"', 'L') +
      text('style="dominant-baseline: middle !important; dominant-baseline: alphabetic"', 'I') +
      `</svg>`;
    const pdfWindow = window as Window & { jspdf?: typeof jspdf };
    const prior = pdfWindow.jspdf;
    pdfWindow.jspdf = jspdf;
    try {
      const doc = new jspdf.jsPDF({ compress: true, unit: 'mm', format: [100, 100] });
      await vectorSheetWriter.drawSheetSvgAsVector(doc, sheetSvg, 100, 100);
      const at = Object.fromEntries(textOrigins(pdfPlainText(new Uint8Array(doc.output('arraybuffer'))), 100)
        .map((o) => [o.text, [+o.xMm.toFixed(3), +o.yMm.toFixed(3)]]));
      // Rotated 90 degrees, the text's own "down" is the page's -x.
      assert.deepEqual(at.R, [46.5, 50], 'central: 0.35 em along the rotated text axis');
      assert.deepEqual(at.T, [50, 58.5], 'text-before-edge: the baseline 0.85 em below the anchor');
      assert.deepEqual(at.B, [50, 48.5], 'text-after-edge: the baseline 0.15 em above the anchor');
      assert.deepEqual(at.N, [50, 50], 'no dominant-baseline: the alphabetic baseline on the anchor');
      assert.deepEqual(at.S, [50, 53.5], 'dominant-baseline set in a style attribute');
      assert.deepEqual(at.Z, [50, 50], 'a child resetting to alphabetic inside a centred group');
      assert.deepEqual(at.L, [50, 50], 'the last inline declaration wins: alphabetic');
      assert.deepEqual(at.I, [50, 53.5], 'an !important inline declaration beats a later one');
    } finally {
      pdfWindow.jspdf = prior;
    }
  });

  it('embeds no image and draws the drawing as path operators', async () => {
    const raw = await exportSheetPdf(buildSheet());
    assert.ok(!/\/Subtype\s*\/Image/.test(raw), 'no image XObject: a raster sheet would be exactly one');
    // A stroked line is `x y m x y l S`; the cut polygon is a closed, filled path.
    assert.ok(/[\d.]+ [\d.]+ m\s+[\d.]+ [\d.]+ l\s+S/.test(raw), 'a stroked line segment');
    // The 4 m x 0.3 m cut polygon at 1:100 is a 40 x 3 mm region PAINTED with a fill operator; its
    // outline alone (a closed path ending in S) or the page background would not satisfy this.
    const filled = filledPolygons(raw);
    assert.ok(filled.some((f) => Math.abs(f.widthMm - 40) < 0.01 && Math.abs(f.heightMm - 3) < 0.01),
      `a filled 40 x 3 mm cut polygon, got ${JSON.stringify(filled.map((f) => [f.op, +f.widthMm.toFixed(2), +f.heightMm.toFixed(2)]))}`);
  });

  it('prints strokes in print millimetres: the stated width, and a 4 m line 40 mm long at 1:100', async () => {
    const capture = { svg: '' };
    const raw = await exportSheetPdf(buildSheet(), capture);
    // The sheet SVG's user unit is the paper millimetre; whatever line weight
    // it states for the projection line (the sheet scales nominal weights) is
    // what the PDF must print, so this does not pin a weight factor.
    const stated = capture.svg.match(/<line [^>]*stroke-width="([\d.]+)"/);
    assert.ok(stated, 'the sheet SVG has a stroked line');
    const strokes = effectiveStrokes(raw);
    assert.ok(strokes.some((s) => Math.abs(s.widthMm - Number(stated[1])) < 1e-6),
      `a ${stated[1]} mm stroke, got ${[...new Set(strokes.map((s) => s.widthMm.toFixed(4)))].join(', ')}`);
    assert.ok(strokes.some((s) => Math.abs(s.lengthMm - 40) < 0.01),
      `a 40 mm line (4 m at 1:100), got ${[...new Set(strokes.map((s) => s.lengthMm.toFixed(2)))].join(', ')}`);
  });

  it('prints the title block as real text, with Romanian letters kept readable (#11449)', async () => {
    const raw = await exportSheetPdf(buildSheet());
    assert.ok(shownText(raw).includes(ROOM_PRINTED), `a Tj of the title block field, got ${JSON.stringify(shownText(raw).slice(0, 12))}`);
    assert.ok(!raw.includes('\u0000'), 'no NUL-interleaved (two-byte) text');
  });

  it('keeps a logo as the one embedded image while everything else stays vector', async () => {
    const raw = await exportSheetPdf(buildSheet(true));
    assert.equal((raw.match(/\/Subtype\s*\/Image/g) ?? []).length, 1, 'only the logo is an image');
    assert.ok(/[\d.]+ [\d.]+ m\s+[\d.]+ [\d.]+ l\s+S/.test(raw), 'the drawing is still stroked as paths');
  });

  it('prints the text of an SVG logo as WinAnsi-safe text too, as the title block is', async () => {
    const logo = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="12" viewBox="0 0 40 12"><text x="1" y="8" font-size="6">\u0218tefan</text></svg>';
    const encoded = `data:image/svg+xml;base64,${Buffer.from(logo, 'utf8').toString('base64')}`;
    const raw = await exportSheetPdf(buildSheet(encoded));
    const shown = shownText(raw);
    assert.ok(shown.includes('Stefan'), `the logo text printed in its base-letter form, got ${JSON.stringify(shown.slice(0, 16))}`);
    assert.ok(!raw.includes('\u0000'), 'no NUL-interleaved (two-byte) text');
  });

  it('keeps a non-ASCII character of an SVG logo intact (a base64 payload would be read as Latin-1)', async () => {
    const logo = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="12" viewBox="0 0 40 12"><text x="1" y="8" font-size="6">Plan \u2013 Nord</text></svg>';
    const encoded = `data:image/svg+xml;base64,${Buffer.from(logo, 'utf8').toString('base64')}`;
    const shown = shownText(await exportSheetPdf(buildSheet(encoded)));
    assert.ok(shown.includes('Plan \x96 Nord'), `the en dash printed as one WinAnsi byte, got ${JSON.stringify(shown.slice(0, 16))}`);
  });

  it('says so when a logo format cannot be embedded, and still delivers the vector sheet', async () => {
    const capture = { svg: '', warnings: [] as string[] };
    const raw = await exportSheetPdf(buildSheet(TINY_AVIF), capture);
    assert.ok(capture.warnings?.some((w) => /could not be embedded/.test(w)), `a notice about the dropped logo, got ${JSON.stringify(capture.warnings)}`);
    assert.ok(!capture.warnings?.some((w) => /rasterized/.test(w)), 'the sheet stayed vector');
    assert.ok(/[\d.]+ [\d.]+ m\s+[\d.]+ [\d.]+ l\s+S/.test(raw), 'the drawing is still stroked as paths');
  });

  it('gives no notice when the logo embeds', async () => {
    const capture = { svg: '', warnings: [] as string[] };
    await exportSheetPdf(buildSheet(true), capture);
    assert.ok(!capture.warnings?.some((w) => /could not be embedded/.test(w)), `got ${JSON.stringify(capture.warnings)}`);
  });

  it('does not let a PNG nested inside an SVG image cancel out a missing AVIF image on the same sheet', async () => {
    assert.ok(vectorSheetWriter, 'drawSheetSvgAsVector must be available');
    const svgWithNestedPng = `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 12 12"><image href="${TINY_PNG}" x="0" y="0" width="12" height="12"/></svg>`;
    const svgLogoHref = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgWithNestedPng)}`;
    const sheetSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">` +
      `<image href="${svgLogoHref}" x="5" y="5" width="12" height="12"/>` +
      `<image href="${TINY_AVIF}" x="25" y="5" width="12" height="12"/>` +
      `</svg>`;
    const pdfWindow = window as Window & { jspdf?: typeof jspdf };
    const prior = pdfWindow.jspdf;
    pdfWindow.jspdf = jspdf;
    try {
      const doc = new jspdf.jsPDF({ compress: true, unit: 'mm', format: [100, 100] });
      const notices = await vectorSheetWriter.drawSheetSvgAsVector(doc, sheetSvg, 100, 100);
      assert.ok(notices.some((w) => w.startsWith('An image on the sheet')), `expected 1 missing image notice, got ${JSON.stringify(notices)}`);
      const raw = pdfPlainText(new Uint8Array(doc.output('arraybuffer')));
      assert.equal((raw.match(/\/Subtype\s*\/Image/g) ?? []).length, 1, 'the nested PNG still embedded');
    } finally {
      pdfWindow.jspdf = prior;
    }
  });

  it('does not let a nested PNG referenced multiple times via <use> cancel out a missing AVIF image', async () => {
    assert.ok(vectorSheetWriter, 'drawSheetSvgAsVector must be available');
    const svgWithUsedPng = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="12" viewBox="0 0 24 12">` +
      `<defs><image id="p" href="${TINY_PNG}" width="10" height="10"/></defs>` +
      `<use href="#p" x="0" y="0"/><use href="#p" x="12" y="0"/>` +
      `</svg>`;
    const svgLogoHref = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgWithUsedPng)}`;
    const sheetSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">` +
      `<image href="${svgLogoHref}" x="5" y="5" width="24" height="12"/>` +
      `<image href="${TINY_AVIF}" x="35" y="5" width="12" height="12"/>` +
      `</svg>`;
    const pdfWindow = window as Window & { jspdf?: typeof jspdf };
    const prior = pdfWindow.jspdf;
    pdfWindow.jspdf = jspdf;
    try {
      const doc = new jspdf.jsPDF({ compress: true, unit: 'mm', format: [100, 100] });
      const notices = await vectorSheetWriter.drawSheetSvgAsVector(doc, sheetSvg, 100, 100);
      assert.ok(notices.some((w) => w.startsWith('An image on the sheet')), `expected 1 missing image notice, got ${JSON.stringify(notices)}`);
    } finally {
      pdfWindow.jspdf = prior;
    }
  });

  it('reports an unsupported raster nested inside an SVG logo and stays quiet when a nested PNG embeds', async () => {
    const okLogo = `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 12 12"><image href="${TINY_PNG}" x="0" y="0" width="12" height="12"/></svg>`;
    const okCapture = { svg: '', warnings: [] as string[] };
    await exportSheetPdf(buildSheet(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(okLogo)}`), okCapture);
    assert.ok(!okCapture.warnings?.some((w) => /could not be embedded/.test(w)), `unexpected warning: ${JSON.stringify(okCapture.warnings)}`);

    const mixedLogo = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="12" viewBox="0 0 24 12">` +
      `<image href="${TINY_PNG}" x="0" y="0" width="10" height="10"/>` +
      `<image href="${TINY_AVIF}" x="12" y="0" width="10" height="10"/>` +
      `</svg>`;
    const mixedCapture = { svg: '', warnings: [] as string[] };
    await exportSheetPdf(buildSheet(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(mixedLogo)}`), mixedCapture);
    assert.ok(mixedCapture.warnings?.some((w) => w.startsWith('An image on the sheet')), `expected missing notice for nested AVIF, got ${JSON.stringify(mixedCapture.warnings)}`);
  });

  it('keeps the page the sheet\'s own paper size', async () => {
    const sheet = buildSheet();
    const raw = await exportSheetPdf(sheet);
    const box = raw.match(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/);
    assert.ok(box, 'a MediaBox');
    assert.ok(Math.abs(Number(box[1]) * 25.4 / 72 - sheet.paper.widthMm) < 0.1);
    assert.ok(Math.abs(Number(box[2]) * 25.4 / 72 - sheet.paper.heightMm) < 0.1);
  });
});

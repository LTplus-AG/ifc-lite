/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12697: the plain SVG, the sheet SVG and the vector PDF each carried their
 * own pen table, so one drawing line had a different hidden dash (`2 1` /
 * `1 0.5` / `[1, 0.6]` mm) and the viewer ignored `TYPE_LINE_WEIGHTS` (a wall
 * cut printed 0.5 mm here and 0.7 mm in headless export).
 *
 * The observation is the saved file of the REAL `useDrawingExport` hook, not a
 * helper: every writer's output is converted back to print millimetres at its
 * own drawing scale, and the three must agree.
 */

import '@/test/setup-dom.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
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
  exportToSVG,
  type Drawing2D,
  type DrawingLine,
  type DrawingSheet,
} from '@ifc-lite/drawing-2d';
import { useViewerStore } from '@/store';
import { rgbChannels } from '@/lib/color-contrast';
import useDrawingExport from './useDrawingExport.js';

/** ISO 128 hidden dash: the dash `LINE_STYLES.hidden` and the plain SVG already carried. */
const CANONICAL_DASH_MM = [2, 1];
const WALL_CUT_MM = 0.7;
const SLAB_CUT_MM = 0.5;
const HIDDEN_MM = 0.18;
const OCCLUDED_WALL_CUT_MM = 0.7 * 0.7;
const PT_PER_MM = 72 / 25.4;

function line(
  y: number,
  category: DrawingLine['category'],
  ifcType: string,
  visibility: DrawingLine['visibility'] = 'visible',
): DrawingLine {
  return {
    line: { start: { x: 0, y }, end: { x: 4, y } },
    category,
    openSurfaceCut: category === 'cut' ? true : undefined,
    visibility,
    entityId: 1 + y,
    ifcType,
    modelIndex: 0,
    depth: 0,
  };
}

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
      line(0, 'cut', 'IfcWall'),
      line(1, 'cut', 'IfcSlab'),
      line(2, 'hidden', 'IfcWall'),
      line(3, 'cut', 'IfcWall', 'hidden'),
    ],
    cutPolygons: [],
    projectionPolygons: [],
    bounds: { min: { x: 0, y: 0 }, max: { x: 4, y: 3 } },
    stats: {
      cutLineCount: 3,
      projectionLineCount: 0,
      hiddenLineCount: 1,
      silhouetteLineCount: 0,
      polygonCount: 0,
      totalTriangles: 0,
      processingTimeMs: 0,
    },
  };
}

function buildSheet(factor: number): DrawingSheet {
  const paper = PAPER_SIZE_REGISTRY.A3_LANDSCAPE;
  const frame = { style: 'professional' as const, ...FRAME_PRESETS.professional };
  const titleBlock = {
    ...TITLE_BLOCK_PRESETS.standard,
    fields: DEFAULT_TITLE_BLOCK_FIELDS.map((f) => ({ ...f })),
    logo: null,
  };
  const viewportBounds = calculateViewportBounds(paper, frame, titleBlock);
  return {
    id: `sheet-${factor}`,
    name: 'Sheet',
    paper,
    frame,
    titleBlock,
    scaleBar: {
      ...DEFAULT_SCALE_BAR,
      totalLengthM: calculateOptimalScaleBarLength(factor, viewportBounds.width * 0.3),
    },
    scale: { name: `1:${factor}`, factor, useCase: 'test' },
    northArrow: { ...DEFAULT_NORTH_ARROW },
    viewportBounds,
    revisions: [],
  };
}

type Mode = 'svg' | 'sheet-svg' | 'sheet-pdf' | 'pdf';

function Harness({
  mode,
  factor,
  drawing,
  overridesEnabled = false,
  onReady,
}: {
  mode: Mode;
  factor: number;
  drawing: Drawing2D;
  overridesEnabled?: boolean;
  onReady: (fn: () => void) => void;
}): null {
  const isSheet = mode === 'sheet-svg' || mode === 'sheet-pdf';
  const hook = useDrawingExport({
    drawing,
    displayOptions: {
      showHiddenLines: true,
      scale: factor,
      showScanSection: false,
      scanSectionOpacity: 0,
      scanSectionIncludeInExport: false,
    },
    sectionPlane: { axis: 'down', position: 50, flipped: false },
    activePresetId: null,
    entityColorMap: new Map(),
    overridesEnabled,
    overrideEngine: new GraphicOverrideEngine(),
    measure2DResults: [],
    polygonArea2DResults: [],
    textAnnotations2D: [],
    cloudAnnotations2D: [],
    sheetEnabled: isSheet,
    activeSheet: isSheet ? buildSheet(factor) : null,
    dxfUnderlays: [],
    ifcDataStore: null,
    coordinateInfo: undefined,
    scanSection: { points: [] },
  });
  onReady(mode === 'pdf' || mode === 'sheet-pdf' ? () => hook.handleExportPDF(factor) : hook.handleExportSVG);
  return null;
}

/** Run the real export and return the saved file (or sheet-PDF SVG source) as latin1 text. */
async function exportFile(
  mode: Mode,
  factor: number,
  drawing: Drawing2D = buildDrawing(),
  overridesEnabled = false,
): Promise<string> {
  useViewerStore.setState({ models: new Map() });
  const wantType = mode === 'pdf' || mode === 'sheet-pdf' ? 'application/pdf' : 'image/svg+xml';
  // The sheet PDF is written as vector (#12763): read the sheet SVG where svg2pdf parses it.
  const sheetSvg: { value: string | null } = { value: null };
  const originalParse = DOMParser.prototype.parseFromString;
  const pdfWindow = window as Window & { jspdf?: unknown };
  const priorJspdf = pdfWindow.jspdf;
  if (mode === 'sheet-pdf') {
    DOMParser.prototype.parseFromString = function (this: DOMParser, text: string, type: DOMParserSupportedType) {
      if (type === 'image/svg+xml') sheetSvg.value = text;
      return originalParse.call(this, text, type);
    };
    // svg2pdf's Node entry looks for its jsPDF dependency on the DOM window.
    pdfWindow.jspdf = await import('jspdf');
  }
  const container = document.createElement('div');
  document.body.appendChild(container);
  let root: Root | null = null;
  let exportFn: (() => void) | null = null;
  const originalCreate = URL.createObjectURL;
  let resolveBlob!: (b: Blob) => void;
  const saved = new Promise<Blob>((r) => { resolveBlob = r; });
  URL.createObjectURL = function (obj: Blob | MediaSource): string {
    if (obj instanceof Blob && obj.type.startsWith(wantType)) resolveBlob(obj);
    return originalCreate.call(URL, obj);
  };
  try {
    await act(async () => {
      root = createRoot(container);
      root.render(
        <Harness
          mode={mode}
          factor={factor}
          drawing={drawing}
          overridesEnabled={overridesEnabled}
          onReady={(fn) => { exportFn = fn; }}
        />,
      );
    });
    let blob: Blob | null = null;
    await act(async () => {
      exportFn!();
      blob = await saved;
    });
    assert.ok(blob, `expected ${mode} export to emit a Blob`);
    if (mode === 'sheet-pdf') {
      assert.ok(sheetSvg.value, 'expected the vector sheet writer to parse the sheet SVG');
      return sheetSvg.value;
    }
    const bytes = new Uint8Array(await (blob as Blob).arrayBuffer());
    let text = '';
    for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
    return text;
  } finally {
    URL.createObjectURL = originalCreate;
    DOMParser.prototype.parseFromString = originalParse;
    pdfWindow.jspdf = priorJspdf;
    if (root) await act(async () => { (root as Root).unmount(); });
    container.remove();
  }
}

interface Pen { widthMm: number; dashMm: number[]; color?: string }

const nums = (s: string): number[] => s.split(/[\s,]+/).filter(Boolean).map(Number);

/** Pens of [wall cut, slab cut, hidden, occluded wall cut] in print mm, from an SVG's drawing-lines group. */
function svgPens(svg: string, mode: 'svg' | 'sheet-svg' | 'sheet-pdf', factor: number): Pen[] {
  const group = svg.slice(svg.indexOf('<g id="drawing-lines">'));
  const end = group.indexOf('</g>');
  const els = [...group.slice(0, end).matchAll(/<line [^>]*>/g)].map((m) => m[0]);
  assert.equal(els.length, 4, 'wall cut, slab cut, hidden and occluded wall cut are all drawn');
  // The plain SVG is in model metres (mm * factor / 1000); sheet SVG is already paper mm.
  const toMm = mode === 'svg' ? 1000 / factor : 1;
  return els.map((el) => ({
    widthMm: Number(/stroke-width="([^"]+)"/.exec(el)![1]) * toMm,
    dashMm: nums(/stroke-dasharray="([^"]+)"/.exec(el)?.[1] ?? '').map((d) => d * toMm),
    color: /stroke="([^"]+)"/.exec(el)?.[1],
  }));
}

/** Pens of [wall cut, slab cut, hidden] in print mm from headless `exportToSVG`. */
function headlessSvgPens(drawing: Drawing2D, factor: number): Pen[] {
  const svg = exportToSVG(drawing, {
    scale: { name: `1:${factor}`, factor, useCase: 'test' },
    showHiddenLines: true,
  });
  const els = [...svg.matchAll(/<line [\s\S]*?\/>/g)].map((m) => m[0]);
  const byId = new Map<number, Pen>();
  for (const el of els) {
    const id = Number(/data-entity-id="(\d+)"/.exec(el)?.[1]);
    byId.set(id, {
      widthMm: Number(/stroke-width="([^"]+)"/.exec(el)![1]),
      dashMm: nums(/stroke-dasharray="([^"]+)"/.exec(el)?.[1] ?? ''),
      color: /stroke="([^"]+)"/.exec(el)?.[1],
    });
  }
  // Headless export routes `visibility: 'hidden'` lines (entity #4) to `hidden-lines` via `styleCategoryOf` (#12636).
  return [1, 2, 4].map((id) => {
    const pen = byId.get(id);
    assert.ok(pen, `headless SVG contains entity #${id}`);
    return pen;
  });
}

/** 0-1 PDF colour channels to `#rrggbb`. */
const pdfHex = (channels: number[]): string =>
  `#${channels.map((c) => Math.round(c * 255).toString(16).padStart(2, '0')).join('')}`;

/** Pens of the same four lines from the vector PDF's content stream (pt -> mm, stroke colour as hex). */
function pdfPens(pdf: string): Pen[] {
  const pens: Pen[] = [];
  let width = NaN;
  let dash: number[] = [];
  let color: string | undefined;
  for (const row of pdf.split('\n')) {
    const w = /^([\d.]+) w$/.exec(row);
    if (w) width = Number(w[1]) / PT_PER_MM;
    const d = /^\[([\d. ]*)\] 0\.? d$/.exec(row);
    if (d) dash = nums(d[1]).map((v) => v / PT_PER_MM);
    // jsPDF writes an equal-channel stroke colour as grey `g G`, anything else as `r g b RG`.
    const gray = /^([\d.]+) G$/.exec(row);
    if (gray) color = pdfHex([gray[1], gray[1], gray[1]].map(Number));
    const rgb = /^([\d.]+) ([\d.]+) ([\d.]+) RG$/.exec(row);
    if (rgb) color = pdfHex(rgb.slice(1).map(Number));
    if (/^S$/.test(row)) pens.push({ widthMm: width, dashMm: dash, color });
  }
  return pens;
}

const close = (a: number, b: number): boolean => Math.abs(a - b) < 1e-3;

/** `hex` as it reads back from jsPDF, which writes colour channels at 2 decimals (#888888 -> `0.53 G` -> #878787). */
const asJsPdf = (hex: string): string =>
  pdfHex(rgbChannels(hex).map((c) => Math.round(c * 100) / 100));

describe('one pen table across the drawing writers (#12697)', () => {
  for (const factor of [50, 100]) {
    it(`1:${factor}: plain SVG, sheet SVG, sheet PDF, vector PDF and headless SVG agree on hidden dash and per-type weights`, async () => {
      const plain = svgPens(await exportFile('svg', factor), 'svg', factor);
      const sheet = svgPens(await exportFile('sheet-svg', factor), 'sheet-svg', factor);
      const sheetPdf = svgPens(await exportFile('sheet-pdf', factor), 'sheet-pdf', factor);
      const pdf = pdfPens(await exportFile('pdf', factor));
      const headless = headlessSvgPens(buildDrawing(), factor);
      assert.equal(pdf.length, 4, `the PDF strokes all four lines: ${JSON.stringify(pdf)}`);

      for (const [name, pens] of [
        ['plain SVG', plain],
        ['sheet SVG', sheet],
        ['sheet PDF', sheetPdf],
        ['vector PDF', pdf],
        ['headless SVG', headless],
      ] as const) {
        const hiddenDash = pens[2].dashMm;
        assert.ok(
          hiddenDash.length === 2 && close(hiddenDash[0], CANONICAL_DASH_MM[0]) && close(hiddenDash[1], CANONICAL_DASH_MM[1]),
          `${name} hidden dash is ${JSON.stringify(hiddenDash)} mm, want ${JSON.stringify(CANONICAL_DASH_MM)}`,
        );
        assert.deepEqual(pens[0].dashMm, [], `${name}: a cut line is solid`);
        assert.ok(close(pens[0].widthMm, WALL_CUT_MM), `${name} wall cut ${pens[0].widthMm} mm, want ${WALL_CUT_MM}`);
        assert.ok(close(pens[1].widthMm, SLAB_CUT_MM), `${name} slab cut ${pens[1].widthMm} mm, want ${SLAB_CUT_MM}`);
        assert.ok(close(pens[2].widthMm, HIDDEN_MM), `${name} hidden ${pens[2].widthMm} mm, want ${HIDDEN_MM}`);
      }

      // Viewer writers share the occluded-line rule (70% of type weight, dashed, #888888).
      for (const [name, pens] of [['plain SVG', plain], ['sheet SVG', sheet], ['sheet PDF', sheetPdf], ['vector PDF', pdf]] as const) {
        assert.ok(close(pens[3].widthMm, OCCLUDED_WALL_CUT_MM), `${name} occluded wall cut ${pens[3].widthMm} mm`);
        assert.ok(
          pens[3].dashMm.length === 2 && close(pens[3].dashMm[0], CANONICAL_DASH_MM[0]) && close(pens[3].dashMm[1], CANONICAL_DASH_MM[1]),
          `${name} occluded dash is ${JSON.stringify(pens[3].dashMm)} mm`,
        );
      }
      for (const [name, pens, as] of [
        ['plain SVG', plain, String],
        ['sheet SVG', sheet, String],
        ['sheet PDF', sheetPdf, String],
        ['vector PDF', pdf, asJsPdf],
      ] as const) {
        assert.equal(pens[0].color, as('#000000'), `${name} cut colour`);
        assert.equal(pens[2].color, as('#666666'), `${name} hidden category colour`);
        assert.equal(pens[3].color, as('#888888'), `${name} occluded colour`);
      }
    });
  }

  it('keeps every direct-SVG stroke width positive at 2:1, where a 0.09 mm IfcSpace pen is 0.000045 world units (#12697)', async () => {
    const thin: Drawing2D = {
      ...buildDrawing(),
      lines: [line(0, 'projection', 'IfcSpace'), line(1, 'cut', 'IfcWall')],
      cutPolygons: [{
        polygon: { outer: [{ x: 0, y: 2 }, { x: 2, y: 2 }, { x: 2, y: 3 }, { x: 0, y: 3 }], holes: [] },
        entityId: 20,
        ifcType: 'IfcSpace',
        modelIndex: 0,
        isCut: true,
      }],
    };
    const widths = [...(await exportFile('svg', 0.5, thin)).matchAll(/stroke-width="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(widths.length >= 3, `the space outline and both lines are stroked: ${JSON.stringify(widths)}`);
    // 0.09 mm * 0.5 / 1000, written as itself rather than rounded up or down to 4 decimals.
    assert.ok(widths.includes('0.000045'), `the 0.09 mm IfcSpace pen keeps its width: ${JSON.stringify(widths)}`);
    for (const w of widths) {
      assert.ok(Number(w) > 0, `stroke-width="${w}" must stay positive`);
      assert.match(w, /^\d+\.\d+$/, 'plain decimal, no exponent');
    }
  });

  it('gives reconstructed IfcWall vs IfcSlab cut polygons their per-type cut pens (0.7 vs 0.5 mm) in plain SVG, sheet SVG, sheet PDF and vector PDF (#12697)', async () => {
    const polyDrawing: Drawing2D = {
      ...buildDrawing(),
      lines: [],
      cutPolygons: [
        {
          polygon: { outer: [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 0.3 }, { x: 0, y: 0.3 }], holes: [] },
          entityId: 10,
          ifcType: 'IfcWall',
          modelIndex: 0,
          isCut: true,
        },
        {
          polygon: { outer: [{ x: 2.5, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 0.3 }, { x: 2.5, y: 0.3 }], holes: [] },
          entityId: 11,
          ifcType: 'IfcSlab',
          modelIndex: 0,
          isCut: true,
        },
      ],
      bounds: { min: { x: 0, y: 0 }, max: { x: 4, y: 0.3 } },
    };
    const svgOutlineWidthsMm = (svg: string, mode: 'svg' | 'sheet-svg' | 'sheet-pdf', factor: number): number[] => {
      const group = svg.slice(svg.indexOf('<g id="polygon-outlines">'));
      const end = group.indexOf('</g>');
      const toMm = mode === 'svg' ? 1000 / factor : 1;
      return [...group.slice(0, end).matchAll(/stroke-width="([^"]+)"/g)].map((m) => Number(m[1]) * toMm);
    };

    for (const overridesEnabled of [false, true]) {
      const plain = svgOutlineWidthsMm(await exportFile('svg', 100, polyDrawing, overridesEnabled), 'svg', 100);
      const sheet = svgOutlineWidthsMm(await exportFile('sheet-svg', 100, polyDrawing, overridesEnabled), 'sheet-svg', 100);
      const sheetPdf = svgOutlineWidthsMm(await exportFile('sheet-pdf', 100, polyDrawing, overridesEnabled), 'sheet-pdf', 100);
      const pdf = pdfPens(await exportFile('pdf', 100, polyDrawing, overridesEnabled)).map((p) => p.widthMm);
      for (const [name, widths] of [
        ['plain SVG', plain],
        ['sheet SVG', sheet],
        ['sheet PDF', sheetPdf],
        ['vector PDF', pdf],
      ] as const) {
        assert.equal(widths.length, 2, `${name} (overridesEnabled=${overridesEnabled}) strokes both cut polygons: ${JSON.stringify(widths)}`);
        assert.ok(close(widths[0], WALL_CUT_MM), `${name} (overridesEnabled=${overridesEnabled}) IfcWall cut polygon is ${widths[0]} mm, want ${WALL_CUT_MM}`);
        assert.ok(close(widths[1], SLAB_CUT_MM), `${name} (overridesEnabled=${overridesEnabled}) IfcSlab cut polygon is ${widths[1]} mm, want ${SLAB_CUT_MM}`);
      }
    }
  });

  it("strokes cut polygon outlines with round caps in plain and sheet SVG, so a joined outline's open runs meet without a notch", async () => {
    const joined: Drawing2D = {
      ...buildDrawing(),
      lines: [],
      cutPolygons: [{
        polygon: { outer: [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 0.3 }, { x: 0, y: 0.3 }], holes: [] },
        outline: [{ points: [{ x: 2, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0.3 }, { x: 2, y: 0.3 }], closed: false }],
        entityId: 10,
        ifcType: 'IfcWall',
        modelIndex: 0,
        isCut: true,
      }],
      bounds: { min: { x: 0, y: 0 }, max: { x: 2, y: 0.3 } },
    };
    for (const mode of ['svg', 'sheet-svg'] as const) {
      const svg = await exportFile(mode, 100, joined, false);
      const group = svg.slice(svg.indexOf('<g id="polygon-outlines">'));
      const paths = group.slice(0, group.indexOf('</g>')).match(/<path [^>]*>/g) ?? [];
      assert.equal(paths.length, 1, `${mode}: ${JSON.stringify(paths)}`);
      assert.match(paths[0], /stroke-linecap="round"/, mode);
    }
  });
});

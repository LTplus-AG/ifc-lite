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
  type Drawing2D,
  type DrawingLine,
  type DrawingSheet,
} from '@ifc-lite/drawing-2d';
import { useViewerStore } from '@/store';
import useDrawingExport from './useDrawingExport.js';

/** ISO 128 hidden dash: the dash `LINE_STYLES.hidden` and the plain SVG already carried. */
const CANONICAL_DASH_MM = [2, 1];
const WALL_CUT_MM = 0.7;
const SLAB_CUT_MM = 0.5;
const PT_PER_MM = 72 / 25.4;

function line(y: number, category: DrawingLine['category'], ifcType: string): DrawingLine {
  return {
    line: { start: { x: 0, y }, end: { x: 4, y } },
    category,
    openSurfaceCut: category === 'cut' ? true : undefined,
    visibility: 'visible',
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
    lines: [line(0, 'cut', 'IfcWall'), line(1, 'cut', 'IfcSlab'), line(2, 'hidden', 'IfcWall')],
    cutPolygons: [],
    projectionPolygons: [],
    bounds: { min: { x: 0, y: 0 }, max: { x: 4, y: 2 } },
    stats: {
      cutLineCount: 2,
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

type Mode = 'svg' | 'sheet-svg' | 'pdf';

function Harness({ mode, factor, onReady }: { mode: Mode; factor: number; onReady: (fn: () => void) => void }): null {
  const hook = useDrawingExport({
    drawing: buildDrawing(),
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
    overridesEnabled: false,
    overrideEngine: new GraphicOverrideEngine(),
    measure2DResults: [],
    polygonArea2DResults: [],
    textAnnotations2D: [],
    cloudAnnotations2D: [],
    sheetEnabled: mode === 'sheet-svg',
    activeSheet: mode === 'sheet-svg' ? buildSheet(factor) : null,
    dxfUnderlays: [],
    ifcDataStore: null,
    coordinateInfo: undefined,
    scanSection: { points: [] },
  });
  onReady(mode === 'pdf' ? () => hook.handleExportPDF(factor) : hook.handleExportSVG);
  return null;
}

/** Run the real export and return the saved file as latin1 text. */
async function exportFile(mode: Mode, factor: number): Promise<string> {
  useViewerStore.setState({ models: new Map() });
  const type = mode === 'pdf' ? 'application/pdf' : 'image/svg+xml';
  const container = document.createElement('div');
  document.body.appendChild(container);
  let root: Root | null = null;
  let exportFn: (() => void) | null = null;
  const originalCreate = URL.createObjectURL;
  let resolveBlob!: (b: Blob) => void;
  const saved = new Promise<Blob>((r) => { resolveBlob = r; });
  URL.createObjectURL = function (obj: Blob | MediaSource): string {
    if (obj instanceof Blob && obj.type === type) resolveBlob(obj);
    return originalCreate.call(URL, obj);
  };
  try {
    await act(async () => {
      root = createRoot(container);
      root.render(<Harness mode={mode} factor={factor} onReady={(fn) => { exportFn = fn; }} />);
    });
    let blob: Blob | null = null;
    await act(async () => {
      exportFn!();
      blob = await saved;
    });
    const bytes = new Uint8Array(await (blob as unknown as Blob).arrayBuffer());
    let text = '';
    for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
    return text;
  } finally {
    URL.createObjectURL = originalCreate;
    if (root) await act(async () => { (root as Root).unmount(); });
    container.remove();
  }
}

interface Pen { widthMm: number; dashMm: number[] }

const nums = (s: string): number[] => s.split(/[\s,]+/).filter(Boolean).map(Number);

/** Pens of [wall cut, slab cut, hidden] in print mm, from an SVG's drawing-lines group. */
function svgPens(svg: string, mode: 'svg' | 'sheet-svg', factor: number): Pen[] {
  const group = svg.slice(svg.indexOf('<g id="drawing-lines">'));
  const end = group.indexOf('</g>');
  const els = [...group.slice(0, end).matchAll(/<line [^>]*>/g)].map((m) => m[0]);
  assert.equal(els.length, 3, 'wall cut, slab cut and hidden line are all drawn');
  // The plain SVG is in model metres (mm * factor / 1000); the sheet SVG is already paper mm.
  const toMm = mode === 'svg' ? 1000 / factor : 1;
  return els.map((el) => ({
    widthMm: Number(/stroke-width="([^"]+)"/.exec(el)![1]) * toMm,
    dashMm: nums(/stroke-dasharray="([^"]+)"/.exec(el)?.[1] ?? '').map((d) => d * toMm),
  }));
}

/** Pens of the same three lines from the vector PDF's content stream (pt -> mm). */
function pdfPens(pdf: string): Pen[] {
  const pens: Pen[] = [];
  let width = NaN;
  let dash: number[] = [];
  for (const row of pdf.split('\n')) {
    const w = /^([\d.]+) w$/.exec(row);
    if (w) width = Number(w[1]) / PT_PER_MM;
    const d = /^\[([\d. ]*)\] 0\.? d$/.exec(row);
    if (d) dash = nums(d[1]).map((v) => v / PT_PER_MM);
    if (/^S$/.test(row)) pens.push({ widthMm: width, dashMm: dash });
  }
  return pens;
}

const close = (a: number, b: number): boolean => Math.abs(a - b) < 1e-3;

describe('one pen table across the drawing writers (#12697)', () => {
  for (const factor of [50, 100]) {
    it(`1:${factor}: plain SVG, sheet SVG and PDF agree on hidden dash and per-type cut weight`, async () => {
      const plain = svgPens(await exportFile('svg', factor), 'svg', factor);
      const sheet = svgPens(await exportFile('sheet-svg', factor), 'sheet-svg', factor);
      const pdf = pdfPens(await exportFile('pdf', factor));
      assert.equal(pdf.length, 3, `the PDF strokes the three lines: ${JSON.stringify(pdf)}`);

      for (const [name, pens] of [['plain SVG', plain], ['sheet SVG', sheet], ['PDF', pdf]] as const) {
        const hiddenDash = pens[2].dashMm;
        assert.ok(
          hiddenDash.length === 2 && close(hiddenDash[0], CANONICAL_DASH_MM[0]) && close(hiddenDash[1], CANONICAL_DASH_MM[1]),
          `${name} hidden dash is ${JSON.stringify(hiddenDash)} mm, want ${JSON.stringify(CANONICAL_DASH_MM)}`,
        );
        assert.deepEqual(pens[0].dashMm, [], `${name}: a cut line is solid`);
        // IfcWall outweighs IfcSlab by TYPE_LINE_WEIGHTS (0.7 vs 0.5) in every writer.
        assert.ok(
          close(pens[0].widthMm / pens[1].widthMm, WALL_CUT_MM / SLAB_CUT_MM),
          `${name} wall:slab cut weight is ${pens[0].widthMm / pens[1].widthMm}, want ${WALL_CUT_MM / SLAB_CUT_MM}`,
        );
      }
      // Absolute weight, in the writers that print widths 1:1 (the sheet SVG's
      // own width scaling is #12696's to fix, so it is held to the ratio above).
      assert.ok(close(plain[0].widthMm, WALL_CUT_MM), `plain SVG wall cut ${plain[0].widthMm} mm`);
      assert.ok(close(pdf[0].widthMm, WALL_CUT_MM), `PDF wall cut ${pdf[0].widthMm} mm`);
    });
  }
});

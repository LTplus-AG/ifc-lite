/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The storey level markers of a vertical section (`Drawing2D.levelMarkers`,
 * #12707) reach the 2D canvas: datum line, level symbol and label, in the
 * drawing's own frame. The test mounts the existing `Drawing2DCanvas` (so a
 * tree without the feature fails on the assertions) and reads what is handed
 * to the 2D context, with the Proxy stub the sibling canvas tests use.
 */

import '@/test/setup-dom.js';
import { installLayout } from '@/test/dom-layout.js';
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { act, type ComponentProps } from 'react';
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
} from '@ifc-lite/drawing-2d';
import type { Drawing2D, DrawingSheet, LevelMarker } from '@ifc-lite/drawing-2d';
import { Drawing2DCanvas } from './Drawing2DCanvas.js';
import { resolveDrawingPaperTheme } from './drawing/paper-theme.js';

installLayout();

interface Seg { x1: number; y1: number; x2: number; y2: number }
interface Text { value: string; x: number; y: number; align: string; baseline: string; font: string; fill: string }

function installCanvasStub() {
  const segs: Seg[] = [];
  const texts: Text[] = [];
  const paints: string[] = [];
  const store = new Map<string | symbol, unknown>();
  let pen = { x: 0, y: 0 };
  const ctx = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'canvas') return { width: 800, height: 600 };
      if (prop === 'measureText') return (text: string) => ({ width: String(text).length * 7 });
      if (prop === 'moveTo') return (x: number, y: number) => { pen = { x, y }; };
      if (prop === 'lineTo') return (x: number, y: number) => { segs.push({ x1: pen.x, y1: pen.y, x2: x, y2: y }); pen = { x, y }; };
      if (prop === 'fillRect') return () => { paints.push(`rect ${String(store.get('fillStyle'))}`); };
      if (prop === 'stroke') return () => { paints.push('stroke'); };
      if (prop === 'fillText') return (value: string, x: number, y: number) => {
        paints.push(`text ${value}`);
        texts.push({ value, x, y, align: String(store.get('textAlign')), baseline: String(store.get('textBaseline')), font: String(store.get('font')), fill: String(store.get('fillStyle')) });
      };
      if (store.has(prop)) return store.get(prop);
      return () => undefined;
    },
    set(_t, prop, value) { store.set(prop, value); return true; },
  }) as unknown as CanvasRenderingContext2D;
  const original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = ((kind: string) => (kind === '2d' ? ctx : null)) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  return { segs, texts, paints, restore: () => { HTMLCanvasElement.prototype.getContext = original; } };
}

const MARKER: LevelMarker = {
  name: 'Level 1', elevation: 3, y: 8, label: 'Level 1 +3.00',
  line: { start: { x: 2, y: 8 }, end: { x: 12, y: 8 } },
  symbol: [{ start: { x: 1, y: 8.5 }, end: { x: 2, y: 8.5 } }],
  text: { at: { x: 1.5, y: 8 }, heightM: 0.25, value: 'Level 1 +3.00' },
};

const drawing = (levelMarkers?: LevelMarker[]): Drawing2D => ({
  config: { plane: { axis: 'z', position: 0, flipped: false }, projectionDepth: 10, includeHiddenLines: true, creaseAngle: 30, scale: 100 },
  lines: [], cutPolygons: [], projectionPolygons: [],
  ...(levelMarkers ? { levelMarkers } : {}),
  bounds: { min: { x: 0, y: 0 }, max: { x: 12, y: 10 } },
  stats: { cutLineCount: 0, projectionLineCount: 0, hiddenLineCount: 0, silhouetteLineCount: 0, polygonCount: 0, totalTriangles: 0, processingTimeMs: 0 },
});

const mounted: Array<{ root: Root; container: HTMLElement }> = [];

type ExtraProps = Partial<ComponentProps<typeof Drawing2DCanvas>>;

function render(d: Drawing2D, sectionAxis: 'front' | 'side', theme: 'light' | 'dark' = 'light', extra: ExtraProps = {}): ReturnType<typeof installCanvasStub> {
  const stub = installCanvasStub();
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <Drawing2DCanvas
        drawing={d}
        transform={{ x: 0, y: 0, scale: 10 }}
        showHiddenLines={false}
        overrideEngine={new GraphicOverrideEngine()}
        overridesEnabled={false}
        entityColorMap={new Map()}
        useIfcMaterials={false}
        sectionAxis={sectionAxis}
        sheetEnabled={false}
        activeSheet={null}
        paperTheme={resolveDrawingPaperTheme(theme, false)}
        {...extra}
      />,
    );
  });
  mounted.push({ root, container });
  return stub;
}

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
});

const PAPER_MARKER: LevelMarker = {
  name: 'Level 1',
  elevation: 3,
  y: 8,
  label: 'Level 1 +3.00',
  // Built at 1:100 for drawing min.x = 0: symbol = 0.3 m (3 mm), text = 0.25 m (2.5 mm).
  line: { start: { x: -0.45, y: 8 }, end: { x: 12, y: 8 } },
  symbol: [
    { start: { x: -0.45, y: 8 + 0.3 * 0.866 }, end: { x: -0.15, y: 8 + 0.3 * 0.866 } },
    { start: { x: -0.15, y: 8 + 0.3 * 0.866 }, end: { x: -0.3, y: 8 } },
    { start: { x: -0.3, y: 8 }, end: { x: -0.45, y: 8 + 0.3 * 0.866 } },
  ],
  text: { at: { x: -0.6, y: 8 }, heightM: 0.25, value: 'Level 1 +3.00' },
  paperMm: { symbol: 3, text: 2.5 },
};

function sheetAt(factor: number): DrawingSheet {
  const paper = PAPER_SIZE_REGISTRY.A3_LANDSCAPE;
  const frame = { style: 'professional' as const, ...FRAME_PRESETS.professional };
  const titleBlock = { ...TITLE_BLOCK_PRESETS.standard, fields: DEFAULT_TITLE_BLOCK_FIELDS.map((f) => ({ ...f })), logo: null };
  return {
    id: `sheet-${factor}`,
    name: `sheet 1:${factor}`,
    paper,
    frame,
    titleBlock,
    scaleBar: { ...DEFAULT_SCALE_BAR },
    scale: { name: `1:${factor}`, factor, useCase: '' },
    northArrow: { ...DEFAULT_NORTH_ARROW },
    viewportBounds: calculateViewportBounds(paper, frame, titleBlock),
    revisions: [],
  };
}

function renderSheet(
  d: Drawing2D,
  sheet: DrawingSheet,
  sectionAxis: 'front' | 'side',
  zoomScale = 4,
  extra: ExtraProps = {},
): ReturnType<typeof installCanvasStub> {
  const stub = installCanvasStub();
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <Drawing2DCanvas
        drawing={d}
        transform={{ x: 0, y: 0, scale: zoomScale }}
        showHiddenLines={false}
        overrideEngine={new GraphicOverrideEngine()}
        overridesEnabled={false}
        entityColorMap={new Map()}
        useIfcMaterials={false}
        sectionAxis={sectionAxis}
        sheetEnabled
        activeSheet={sheet}
        paperTheme={resolveDrawingPaperTheme('light', true)}
        {...extra}
      />,
    );
  });
  mounted.push({ root, container });
  return stub;
}

// Standard Helvetica/Arial AFM glyph advances (in em units, independent of production's glyph-width heuristic).
const ARIAL_ADVANCE_EM: Record<string, number> = {
  L: 0.556,
  W: 0.944,
  e: 0.556,
  v: 0.5,
  l: 0.222,
  ' ': 0.278,
  '1': 0.556,
  '+': 0.584,
  '±': 0.549,
  '3': 0.556,
  '.': 0.278,
  '0': 0.556,
};

function measureArialWidthPx(text: string, fontSizePx: number): number {
  let em = 0;
  for (const ch of text) {
    const advance = ARIAL_ADVANCE_EM[ch];
    assert.ok(advance !== undefined, `missing Arial AFM advance for ${JSON.stringify(ch)}`);
    em += advance;
  }
  return em * fontSizePx;
}

describe('Drawing2DCanvas level markers (#12707)', () => {
  it('draws the datum line, symbol and right-aligned label at the mapped points', () => {
    const stub = render(drawing([MARKER]), 'front');
    try {
      assert.deepEqual(stub.segs.filter((s) => s.y1 === -80 || s.y1 === -85), [
        { x1: 20, y1: -80, x2: 120, y2: -80 },
        { x1: 10, y1: -85, x2: 20, y2: -85 },
      ]);
      const label = stub.texts.filter((t) => t.value === 'Level 1 +3.00');
      assert.equal(label.length, 1, `expected the label once; got ${JSON.stringify(stub.texts)}`);
      assert.deepEqual(
        [label[0].x, label[0].y, label[0].align, label[0].baseline, label[0].font],
        [15, -80, 'right', 'middle', '2.5px Arial, sans-serif'],
      );
    } finally { stub.restore(); }
  });

  it('left-aligns the label in a view that mirrors X, as the SVG export does', () => {
    const stub = render(drawing([MARKER]), 'side');
    try {
      const label = stub.texts.find((t) => t.value === 'Level 1 +3.00');
      assert.ok(label, `expected the label; got ${JSON.stringify(stub.texts)}`);
      assert.deepEqual([label.x, label.align], [-15, 'left']);
    } finally { stub.restore(); }
  });

  it('follows the paper ink, and draws nothing for a drawing without markers', () => {
    const dark = render(drawing([MARKER]), 'front', 'dark');
    try {
      assert.equal(dark.texts.find((t) => t.value === 'Level 1 +3.00')?.fill, resolveDrawingPaperTheme('dark', false).ink);
    } finally { dark.restore(); }
    const none = render(drawing(), 'front');
    try {
      assert.equal(none.texts.filter((t) => t.value.includes('Level')).length, 0);
      assert.equal(none.segs.filter((s) => s.y1 === -80).length, 0);
    } finally { none.restore(); }
  });

  it('paints markers over the scan overlay, in the order the SVG export writes them', () => {
    // A red scan dot right on the datum line: the SVG export writes the scan layer first, so the marker stays on top.
    const scanPoints = [{ point: { x: 6, y: 8 }, color: [1, 0, 0] as const }];
    const modes = [
      ['direct', () => render(drawing([MARKER]), 'front', 'light', { scanPoints })],
      ['sheet', () => renderSheet(drawing([PAPER_MARKER]), sheetAt(200), 'front', 4, { scanPoints })],
    ] as const;
    for (const [mode, paint] of modes) {
      const stub = paint();
      try {
        const lastScanDot = stub.paints.lastIndexOf('rect rgb(255, 0, 0)');
        const label = stub.paints.indexOf('text Level 1 +3.00');
        assert.ok(lastScanDot >= 0 && label >= 0, `${mode}: expected a scan dot and the label; got ${JSON.stringify(stub.paints)}`);
        // The marker strokes its datum line and symbol, then writes its label.
        assert.equal(stub.paints[label - 1], 'stroke', `${mode}: expected the marker stroke right before its label`);
        assert.ok(label - 1 > lastScanDot, `${mode}: the level marker must paint after the scan overlay (${JSON.stringify(stub.paints)})`);
      } finally { stub.restore(); }
    }
  });

  it('sizes paperMm markers in sheet paper mm when sheet scale differs from drawing scale', () => {
    // Drawing built at 1:100, previewed on a 1:200 sheet at 4 px/mm:
    // 3 mm symbol -> 12 px, 2.5 mm label -> 10 px (NOT halved to 6 px / 5 px).
    const zoom = 4;
    const sheet200 = sheetAt(200);
    const d = drawing([PAPER_MARKER]);
    for (const axis of ['front', 'side'] as const) {
      const stub = renderSheet(d, sheet200, axis, zoom);
      try {
        const label = stub.texts.find((t) => t.value === 'Level 1 +3.00');
        assert.ok(label, `${axis}: expected label in ${JSON.stringify(stub.texts)}`);
        assert.equal(label.font, '10px Arial, sans-serif');
        assert.equal(label.align, axis === 'side' ? 'left' : 'right');
        // Symbol horizontal top segment sits 3 * 0.866 * 4 px above datum Y and spans 12 px.
        const topY = label.y - 3 * 0.866 * zoom;
        const topSeg = stub.segs.find(
          (s) => Math.abs(s.y1 - topY) < 1e-3 && Math.abs(s.y2 - topY) < 1e-3,
        );
        assert.ok(topSeg, `${axis}: expected 12 px symbol top segment at y=${topY}`);
        assert.ok(Math.abs(Math.abs(topSeg.x2 - topSeg.x1) - 12) < 1e-3, `${axis}: expected 12 px symbol width, got ${Math.abs(topSeg.x2 - topSeg.x1)}`);
        // Datum line runs along label.y and is longer than the drawing width (12 m at 1:200 = 60 mm = 240 px).
        const datum = stub.segs.find(
          (s) => Math.abs(s.y1 - label.y) < 1e-3 && Math.abs(s.y2 - label.y) < 1e-3 && Math.abs(s.x2 - s.x1) > 200,
        );
        assert.ok(datum, `${axis}: expected datum line at y=${label.y}`);
        // Symbol never encroaches past the drawing edge (drawing end is 240 px from edge).
        const drawingEdgeX = axis === 'side' ? datum.x2 + 240 : datum.x2 - 240;
        const innerSymbolX = axis === 'side' ? Math.min(topSeg.x1, topSeg.x2) : Math.max(topSeg.x1, topSeg.x2);
        if (axis === 'side') {
          assert.ok(innerSymbolX > drawingEdgeX + 5.9, `${axis}: symbol encroached into drawing (${innerSymbolX} <= ${drawingEdgeX})`);
        } else {
          assert.ok(innerSymbolX < drawingEdgeX - 5.9, `${axis}: symbol encroached into drawing (${innerSymbolX} >= ${drawingEdgeX})`);
        }
      } finally { stub.restore(); }
    }
  });

  it('falls back to metre-based sizing in sheet mode when paperMm is absent', () => {
    const zoom = 4;
    const sheet200 = sheetAt(200);
    // MARKER has no paperMm: heightM = 0.25 m at 1:200 (5 mm/m) = 1.25 mm * 4 px/mm = 5 px.
    const stub = renderSheet(drawing([MARKER]), sheet200, 'front', zoom);
    try {
      const label = stub.texts.find((t) => t.value === 'Level 1 +3.00');
      assert.ok(label, `expected label in ${JSON.stringify(stub.texts)}`);
      assert.equal(label.font, '5px Arial, sans-serif');
    } finally { stub.restore(); }
  });

  it('keeps the full paper-mm label inside the 1:200 sheet viewport for a wide 1:100 section', () => {
    // 70 m wide section built at 1:100 (bounds widened by -2.55 m) previewed on a 1:200 A3 sheet:
    // without paper-mm viewport fitting, the ~15.1 mm Arial label extends past the viewport edge and gets clipped.
    const zoom = 4;
    const sheet200 = sheetAt(200);
    const vp = sheet200.viewportBounds;
    const wideMarker: LevelMarker = {
      ...PAPER_MARKER,
      line: { start: { x: -0.45, y: 8 }, end: { x: 70, y: 8 } },
    };
    const wideDrawing: Drawing2D = {
      ...drawing([wideMarker]),
      bounds: { min: { x: -2.55, y: 0 }, max: { x: 70, y: 10 } },
    };
    for (const axis of ['front', 'side'] as const) {
      const stub = renderSheet(wideDrawing, sheet200, axis, zoom);
      try {
        const label = stub.texts.find((t) => t.value === 'Level 1 +3.00');
        assert.ok(label, `${axis}: expected label in ${JSON.stringify(stub.texts)}`);
        assert.equal(label.font, '10px Arial, sans-serif');
        const labelWidthPx = measureArialWidthPx(label.value, 10);
        const textMinX = label.align === 'right' ? label.x - labelWidthPx : label.x;
        const textMaxX = label.align === 'right' ? label.x : label.x + labelWidthPx;
        const vpLeftPx = vp.x * zoom;
        const vpRightPx = (vp.x + vp.width) * zoom;
        const vpTopPx = vp.y * zoom;
        const vpBottomPx = (vp.y + vp.height) * zoom;
        assert.ok(textMinX >= vpLeftPx - 1e-3, `${axis}: label clipped on left (${textMinX} < ${vpLeftPx})`);
        assert.ok(textMaxX <= vpRightPx + 1e-3, `${axis}: label clipped on right (${textMaxX} > ${vpRightPx})`);
        assert.ok(label.y - 3 * 0.866 * zoom >= vpTopPx - 1e-3, `${axis}: symbol clipped on top`);
        assert.ok(label.y + 1.25 * zoom <= vpBottomPx + 1e-3, `${axis}: label clipped on bottom`);
      } finally { stub.restore(); }
    }
  });

  it('keeps a wide all-W label inside the sheet viewport and fits geometry without generation-scale marker bounds', () => {
    const zoom = 4;
    const sheet100 = sheetAt(100);
    const vp = sheet100.viewportBounds;
    const wideLabel = `${'W'.repeat(40)} ±0.00`;
    const wideLabelMarker: LevelMarker = {
      ...PAPER_MARKER,
      name: 'W'.repeat(40),
      label: wideLabel,
      line: { start: { x: -0.45, y: 8 }, end: { x: 35, y: 8 } },
      text: { at: { x: -0.6, y: 8 }, heightM: 0.25, value: wideLabel },
    };
    const wideLabelDrawing: Drawing2D = {
      ...drawing([wideLabelMarker]),
      bounds: { min: { x: -11, y: 0 }, max: { x: 35, y: 10 } },
      geometryBounds: { min: { x: 0, y: 0 }, max: { x: 35, y: 10 } },
    };
    for (const axis of ['front', 'side'] as const) {
      const stub = renderSheet(wideLabelDrawing, sheet100, axis, zoom);
      try {
        const label = stub.texts.find((t) => t.value === wideLabel);
        assert.ok(label, `${axis}: expected all-W label`);
        const widthPx = measureArialWidthPx(label.value, 10);
        const minX = label.align === 'right' ? label.x - widthPx : label.x;
        const maxX = label.align === 'right' ? label.x : label.x + widthPx;
        assert.ok(minX >= vp.x * zoom - 1e-3, `${axis}: all-W label clipped on left (${minX} < ${vp.x * zoom})`);
        assert.ok(maxX <= (vp.x + vp.width) * zoom + 1e-3, `${axis}: all-W label clipped on right (${maxX} > ${(vp.x + vp.width) * zoom})`);
      } finally { stub.restore(); }
    }

    // 12 m wide x 6 m tall section built at 1:1000 (widened bounds min.x = -26 m) previewed on a 1:50 A3 sheet:
    // geometry (240 x 120 mm) + marker (~26 mm) fits in the padded viewport at exact 1:50 (20 mm/m -> 978 px datum).
    const sheet50 = sheetAt(50);
    const scale1000Marker: LevelMarker = {
      ...PAPER_MARKER,
      y: 3,
      line: { start: { x: -0.45, y: 3 }, end: { x: 12, y: 3 } },
      symbol: [
        { start: { x: -0.45, y: 3 + 0.3 * 0.866 }, end: { x: -0.15, y: 3 + 0.3 * 0.866 } },
        { start: { x: -0.15, y: 3 + 0.3 * 0.866 }, end: { x: -0.3, y: 3 } },
        { start: { x: -0.3, y: 3 }, end: { x: -0.45, y: 3 + 0.3 * 0.866 } },
      ],
      text: { at: { x: -0.6, y: 3 }, heightM: 0.25, value: 'Level 1 +3.00' },
    };
    const scale1000Drawing: Drawing2D = {
      ...drawing([scale1000Marker]),
      bounds: { min: { x: -26, y: 0 }, max: { x: 12, y: 6 } },
      geometryBounds: { min: { x: 0, y: 0 }, max: { x: 12, y: 6 } },
    };
    const stub50 = renderSheet(scale1000Drawing, sheet50, 'front', zoom);
    try {
      const label = stub50.texts.find((t) => t.value === 'Level 1 +3.00')!;
      const datum = stub50.segs.find(
        (s) => Math.abs(s.y1 - label.y) < 1e-3 && Math.abs(s.y2 - label.y) < 1e-3 && Math.abs(s.x2 - s.x1) > 400,
      );
      assert.ok(datum, 'expected un-clamped 1:50 datum line');
      // Datum spans 4.5 mm + 12 m * 20 mm/m = 244.5 mm * 4 px/mm = 978 px at exact 1:50.
      assert.ok(Math.abs(Math.abs(datum.x2 - datum.x1) - 978) < 1, `expected ~978 px datum at 1:50, got ${Math.abs(datum.x2 - datum.x1)}`);
    } finally { stub50.restore(); }
  });
});

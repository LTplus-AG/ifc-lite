/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Sheet preview line weights (#12696): in sheet mode at 10 px/mm, every
 * stroked drawing primitive (cut polygon outlines, projection/silhouette/
 * annotation lines, DXF underlays, and IFC annotation lines) must stroke at
 * its nominal print-millimetre width (`mm * scale`), not scaled down by 0.3.
 */

import '@/test/setup-dom.js';
import { installLayout } from '@/test/dom-layout.js';
import { describe, it, afterEach } from 'node:test';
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
  type Drawing2D,
  type DrawingSheet,
} from '@ifc-lite/drawing-2d';
import type { DrawingLine2D } from '@ifc-lite/renderer';
import type { DxfUnderlayRenderData } from '@/hooks/useDxfUnderlay.js';
import { Drawing2DCanvas } from './Drawing2DCanvas.js';

installLayout();

const PX_PER_MM = 10;

function sheetFixture(): DrawingSheet {
  const paper = PAPER_SIZE_REGISTRY.A3_LANDSCAPE;
  const frame = { style: 'professional' as const, ...FRAME_PRESETS.professional };
  const titleBlock = {
    ...TITLE_BLOCK_PRESETS.standard,
    fields: DEFAULT_TITLE_BLOCK_FIELDS.map((f) => ({ ...f })),
    logo: null,
  };
  return {
    id: 'sheet-line-weights',
    name: 'sheet-line-weights',
    paper,
    frame,
    titleBlock,
    scaleBar: { ...DEFAULT_SCALE_BAR, visible: false },
    scale: { name: '1:100', factor: 100, useCase: '' },
    northArrow: { ...DEFAULT_NORTH_ARROW, style: 'none' },
    viewportBounds: calculateViewportBounds(paper, frame, titleBlock),
    revisions: [],
  };
}

function emptyDrawing(): Drawing2D {
  return {
    config: {
      plane: { axis: 'y', position: 0, flipped: false },
      projectionDepth: 10,
      includeHiddenLines: true,
      creaseAngle: 30,
      scale: 100,
    },
    lines: [],
    cutPolygons: [],
    projectionPolygons: [],
    bounds: { min: { x: 0, y: 0 }, max: { x: 4, y: 0.3 } },
    stats: {
      cutLineCount: 0,
      projectionLineCount: 0,
      hiddenLineCount: 0,
      silhouetteLineCount: 0,
      polygonCount: 0,
      totalTriangles: 0,
      processingTimeMs: 0,
    },
  };
}

interface RecordedText {
  text: string;
  maxWidth?: number;
}

interface RecordedStroke {
  width: number;
  dash: number[];
  color: string;
  cap: string;
}

function installStrokeRecorder(): { strokes: RecordedStroke[]; strokedLineWidths: number[]; texts: RecordedText[]; restore: () => void } {
  const strokes: RecordedStroke[] = [];
  const texts: RecordedText[] = [];
  const strokedLineWidths: number[] = [];
  let currentDash: number[] = [];
  const store = new Map<string | symbol, unknown>([['lineWidth', 1], ['strokeStyle', '#000000'], ['lineCap', 'butt']]);

  const ctx = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === 'canvas') return { width: 800, height: 600 };
        if (prop === 'measureText') return (text: string) => ({ width: String(text).length * 7 });
        if (prop === 'setLineDash') {
          return (segments: number[]) => {
            currentDash = [...segments];
          };
        }
        if (prop === 'fillText') return (text: string, _x: number, _y: number, maxWidth?: number) => texts.push({ text, maxWidth });
        if (prop === 'stroke') {
          return () => {
            const width = Number(store.get('lineWidth'));
            strokedLineWidths.push(width);
            strokes.push({ width, dash: [...currentDash], color: String(store.get('strokeStyle')), cap: String(store.get('lineCap')) });
          };
        }
        if (store.has(prop)) return store.get(prop);
        return () => undefined;
      },
      set(_target, prop, value) {
        store.set(prop, value);
        return true;
      },
    },
  ) as unknown as CanvasRenderingContext2D;

  const original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = ((kind: string) =>
    kind === '2d' ? ctx : null) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  return {
    strokes,
    strokedLineWidths,
    texts,
    restore: () => {
      HTMLCanvasElement.prototype.getContext = original;
    },
  };
}

const mounted: Array<{ root: Root; container: HTMLElement }> = [];

function renderCanvas(options: {
  drawing: Drawing2D;
  sheetEnabled: boolean;
  scale?: number;
  overridesEnabled?: boolean;
  dxfUnderlays?: readonly DxfUnderlayRenderData[];
  ifcAnnotationLines?: readonly DrawingLine2D[];
}): { strokes: RecordedStroke[]; texts: RecordedText[] } {
  const recorder = installStrokeRecorder();
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  try {
    act(() => {
      root.render(
        <Drawing2DCanvas
          drawing={options.drawing}
          transform={{ x: 0, y: 0, scale: options.scale ?? PX_PER_MM }}
          showHiddenLines={true}
          overrideEngine={new GraphicOverrideEngine()}
          overridesEnabled={options.overridesEnabled ?? false}
          entityColorMap={new Map()}
          useIfcMaterials={false}
          sectionAxis="down"
          sheetEnabled={options.sheetEnabled}
          activeSheet={options.sheetEnabled ? sheetFixture() : null}
          dxfUnderlays={options.dxfUnderlays}
          ifcAnnotationLines={options.ifcAnnotationLines}
        />,
      );
    });
    return { strokes: recorder.strokes, texts: recorder.texts };
  } finally {
    recorder.restore();
  }
}

const renderCanvasStrokes = (options: Parameters<typeof renderCanvas>[0]): RecordedStroke[] => renderCanvas(options).strokes;

function renderSheetStrokes(options: {
  drawing: Drawing2D;
  dxfUnderlays?: readonly DxfUnderlayRenderData[];
  ifcAnnotationLines?: readonly DrawingLine2D[];
}): number[] {
  return renderCanvasStrokes({ ...options, sheetEnabled: true }).map((s) => s.width);
}

function assertCloseArray(actual: readonly number[], expected: readonly number[], label: string): void {
  assert.equal(actual.length, expected.length, `${label}: expected ${expected.length} strokes, got ${actual.length} (${JSON.stringify(actual)})`);
  for (let i = 0; i < expected.length; i++) {
    assert.ok(
      Math.abs(actual[i] - expected[i]) < 1e-9,
      `${label}[${i}]: expected ${expected[i]} px, got ${actual[i]} px (all: ${JSON.stringify(actual)})`,
    );
  }
}

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
});

describe('Drawing2DCanvas sheet preview line weights (#12696)', () => {
  it('strokes cut polygon outlines and drawing lines at nominal print mm * scale', () => {
    const baseline = renderSheetStrokes({ drawing: emptyDrawing() });

    const drawing = emptyDrawing();
    drawing.cutPolygons = [{
      polygon: { outer: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 0.3 }, { x: 0, y: 0.3 }], holes: [] },
      ifcType: 'IfcWall',
      entityId: 1,
      modelIndex: 0,
      isCut: true,
    }];
    drawing.lines = (['projection', 'silhouette', 'annotation'] as const).map((category, i) => ({
      line: { start: { x: 0, y: i * 0.1 }, end: { x: 4, y: i * 0.1 } },
      category,
      visibility: 'visible' as const,
      entityId: 10 + i,
      ifcType: 'IfcWall',
      modelIndex: 0,
      depth: 0,
    }));

    const withContent = renderSheetStrokes({ drawing });
    const drawingStrokes = withContent.slice(baseline.length);

    // At 10 px/mm: IfcWall cut outline 0.7 mm -> 7.0 px, IfcWall projection 0.35 mm -> 3.5 px
    // (TYPE_LINE_WEIGHTS, #12697), silhouette 0.35 -> 3.5 px, annotation 0.13 -> 1.3 px.
    assertCloseArray(drawingStrokes, [7.0, 3.5, 3.5, 1.3], 'sheet drawing strokes');
  });

  it('strokes IfcWall vs IfcSlab cut polygons at per-type cut pens (0.7 vs 0.5 mm) in sheet and direct modes (#12697)', () => {
    const drawing = emptyDrawing();
    drawing.cutPolygons = [
      {
        polygon: { outer: [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 0.3 }, { x: 0, y: 0.3 }], holes: [] },
        ifcType: 'IfcWall',
        entityId: 1,
        modelIndex: 0,
        isCut: true,
      },
      {
        polygon: { outer: [{ x: 2.5, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 0.3 }, { x: 2.5, y: 0.3 }], holes: [] },
        ifcType: 'IfcSlab',
        entityId: 2,
        modelIndex: 0,
        isCut: true,
      },
    ];

    const baselineSheet = renderCanvasStrokes({ drawing: emptyDrawing(), sheetEnabled: true });
    for (const overridesEnabled of [false, true]) {
      const sheetStrokes = renderCanvasStrokes({ drawing, sheetEnabled: true, overridesEnabled }).slice(baselineSheet.length);
      assertCloseArray(
        sheetStrokes.map((s) => s.width),
        [7.0, 5.0],
        `sheet cut-polygon outlines (overridesEnabled=${overridesEnabled})`,
      );

      const directScale = 20;
      const directStrokes = renderCanvasStrokes({ drawing, sheetEnabled: false, scale: directScale, overridesEnabled });
      assertCloseArray(
        directStrokes.map((s) => s.width * directScale),
        [0.7, 0.5],
        `direct cut-polygon outlines (overridesEnabled=${overridesEnabled})`,
      );
    }
  });

  it('applies shared per-type pens and [2, 1] mm hidden dash in both sheet and direct modes (#12697)', () => {
    const drawing = emptyDrawing();
    drawing.lines = [
      { line: { start: { x: 0, y: 0 }, end: { x: 4, y: 0 } }, category: 'cut', openSurfaceCut: true, visibility: 'visible', entityId: 1, ifcType: 'IfcWall', modelIndex: 0, depth: 0 },
      { line: { start: { x: 0, y: 0.1 }, end: { x: 4, y: 0.1 } }, category: 'cut', openSurfaceCut: true, visibility: 'visible', entityId: 2, ifcType: 'IfcSlab', modelIndex: 0, depth: 0 },
      { line: { start: { x: 0, y: 0.2 }, end: { x: 4, y: 0.2 } }, category: 'hidden', visibility: 'visible', entityId: 3, ifcType: 'IfcWall', modelIndex: 0, depth: 0 },
      { line: { start: { x: 0, y: 0.3 }, end: { x: 4, y: 0.3 } }, category: 'cut', openSurfaceCut: true, visibility: 'hidden', entityId: 4, ifcType: 'IfcWall', modelIndex: 0, depth: 0 },
    ];

    const baselineSheet = renderCanvasStrokes({ drawing: emptyDrawing(), sheetEnabled: true });
    const sheetStrokes = renderCanvasStrokes({ drawing, sheetEnabled: true }).slice(baselineSheet.length);
    assertCloseArray(sheetStrokes.map((s) => s.width), [7.0, 5.0, 1.8, 4.9], 'sheet pen widths (px at 10 px/mm)');
    assertCloseArray(sheetStrokes[0].dash, [], 'sheet cut dash');
    assertCloseArray(sheetStrokes[2].dash, [20, 10], 'sheet hidden dash ([2, 1] mm * 10 px/mm)');
    assertCloseArray(sheetStrokes[3].dash, [20, 10], 'sheet occluded dash ([2, 1] mm * 10 px/mm)');
    assert.equal(sheetStrokes[2].color, '#666666');
    assert.equal(sheetStrokes[3].color, '#888888');

    const directScale = 20;
    const directStrokes = renderCanvasStrokes({ drawing, sheetEnabled: false, scale: directScale });
    assertCloseArray(directStrokes.map((s) => s.width * directScale), [0.7, 0.5, 0.18, 0.49], 'direct pen widths (scaled back to mm)');
    assertCloseArray(directStrokes[0].dash, [], 'direct cut dash');
    assertCloseArray(directStrokes[2].dash.map((d) => d * directScale), [2, 1], 'direct hidden dash');
    assertCloseArray(directStrokes[3].dash.map((d) => d * directScale), [2, 1], 'direct occluded dash');
    assert.equal(directStrokes[2].color, '#666666');
    assert.equal(directStrokes[3].color, '#888888');
  });

  it('strokes cut polygon outlines with round caps, so a joined outline\'s open runs meet without a notch, then restores the cap', () => {
    const drawing = emptyDrawing();
    drawing.cutPolygons = [{
      polygon: { outer: [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 0.3 }, { x: 0, y: 0.3 }], holes: [] },
      outline: [{ points: [{ x: 2, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0.3 }, { x: 2, y: 0.3 }], closed: false }],
      ifcType: 'IfcWall',
      entityId: 1,
      modelIndex: 0,
      isCut: true,
    }];
    drawing.lines = [{
      line: { start: { x: 0, y: 1 }, end: { x: 4, y: 1 } }, category: 'projection', visibility: 'visible', entityId: 2, ifcType: 'IfcWall', modelIndex: 0, depth: 0,
    }];
    for (const sheetEnabled of [false, true]) {
      const baseline = renderCanvasStrokes({ drawing: emptyDrawing(), sheetEnabled });
      const caps = renderCanvasStrokes({ drawing, sheetEnabled }).slice(baseline.length).map((s) => s.cap);
      assert.deepEqual(caps, ['round', 'butt'], `sheetEnabled=${sheetEnabled}`);
    }
  });

  it('strokes DXF underlays and IFC annotation lines at nominal print mm * scale', () => {
    const baseline = renderSheetStrokes({ drawing: emptyDrawing() });

    const dxfUnderlays: DxfUnderlayRenderData[] = [{
      id: 'cad-1',
      opacity: 1,
      fills: [],
      texts: [],
      lines: [{
        points: [{ x: 0, y: 0 }, { x: 4, y: 0 }],
        color: '#000000',
        widthMm: 0.35,
        dashed: false,
        closed: false,
      }],
    }];
    const ifcAnnotationLines: DrawingLine2D[] = [{
      line: { start: { x: 0, y: 0.2 }, end: { x: 4, y: 0.2 } },
      category: 'annotation',
      ownerId: 99,
    }];

    const withOverlays = renderSheetStrokes({
      drawing: emptyDrawing(),
      dxfUnderlays,
      ifcAnnotationLines,
    });
    const overlayStrokes = withOverlays.slice(baseline.length);

    // At 10 px/mm: DXF underlay 0.35 mm -> 3.5 px, IFC annotation 0.2 mm -> 2.0 px.
    assertCloseArray(overlayStrokes, [3.5, 2.0], 'sheet overlay strokes');
  });

  it('strokes level markers at the nominal projection pen width', () => {
    const baseline = renderSheetStrokes({ drawing: emptyDrawing() });

    const drawing = emptyDrawing();
    drawing.levelMarkers = [{
      name: 'Level 1', elevation: 3, y: 0.2, label: 'Level 1 +3.00',
      line: { start: { x: 0, y: 0.2 }, end: { x: 4, y: 0.2 } },
      symbol: [{ start: { x: -0.2, y: 0.25 }, end: { x: 0, y: 0.25 } }],
      text: { at: { x: -0.1, y: 0.2 }, heightM: 0.25, value: 'Level 1 +3.00' },
    }];
    const withMarker = renderSheetStrokes({ drawing });
    const markerStrokes = withMarker.slice(baseline.length);

    // At 10 px/mm: projection 0.25 mm -> 2.5 px.
    assertCloseArray(markerStrokes, [2.5], 'sheet level-marker strokes');
  });

  it('strokes the design grid at the projection pen on sheets and at a constant pixel in direct mode (#12776)', () => {
    const drawing = emptyDrawing();
    drawing.gridSymbols = [{
      entityId: 7, tag: 'A', tagHeight: 0.3,
      line: { start: { x: 1, y: 0 }, end: { x: 1, y: 0.3 } },
      bubbles: [{ center: { x: 1, y: 0.7 }, radius: 0.4 }],
    }];
    const gridStrokes = (sheetEnabled: boolean, scale?: number) =>
      renderCanvasStrokes({ drawing, sheetEnabled, scale }).slice(-2).map((s) => s.width);
    // At 10 px/mm: projection 0.25 mm -> 2.5 px for the axis and its bubble.
    assertCloseArray(gridStrokes(true), [2.5, 2.5], 'sheet grid strokes');
    // Direct mode draws its lines at a constant on-screen width, so the grid does too.
    assertCloseArray(gridStrokes(false, 20), [1, 1], 'direct grid strokes at 20 px/m');
    assertCloseArray(gridStrokes(false, 2000), [1, 1], 'direct grid strokes at 2000 px/m');
  });

  it('keeps a grid tag within its bubble: canvas condenses a wide tag to the chord (#12776)', () => {
    const drawing = emptyDrawing();
    drawing.gridSymbols = [{
      entityId: 7, tag: 'WWW', tagHeight: 0.3,
      line: { start: { x: 1, y: 0 }, end: { x: 1, y: 0.3 } },
      bubbles: [{ center: { x: 1, y: 0.7 }, radius: 0.4 }],
    }];
    const { texts } = renderCanvas({ drawing, sheetEnabled: false, scale: 20 });
    const tag = texts.find((t) => t.text === 'WWW');
    assert.ok(tag, 'the tag is drawn at 20 px/m');
    // 20 px/m: bubble radius 8 px, ring inner edge 7.5 px under the 1 px direct pen, font
    // 0.3 m * 1.4 = 8.4 px. The text box, ±4.2 px tall, fits only within the inner chord there.
    const innerChordAtTextEdge = 2 * Math.sqrt(7.5 ** 2 - 4.2 ** 2);
    assert.ok(Math.abs((tag.maxWidth ?? Infinity) - innerChordAtTextEdge) < 1e-9, `maxWidth ${tag.maxWidth}, inner chord ${innerChordAtTextEdge}`);
  });
});

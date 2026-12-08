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

function installStrokeRecorder(): { strokedLineWidths: number[]; restore: () => void } {
  const strokedLineWidths: number[] = [];
  const store = new Map<string | symbol, unknown>([['lineWidth', 1]]);

  const ctx = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === 'canvas') return { width: 800, height: 600 };
        if (prop === 'measureText') return (text: string) => ({ width: String(text).length * 7 });
        if (prop === 'stroke') {
          return () => {
            strokedLineWidths.push(Number(store.get('lineWidth')));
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
    strokedLineWidths,
    restore: () => {
      HTMLCanvasElement.prototype.getContext = original;
    },
  };
}

const mounted: Array<{ root: Root; container: HTMLElement }> = [];

function renderSheetStrokes(options: {
  drawing: Drawing2D;
  dxfUnderlays?: readonly DxfUnderlayRenderData[];
  ifcAnnotationLines?: readonly DrawingLine2D[];
}): number[] {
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
          transform={{ x: 0, y: 0, scale: PX_PER_MM }}
          showHiddenLines={true}
          overrideEngine={new GraphicOverrideEngine()}
          overridesEnabled={false}
          entityColorMap={new Map()}
          useIfcMaterials={false}
          sectionAxis="down"
          sheetEnabled={true}
          activeSheet={sheetFixture()}
          dxfUnderlays={options.dxfUnderlays}
          ifcAnnotationLines={options.ifcAnnotationLines}
        />,
      );
    });
    return recorder.strokedLineWidths;
  } finally {
    recorder.restore();
  }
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

    // At 10 px/mm: cut outline 0.5 mm -> 5.0 px, projection 0.25 -> 2.5 px,
    // silhouette 0.35 -> 3.5 px, annotation 0.13 -> 1.3 px.
    assertCloseArray(drawingStrokes, [5.0, 2.5, 3.5, 1.3], 'sheet drawing strokes');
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
});

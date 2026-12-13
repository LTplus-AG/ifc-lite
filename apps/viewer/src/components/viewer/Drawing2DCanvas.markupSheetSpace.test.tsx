/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #13212: on a Drawing Sheet the view transform maps paper millimetres to
 * screen. Markup stored in drawing metres (measurements, polygon areas, text
 * boxes, revision clouds) must be painted through the sheet's drawing-to-paper
 * placement, landing on the same pixels as the cut geometry it was drawn on.
 */

import '@/test/setup-dom.js';
import { installLayout } from '@/test/dom-layout.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  GraphicOverrideEngine, PAPER_SIZE_REGISTRY, FRAME_PRESETS, TITLE_BLOCK_PRESETS,
  DEFAULT_TITLE_BLOCK_FIELDS, DEFAULT_SCALE_BAR, DEFAULT_NORTH_ARROW, calculateViewportBounds,
} from '@ifc-lite/drawing-2d';
import type { Drawing2D, DrawingSheet } from '@ifc-lite/drawing-2d';
import type { CachedSheetTransform } from '@/lib/drawing/sheet-geometry-key.js';
import type { Point2D } from '@/store/slices/drawing2DSlice';
import { Drawing2DCanvas } from './Drawing2DCanvas.js';

installLayout();

const VIEW = { x: 40, y: 30, scale: 2 };

interface Calls { moveTo: Point2D[]; fillRect: Point2D[]; fillText: { text: string; at: Point2D }[]; arcRadii: number[] }

function installCanvasStub(): { calls: Calls; restore: () => void } {
  const calls: Calls = { moveTo: [], fillRect: [], fillText: [], arcRadii: [] };
  const ctx = new Proxy({}, {
    get(_target, prop) {
      if (prop === 'measureText') return (text: string) => ({ width: String(text).length * 7 });
      if (prop === 'canvas') return { width: 800, height: 600 };
      return (...args: unknown[]) => {
        const [a, b, c] = args as number[];
        if (prop === 'moveTo') calls.moveTo.push({ x: a, y: b });
        if (prop === 'fillRect') calls.fillRect.push({ x: a, y: b });
        if (prop === 'fillText') calls.fillText.push({ text: String(args[0]), at: { x: b, y: c } });
        if (prop === 'arc') {
          // A real 2D context throws IndexSizeError on a negative radius.
          if ((args[2] as number) < 0) throw new DOMException(`arc radius ${String(args[2])} is negative`, 'IndexSizeError');
          calls.arcRadii.push(args[2] as number);
        }
      };
    },
    set() { return true; },
  }) as unknown as CanvasRenderingContext2D;
  const original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = ((kind: string) =>
    kind === '2d' ? ctx : null) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  return { calls, restore: () => { HTMLCanvasElement.prototype.getContext = original; } };
}

const drawing: Drawing2D = {
  config: { plane: { axis: 'y', position: 0, flipped: false }, projectionDepth: 10, includeHiddenLines: false, creaseAngle: 30, scale: 100 },
  lines: [],
  cutPolygons: [{
    polygon: { outer: [{ x: 1, y: 1 }, { x: 9, y: 1 }, { x: 9, y: 7 }, { x: 1, y: 7 }], holes: [] },
    entityId: 1, ifcType: 'IfcWall', modelIndex: 0, isCut: true,
  }],
  projectionPolygons: [],
  bounds: { min: { x: 0, y: 0 }, max: { x: 10, y: 8 } },
  stats: { cutLineCount: 0, projectionLineCount: 0, hiddenLineCount: 0, silhouetteLineCount: 0, polygonCount: 1, totalTriangles: 0, processingTimeMs: 0 },
};

function sheet(): DrawingSheet {
  const paper = PAPER_SIZE_REGISTRY.A3_LANDSCAPE;
  const frame = { style: 'professional' as const, ...FRAME_PRESETS.professional };
  const titleBlock = { ...TITLE_BLOCK_PRESETS.standard, fields: DEFAULT_TITLE_BLOCK_FIELDS.map((f) => ({ ...f })), logo: null };
  return {
    id: 'sheet', name: 'sheet', paper, frame, titleBlock,
    scaleBar: { ...DEFAULT_SCALE_BAR }, scale: { name: '1:100', factor: 100, useCase: '' },
    northArrow: { ...DEFAULT_NORTH_ARROW }, viewportBounds: calculateViewportBounds(paper, frame, titleBlock), revisions: [],
  };
}

/** Every markup kind by default; `onlyCloud` leaves the cloud as the canvas's only `arc` caller. */
function paint(axis: 'down' | 'front', activeSheet: DrawingSheet = sheet(), onlyCloud = false): { calls: Calls; placement: CachedSheetTransform } {
  const stub = installCanvasStub();
  const host = document.createElement('div');
  document.body.appendChild(host);
  let root: Root | null = null;
  const cachedSheetTransformRef: React.MutableRefObject<CachedSheetTransform | null> = { current: null };
  try {
    act(() => {
      root = createRoot(host);
      root.render(
        <Drawing2DCanvas drawing={drawing} transform={VIEW} showHiddenLines={false}
          overrideEngine={new GraphicOverrideEngine()} overridesEnabled={false} entityColorMap={new Map()}
          useIfcMaterials={false} sectionAxis={axis} sheetEnabled activeSheet={activeSheet} cachedSheetTransformRef={cachedSheetTransformRef}
          measureResults={onlyCloud ? [] : [{ id: 'm', start: { x: 2, y: 2 }, end: { x: 6, y: 2 }, distance: 4 }]}
          polygonAreaResults={onlyCloud ? [] : [{ id: 'p', points: [{ x: 3, y: 5 }, { x: 5, y: 5 }, { x: 5, y: 6 }], area: 1, perimeter: 4.24 }]}
          textAnnotations={[{ id: 't', position: { x: 4.25, y: 3.5 }, text: 'NOTE', fontSize: 14, color: '#000', backgroundColor: '#fff', borderColor: '#333' }]}
          cloudAnnotations={[{ id: 'c', points: [{ x: 6, y: 4 }, { x: 8, y: 6 }], color: '#E53935', label: 'REV' }]} />,
      );
    });
    assert.ok(cachedSheetTransformRef.current, 'the preview resolved a sheet placement');
    return { calls: stub.calls, placement: cachedSheetTransformRef.current };
  } finally {
    act(() => { root?.unmount(); });
    host.remove();
    stub.restore();
  }
}

/** Flip for the axis, drawing metres to paper mm, paper mm to screen px. */
function onSheet(p: Point2D, axis: 'down' | 'front', k: CachedSheetTransform): Point2D {
  const y = axis === 'down' ? p.y : -p.y;
  return { x: (p.x * k.scaleFactor + k.translateX) * VIEW.scale + VIEW.x, y: (y * k.scaleFactor + k.translateY) * VIEW.scale + VIEW.y };
}

const near = (a: Point2D, b: Point2D) => Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;

function assertDrawnAt(points: Point2D[], expected: Point2D, what: string) {
  assert.ok(points.some((p) => near(p, expected)), `${what} not drawn at ${JSON.stringify(expected)}; drew ${JSON.stringify(points)}`);
}

describe('Drawing2DCanvas paints 2D markup through the sheet placement (#13212)', () => {
  for (const axis of ['down', 'front'] as const) {
    it(`markup lands on the cut geometry it was drawn on (${axis})`, () => {
      const { calls, placement } = paint(axis);
      // The oracle: the cut polygon's first vertex is painted where `onSheet` says.
      assertDrawnAt(calls.moveTo, onSheet({ x: 1, y: 1 }, axis, placement), 'cut polygon vertex');

      assertDrawnAt(calls.moveTo, onSheet({ x: 2, y: 2 }, axis, placement), 'measurement start');
      assertDrawnAt(calls.moveTo, onSheet({ x: 3, y: 5 }, axis, placement), 'polygon area first vertex');
      assertDrawnAt(calls.fillRect, onSheet({ x: 4.25, y: 3.5 }, axis, placement), 'text box');
      const cloudLabel = calls.fillText.find((t) => t.text === 'REV');
      assert.ok(cloudLabel, 'the cloud label is drawn');
      assertDrawnAt([cloudLabel.at], onSheet({ x: 7, y: 5 }, axis, placement), 'cloud label');
    });
  }

  it('a sheet whose margins exceed the page still draws revision clouds (negative scaleFactor)', () => {
    // `drawing.replaceSheet` accepts margins taller than the page; the viewport height then goes negative.
    const tooTall = sheet();
    tooTall.viewportBounds = { ...tooTall.viewportBounds, height: -60 };
    const { calls, placement } = paint('down', tooTall, true);
    assert.ok(placement.scaleFactor < 0, `the fixture must resolve a negative scaleFactor, got ${placement.scaleFactor}`);
    assert.ok(calls.arcRadii.length > 0, 'the cloud scallops were drawn, none with a negative radius (the stub throws on one)');
  });
});

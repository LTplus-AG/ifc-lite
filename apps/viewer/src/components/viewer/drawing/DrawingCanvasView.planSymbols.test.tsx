/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { installLayout } from '@/test/dom-layout.js';
import { afterEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createRef } from 'react';
import { GraphicOverrideEngine, type Drawing2D, type PlanSymbol } from '@ifc-lite/drawing-2d';
import { drawingViewMapping } from '@/lib/drawing2d-markup/drawing-view-mapping';
import { render, cleanup } from '@/test/render';
import { DrawingCanvasView } from './DrawingCanvasView';
import type { DrawingViewModel } from './useDrawingViewModel';
import type { DrawingLayers } from './useDrawingLayers';

installLayout();
afterEach(() => { cleanup(); mock.restoreAll(); });

const empty: Drawing2D = {
  config: { plane: { axis: 'y', position: 0, flipped: false }, projectionDepth: 10, includeHiddenLines: false, creaseAngle: 30, scale: 100 },
  lines: [], cutPolygons: [], projectionPolygons: [], bounds: { min: { x: 0, y: 0 }, max: { x: 10, y: 10 } },
  stats: { cutLineCount: 0, projectionLineCount: 0, hiddenLineCount: 0, silhouetteLineCount: 0, polygonCount: 0, totalTriangles: 0, processingTimeMs: 0 },
};
const plane = { axis: 'down' as const, position: 1, flipped: false };

function view(drawing: Drawing2D): HTMLElement {
  const ctx = new Proxy({}, { get: (_t, key) => (key === 'measureText' ? () => ({ width: 0 }) : key === 'canvas' ? { width: 800, height: 600 } : () => undefined), set: () => true });
  mock.method(HTMLCanvasElement.prototype, 'getContext', () => ctx);
  const viewTransform = { x: 0, y: 0, scale: 100 };
  const vm = {
    drawing, status: 'ready', drawnPlane: plane, viewTransform,
    displayOptions: { showHiddenLines: false, showScanSection: false, scanSectionOpacity: 1 },
    containerRef: createRef<HTMLDivElement>(), cursorClass: '', canvasMouseHandlers: {}, hasReferences: false,
    textAnnotation2DEditing: null, textAnnotations2D: [], tagTexts: [], cloudAnnotation2DPoints: [], cloudAnnotations2D: [],
    polygonArea2DPoints: [], polygonArea2DResults: [], measure2DResults: [], measure2DMode: false,
    overrideEngine: new GraphicOverrideEngine(), overridesEnabled: false, entityColorMap: new Map(),
    annotation2DActiveTool: 'dimension', cachedSheetTransformRef: { current: null }, sheetEnabled: false, isPinned: false,
    unitDisplayOverrides: {}, selectedAnnotation2D: null,
    dimensionTool: {
      scene: null,
      hover: null,
      layout: { mapping: drawingViewMapping(viewTransform, plane.axis), paperScale: 100, format: String },
    },
  } as unknown as DrawingViewModel;
  const layers = { dxfUnderlayData: [], ifcDimensionLabels: [], ifcAnnotationData: { lines: [], texts: [], fills: [] }, scanSectionLayer: { points: [], outline: null } } as unknown as DrawingLayers;
  return render(<DrawingCanvasView vm={vm} layers={layers} />);
}

it('counts nonempty planSymbols as canvas content even when cutPolygons and lines are empty (#12672)', () => {
  const symbol: PlanSymbol = {
    kind: 'door', entityId: 10, ifcType: 'IfcDoor', modelIndex: 0,
    lines: [{ start: { x: 0, y: 0 }, end: { x: 0.9, y: 0 } }],
    symbol: { type: 'door-swing', position: { x: 0, y: 0 }, rotation: 0, scale: 1, parameters: {} },
  };
  const root = view({ ...empty, planSymbols: [symbol] });
  assert.equal(root.querySelector('canvas') !== null, true, 'a door symbol alone keeps the canvas mounted');
  assert.equal(root.textContent?.includes('No geometry at this level') ?? false, false, 'the empty-state note does not hide the symbol');
});

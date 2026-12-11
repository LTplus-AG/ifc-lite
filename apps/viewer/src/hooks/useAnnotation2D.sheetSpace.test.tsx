/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #13212: with a Drawing Sheet on, the view transform maps paper millimetres
 * to screen. Markup and measurement input must still be stored in drawing
 * metres, by undoing the sheet's drawing-to-paper placement as well, and must
 * snap against drawing-space geometry.
 */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  PAPER_SIZE_REGISTRY, FRAME_PRESETS, TITLE_BLOCK_PRESETS,
  DEFAULT_TITLE_BLOCK_FIELDS, DEFAULT_SCALE_BAR, DEFAULT_NORTH_ARROW, calculateViewportBounds,
} from '@ifc-lite/drawing-2d';
import type { Drawing2D, DrawingSheet } from '@ifc-lite/drawing-2d';
import { resolveSheetTransform, sheetBoundsForDrawing } from '@/lib/drawing/sheet-transform';
import { drawingViewMapping, type SheetPlacement } from '@/lib/drawing2d-markup/drawing-view-mapping';
import type { SectionAxis } from '@/hooks/pdfSectionLayout';
import type { Annotation2DTool, Point2D, TextAnnotation2D } from '@/store/slices/drawing2DSlice';
import { useAnnotation2D } from './useAnnotation2D.js';
import { useMeasure2D } from './useMeasure2D.js';

const VIEW = { x: 40, y: 30, scale: 2 }; // 2 px per paper mm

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

function placementFor(axis: SectionAxis): SheetPlacement {
  return resolveSheetTransform({
    sheet: sheet(), drawingBounds: sheetBoundsForDrawing(drawing), axis, isPinned: false, cached: null,
  }).transform;
}

/** Where the canvas paints drawing point `p` on a sheet: flip, metres to paper mm, paper mm to px. */
function sheetScreen(p: Point2D, axis: SectionAxis, k: SheetPlacement): Point2D {
  const x = axis === 'side' ? -p.x : p.x;
  const y = axis === 'down' ? p.y : -p.y;
  return { x: (x * k.scaleFactor + k.translateX) * VIEW.scale + VIEW.x, y: (y * k.scaleFactor + k.translateY) * VIEW.scale + VIEW.y };
}

/** What the view model hands the hooks on a sheet. */
const sheetMapping = (axis: SectionAxis) => drawingViewMapping(VIEW, axis, placementFor(axis));

const mouse = (p: Point2D) => ({ button: 0, clientX: p.x, clientY: p.y }) as unknown as React.MouseEvent;
const noop = () => {};

let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

function mount(node: React.ReactElement) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
}

interface AnnotationProbeProps {
  axis: SectionAxis;
  tool: Annotation2DTool;
  onText?: (a: TextAnnotation2D) => void;
  onPoint?: (p: Point2D) => void;
  out: { down?: (e: React.MouseEvent) => boolean };
}

function AnnotationProbe({ axis, tool, onText = noop, onPoint = noop, out }: AnnotationProbeProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const handlers = useAnnotation2D({
    drawing, mapping: sheetMapping(axis), containerRef,
    activeTool: tool, setActiveTool: noop,
    polygonArea2DPoints: [], addPolygonArea2DPoint: onPoint, completePolygonArea2D: noop, cancelPolygonArea2D: noop,
    textAnnotations2D: [], addTextAnnotation2D: onText, setTextAnnotation2DEditing: noop,
    cloudAnnotation2DPoints: [], cloudAnnotations2D: [], addCloudAnnotation2DPoint: noop,
    completeCloudAnnotation2D: noop, cancelCloudAnnotation2D: noop,
    measure2DResults: [], polygonArea2DResults: [],
    selectedAnnotation2D: null, setSelectedAnnotation2D: noop, deleteSelectedAnnotation2D: noop, moveAnnotation2D: noop,
    setAnnotation2DCursorPos: noop, setMeasure2DSnapPoint: noop,
  });
  out.down = handlers.handleMouseDown;
  return <div ref={containerRef} />;
}

function MeasureProbe({ axis, onStart, out }: { axis: SectionAxis; onStart: (p: Point2D) => void; out: { down?: (e: React.MouseEvent) => void } }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const handlers = useMeasure2D({
    drawing, mapping: sheetMapping(axis), setViewTransform: noop, containerRef,
    measure2DMode: true, measure2DStart: null, measure2DCurrent: null, measure2DShiftLocked: false, measure2DLockedAxis: null,
    setMeasure2DStart: onStart, setMeasure2DCurrent: noop, setMeasure2DShiftLocked: noop,
    setMeasure2DSnapPoint: noop, cancelMeasure2D: noop, completeMeasure2D: noop,
  });
  out.down = handlers.handleMouseDown;
  return <div ref={containerRef} />;
}

function assertNear(actual: Point2D | undefined, expected: Point2D, what: string) {
  assert.ok(actual, `${what}: nothing was stored`);
  assert.ok(Math.abs(actual.x - expected.x) < 1e-6 && Math.abs(actual.y - expected.y) < 1e-6,
    `${what}: stored ${JSON.stringify(actual)}, expected drawing point ${JSON.stringify(expected)}`);
}

describe('2D markup input on a Drawing Sheet is stored in drawing metres (#13212)', () => {
  for (const axis of ['down', 'front', 'side'] as const) {
    it(`a text box placed on the sheet keeps its drawing position (${axis})`, () => {
      const target = { x: 4.25, y: 3.5 }; // clear of every edge, so nothing snaps
      let placed: TextAnnotation2D | undefined;
      const out: AnnotationProbeProps['out'] = {};
      mount(<AnnotationProbe axis={axis} tool="text" onText={(a) => { placed = a; }} out={out} />);
      act(() => { out.down!(mouse(sheetScreen(target, axis, placementFor(axis)))); });
      assertNear(placed?.position, target, 'text position');
    });

    it(`a distance measurement starts at its drawing point (${axis})`, () => {
      const target = { x: 5.5, y: 4.5 };
      let start: Point2D | undefined;
      const out: { down?: (e: React.MouseEvent) => void } = {};
      mount(<MeasureProbe axis={axis} onStart={(p) => { start = p; }} out={out} />);
      act(() => { out.down!(mouse(sheetScreen(target, axis, placementFor(axis)))); });
      assertNear(start, target, 'measure start');
    });
  }

  it('a polygon-area click a few pixels off a cut vertex snaps to that vertex in drawing space', () => {
    const vertex = { x: 9, y: 7 };
    const screen = sheetScreen(vertex, 'down', placementFor('down'));
    let point: Point2D | undefined;
    const out: AnnotationProbeProps['out'] = {};
    mount(<AnnotationProbe axis="down" tool="polygon-area" onPoint={(p) => { point = p; }} out={out} />);
    act(() => { out.down!(mouse({ x: screen.x + 3, y: screen.y - 2 })); });
    assertNear(point, vertex, 'snapped polygon vertex');
  });

  it('a measurement click a few pixels off a cut vertex snaps to that vertex in drawing space', () => {
    const vertex = { x: 1, y: 1 };
    const screen = sheetScreen(vertex, 'down', placementFor('down'));
    let start: Point2D | undefined;
    const out: { down?: (e: React.MouseEvent) => void } = {};
    mount(<MeasureProbe axis="down" onStart={(p) => { start = p; }} out={out} />);
    act(() => { out.down!(mouse({ x: screen.x - 3, y: screen.y + 2 })); });
    assertNear(start, vertex, 'snapped measure start');
  });
});

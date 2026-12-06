/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12672: the viewer's drawing keeps a door's body (for tags, snapping and the
 * 3D cap) next to its plan symbol. The panel's own SVG, sheet SVG and PDF
 * writers draw the swing instead of the body, so the door neither vanishes nor
 * shows twice.
 */

import '@/test/setup-dom.js';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import {
  GraphicOverrideEngine, PAPER_SIZE_REGISTRY, FRAME_PRESETS, TITLE_BLOCK_PRESETS, DEFAULT_TITLE_BLOCK_FIELDS,
  DEFAULT_SCALE_BAR, DEFAULT_NORTH_ARROW, calculateViewportBounds, type Drawing2D, type DrawingSheet, type PlanSymbol,
} from '@ifc-lite/drawing-2d';
import useDrawingExport, { type UseDrawingExportResult } from './useDrawingExport.js';

const DOOR = 10;
const WALL = 1;

const symbol: PlanSymbol = {
  kind: 'door', entityId: DOOR, ifcType: 'IfcDoor', modelIndex: 0,
  lines: [{ start: { x: 1, y: 0 }, end: { x: 1, y: 0.9 } }, { start: { x: 1, y: 0.9 }, end: { x: 1.9, y: 0 } }],
  symbol: {} as PlanSymbol['symbol'],
};

function drawing(withSymbol: boolean): Drawing2D {
  const line = (entityId: number, ifcType: string, x0: number, x1: number) => ({
    line: { start: { x: x0, y: 0.2 }, end: { x: x1, y: 0.2 } }, category: 'projection' as const, visibility: 'visible' as const,
    entityId, ifcType, modelIndex: 0, depth: 0 });
  const square = (x: number) => [{ x, y: 0 }, { x: x + 0.9, y: 0 }, { x: x + 0.9, y: 0.2 }, { x, y: 0.2 }];
  return {
    config: { plane: { axis: 'y', position: 1.2, flipped: false }, projectionDepth: 10, includeHiddenLines: true, creaseAngle: 30, scale: 50 },
    lines: [line(WALL, 'IfcWall', 0, 4), line(DOOR, 'IfcDoor', 1, 1.9)],
    cutPolygons: [
      { polygon: { outer: square(0), holes: [] }, ifcType: 'IfcWall', entityId: WALL, modelIndex: 0, isCut: true },
      { polygon: { outer: square(1), holes: [] }, ifcType: 'IfcDoor', entityId: DOOR, modelIndex: 0, isCut: true },
    ],
    projectionPolygons: [],
    bounds: { min: { x: 0, y: 0 }, max: { x: 4, y: 1 } },
    stats: { cutLineCount: 0, projectionLineCount: 2, hiddenLineCount: 0, silhouetteLineCount: 0, polygonCount: 2, totalTriangles: 0, processingTimeMs: 0 },
    ...(withSymbol ? { planSymbols: [symbol] } : {}),
  } as Drawing2D;
}

function sheet(): DrawingSheet {
  const paper = PAPER_SIZE_REGISTRY.A3_LANDSCAPE;
  const frame = { style: 'professional' as const, ...FRAME_PRESETS.professional };
  const titleBlock = { ...TITLE_BLOCK_PRESETS.standard, fields: DEFAULT_TITLE_BLOCK_FIELDS.map((f) => ({ ...f })), logo: null };
  return { id: 's', name: 'Sheet', paper, frame, titleBlock, scaleBar: { ...DEFAULT_SCALE_BAR }, scale: { name: '1:50', factor: 50, useCase: 'test' },
    northArrow: { ...DEFAULT_NORTH_ARROW }, viewportBounds: calculateViewportBounds(paper, frame, titleBlock), revisions: [] };
}

async function exporter(
  source: Drawing2D,
  sheetEnabled = false,
  overrides?: { enabled: boolean; engine: GraphicOverrideEngine },
): Promise<UseDrawingExportResult> {
  let result: UseDrawingExportResult | null = null;
  function Harness(): null {
    result = useDrawingExport({
      drawing: source,
      displayOptions: { showHiddenLines: true, scale: 50, showScanSection: false, scanSectionOpacity: 0, scanSectionIncludeInExport: false },
      sectionPlane: { axis: 'down', position: 50, flipped: false },
      activePresetId: null, entityColorMap: new Map(),
      overridesEnabled: overrides?.enabled ?? false,
      overrideEngine: overrides?.engine ?? new GraphicOverrideEngine(),
      measure2DResults: [], polygonArea2DResults: [], textAnnotations2D: [], cloudAnnotations2D: [],
      sheetEnabled, activeSheet: sheetEnabled ? sheet() : null, dxfUnderlays: [], ifcDataStore: null, coordinateInfo: undefined,
      scanSection: { points: [] },
    });
    return null;
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => { root.render(<Harness />); });
  await act(async () => { root.unmount(); });
  assert.ok(result, 'hook rendered');
  return result;
}

const svgOf = async (
  source: Drawing2D,
  sheetEnabled = false,
  overrides?: { enabled: boolean; engine: GraphicOverrideEngine },
) => (await exporter(source, sheetEnabled, overrides)).createSvgArtifact().blob.text();
/** `data-entity-id` marks outside the plan-symbol group. */
const bodyMarks = (svg: string, id: number) => svg.replace(/<g id="plan-symbols"[\s\S]*?<\/g>/, '').split(`data-entity-id="${id}"`).length - 1;

it('the SVG export draws the door swing in place of its body (#12672)', async () => {
  const svg = await svgOf(drawing(true));
  assert.match(svg, /<g id="plan-symbols"/);
  assert.equal((svg.match(/data-symbol="door"/g) ?? []).length, symbol.lines.length, 'every swing line');
  assert.equal(bodyMarks(svg, DOOR), 0, 'no door body');
  assert.ok(bodyMarks(svg, WALL) > 0, 'the wall is drawn');
  assert.ok(bodyMarks(await svgOf(drawing(false)), DOOR) > 0, 'without a symbol the body is drawn');
});

it('the sheet SVG draws the door swing in place of its body (#12672)', async () => {
  const svg = await svgOf(drawing(true), true);
  assert.equal((svg.match(/data-symbol="door"/g) ?? []).length, symbol.lines.length);
  assert.equal(bodyMarks(svg, DOOR), 0);
});

it('the PDF strokes the swing lines and not the body line (#12672)', async () => {
  const strokes = async (source: Drawing2D) => {
    const pdf = new TextDecoder('latin1').decode(await (await (await exporter(source)).createPdfArtifact(50)).blob.arrayBuffer());
    return (pdf.match(/ l\r?\nS/g) ?? []).length;
  };
  assert.equal(await strokes(drawing(true)) - await strokes(drawing(false)), symbol.lines.length - 1, 'two swing lines in, one body line out');
});

it('applies graphic override stroke colour to plan symbols in SVG, sheet SVG, and vector PDF (#12672)', async () => {
  const engine = new GraphicOverrideEngine([{
    id: 'red-doors', name: 'Red doors', enabled: true, priority: 10,
    criteria: { type: 'ifcType', ifcTypes: ['IfcDoor'] },
    style: { strokeColor: '#cc0000' },
  }]);
  const direct = await svgOf(drawing(true), false, { enabled: true, engine });
  const onSheet = await svgOf(drawing(true), true, { enabled: true, engine });
  assert.match(direct, /data-symbol="door" stroke="#cc0000"/);
  assert.match(onSheet, /data-symbol="door" stroke="#cc0000"/);
  const pdf = new TextDecoder('latin1').decode(
    await (await (await exporter(drawing(true), false, { enabled: true, engine })).createPdfArtifact(50)).blob.arrayBuffer(),
  );
  assert.match(pdf, /0\.80* 0\.0* 0\.0* RG/, 'vector PDF applies the #cc0000 stroke override to the door symbol');
});

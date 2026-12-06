/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #9296: inspect the real hook download, including model/map coordinates.

import '@/test/setup-dom.js';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { GraphicOverrideEngine, parseDxf, DEFAULT_SECTION_CONFIG, type Drawing2D } from '@ifc-lite/drawing-2d';
import { useViewerStore } from '@/store';
import type { Dimension2D } from '@/store/slices/drawing2DDimensions';
import type { CloudAnnotation2D, PolygonArea2DResult, TextAnnotation2D } from '@/store/slices/drawing2DSlice';
import { formatArea } from '@/components/viewer/tools/computePolygonArea';
import { type ScanOutlineLayer } from '@/lib/scan-outline/scan-outline';
import useDrawingExport from './useDrawingExport.js';

const drawing: Drawing2D = {
  config: { ...DEFAULT_SECTION_CONFIG, plane: { axis: 'y', position: 0, flipped: false }, scale: 100 },
  lines: [], cutPolygons: [], projectionPolygons: [],
  bounds: { min: { x: 0, y: 0 }, max: { x: 30, y: 40 } },
  stats: {
    cutLineCount: 0, projectionLineCount: 0, hiddenLineCount: 0, silhouetteLineCount: 0,
    polygonCount: 0, totalTriangles: 0, processingTimeMs: 0,
  },
};

type Markups = { polygonArea2DResults: PolygonArea2DResult[]; textAnnotations2D: TextAnnotation2D[]; cloudAnnotations2D: CloudAnnotation2D[] };
const noMarkups: Markups = { polygonArea2DResults: [], textAnnotations2D: [], cloudAnnotations2D: [] };

function Harness({ outline, show, markups, onReady }: { outline: ScanOutlineLayer | null; show: boolean; markups: Markups; onReady: (fn: () => void) => void }): null {
  const { handleExportDXF } = useDrawingExport({
    drawing,
    displayOptions: { showHiddenLines: true, scale: 100, showScanSection: show, scanSectionOpacity: 1, scanSectionIncludeInExport: true },
    sectionPlane: { axis: 'down', position: 0, flipped: false },
    activePresetId: null,
    entityColorMap: new Map(),
    overridesEnabled: false,
    overrideEngine: new GraphicOverrideEngine([]),
    measure2DResults: [{ id: 'dimension', start: { x: 0, y: 1.5 }, end: { x: 5, y: 1.5 }, distance: 5 }], ...markups,
    sheetEnabled: false, activeSheet: null, dxfUnderlays: [], ifcDataStore: null,
    coordinateInfo: { wasmRtcOffset: { x: 1000, y: 2000, z: 0 }, originShift: { x: 0, y: 0, z: 0 } } as never,
    scanSection: { points: [], outline },
  });
  onReady(handleExportDXF);
  return null;
}

/** Run the real export and parse the DXF bytes it hands to the download. */
async function exportDxf(outline: ScanOutlineLayer | null, show: boolean, dimensions2D: Dimension2D[] = [], markups = noMarkups) {
  useViewerStore.setState({ models: new Map(), dimensions2D, drawing2DPlane: { axis: 'down', position: 0, flipped: false } });
  const container = document.createElement('div');
  document.body.appendChild(container);
  let root: Root | null = null;
  let run: (() => void) | null = null;
  const originalCreate = URL.createObjectURL;
  let resolveBlob!: (blob: Blob) => void;
  const dxfBlob = new Promise<Blob>((resolve) => { resolveBlob = resolve; });
  URL.createObjectURL = function (obj: Blob | MediaSource): string {
    if (obj instanceof Blob && obj.type === 'application/dxf') resolveBlob(obj);
    return originalCreate.call(URL, obj);
  };
  try {
    await act(async () => {
      root = createRoot(container);
      root.render(<Harness outline={outline} show={show} markups={markups} onReady={(fn) => { run = fn; }} />);
    });
    let blob: Blob | null = null;
    await act(async () => {
      run!();
      blob = await dxfBlob;
    });
    const bytes = new Uint8Array(await (blob as unknown as Blob).arrayBuffer());
    return parseDxf(new TextDecoder('windows-1252').decode(bytes));
  } finally {
    URL.createObjectURL = originalCreate;
    if (root) await act(async () => { (root as Root).unmount(); });
    container.remove();
  }
}

it('the downloaded DXF retains the Distance markup and matching text (#9296)', async () => {
  const { entities } = await exportDxf(null, false);
  const dimensions = entities.filter(e => e.layer === 'IFC-DIMENSIONS');
  const line = dimensions.find(e => e.kind === 'line' && e.x1 === 1000 && e.x2 === 1005);
  assert.ok(line && line.kind === 'line');
  assert.equal(line.y1, 1998.5);
  assert.equal(line.y2, 1998.5);
  const label = dimensions.find(e => e.kind === 'text');
  assert.ok(label && label.kind === 'text');
  assert.match(label.text, /^5(?:\.0+)? m$/);
  assert.equal(label.x, 1002.5);
});

it('the downloaded DXF uses the 0.13 mm plot pen for dimensions (#12698)', async () => {
  const { entities, layers } = await exportDxf(null, false);
  const lines = entities.filter(e => e.layer === 'IFC-DIMENSIONS' && e.kind === 'line');
  assert.ok(lines.length > 0);
  assert.equal(layers.get('IFC-DIMENSIONS')?.colorNumber, 8);
  assert.ok(lines.every(line => line.colorNumber === 256));
});

it('exports Distance and explicit linear dimensions once each through the same writer (#10020, #10077)', async () => {
  const current: Dimension2D = { id: 'current', a: { x: 0, y: 0 }, b: { x: 2, y: 0 }, offset: 0.5, orientation: 'aligned',
    plane: { axis: 'down', position: 0, flipped: false } };
  const other: Dimension2D = { ...current, id: 'other', text: 'OTHER CUT', plane: { ...current.plane!, position: 10 } };
  const entities = (await exportDxf(null, false, [current, other])).entities.filter(e => e.layer === 'IFC-DIMENSIONS');
  const labels = entities.filter(e => e.kind === 'text');
  assert.equal(labels.length, 2, 'one label per dimension, no duplicate or other-cut writer');
  assert.ok(labels.some(e => e.kind === 'text' && e.text === '2000'));
  assert.ok(labels.some(e => e.kind === 'text' && /^5(?:\.0+)? m$/.test(e.text)));
  assert.equal(entities.filter(e => e.kind === 'line').length, 8, 'five explicit segments and three Distance segments');
});

it('the downloaded DXF carries text boxes, area labels and revision clouds like the SVG (#12678)', async () => {
  // Drawing (x, y) lands at (1000 + x, 2000 - y): the plan reads north-up, shifted back to model coordinates.
  const { entities } = await exportDxf(null, false, [], {
    polygonArea2DResults: [{ id: 'area', points: [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }, { x: 0, y: 2 }], area: 4, perimeter: 8 }],
    textAnnotations2D: [{ id: 'note', position: { x: 1, y: 2 }, text: 'Küche\nTür 12', fontSize: 14,
      color: '#000000', backgroundColor: '#ffffff', borderColor: '#ff0000' }],
    cloudAnnotations2D: [{ id: 'cloud', points: [{ x: 0, y: 0 }, { x: 4, y: 2 }], color: '#E53935', label: 'Rev A' }],
  });
  const on = (layer: string) => entities.filter(e => e.layer === layer);
  const close = (a: number, b: number) => Math.abs(a - b) < 1e-6;

  const area = on('MARKUP-AREA');
  const outline = area.find(e => e.kind === 'polyline');
  assert.ok(outline?.kind === 'polyline' && outline.closed, 'the area outline');
  assert.deepEqual(outline.vertices.map(v => [v.x, v.y]), [[1000, 2000], [1002, 2000], [1002, 1998], [1000, 1998]]);
  const areaLabel = area.find(e => e.kind === 'text');
  assert.ok(areaLabel?.kind === 'text', 'the area label');
  assert.equal(areaLabel.text, formatArea(4));
  assert.ok(close(areaLabel.x, 1001) && close(areaLabel.y, 1999) && close(areaLabel.height, 0.3), '3 mm at 1:100, on the centroid');

  // The box hangs right and down from its anchor on paper, its lines read top to bottom inside it.
  const note = on('MARKUP-TEXT');
  const lines = note.filter(e => e.kind === 'text');
  assert.deepEqual(lines.map(e => e.kind === 'text' && e.text), ['Küche', 'Tür 12'], 'umlauts survive the R12 encoding');
  const [first, second] = lines.map(e => { assert.ok(e.kind === 'text'); return e; });
  assert.ok(close(first.height, 0.25) && close(first.rotationDeg, 0) && first.y > second.y);
  const box = note.find(e => e.kind === 'polyline');
  assert.ok(box?.kind === 'polyline' && box.closed, 'the text box');
  const xs = box.vertices.map(v => v.x), ys = box.vertices.map(v => v.y);
  assert.ok(close(Math.min(...xs), 1001) && close(Math.max(...ys), 1998), 'anchored at the top-left corner');
  assert.ok(Math.min(...ys) < second.y && Math.max(...xs) > first.x && first.x > 1001, 'both lines inside the box');
  assert.equal(box.colorNumber, 1, 'the border keeps its colour');

  const cloud = on('MARKUP-CLOUD');
  const scallops = cloud.find(e => e.kind === 'polyline');
  assert.ok(scallops?.kind === 'polyline' && scallops.closed && scallops.vertices.length > 16, 'the scalloped border');
  assert.ok(scallops.vertices.every(v => v.x <= 1000 + 1e-9 || v.x >= 1004 - 1e-9 || v.y <= 1998 + 1e-9 || v.y >= 2000 - 1e-9),
    'every scallop bulges outward from the rectangle');
  const cloudLabel = cloud.find(e => e.kind === 'text');
  assert.ok(cloudLabel?.kind === 'text' && cloudLabel.text === 'Rev A');
  assert.ok(close(cloudLabel.x, 1002) && close(cloudLabel.y, 1999) && close(cloudLabel.height, 0.3));
});

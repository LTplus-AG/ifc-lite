/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The drawing panel's real DXF download (`handleExportDXF`) carries the
 * markups the SVG export draws: user text boxes, polygon-area measurements
 * and revision clouds, on dedicated layers, sized like the SVG at the drawing
 * scale and mapped by the same plan-section transform as the cut.
 */

import '@/test/setup-dom.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { GraphicOverrideEngine, parseDxf, DEFAULT_SECTION_CONFIG, type Drawing2D, type DxfEntity } from '@ifc-lite/drawing-2d';
import { useViewerStore } from '@/store';
import type { CloudAnnotation2D, PolygonArea2DResult, TextAnnotation2D } from '@/store/slices/drawing2DSlice';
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

const texts: TextAnnotation2D[] = [{
  id: 't1', position: { x: 4, y: 6 }, text: 'Küche\nTür 12', fontSize: 14,
  color: '#000000', backgroundColor: '#ffffff', borderColor: '#000000',
}];
const areas: PolygonArea2DResult[] = [{
  id: 'a1', points: [{ x: 10, y: 10 }, { x: 14, y: 10 }, { x: 14, y: 13 }, { x: 10, y: 13 }], area: 12, perimeter: 14,
}];
const clouds: CloudAnnotation2D[] = [{
  id: 'c1', points: [{ x: 20, y: 20 }, { x: 26, y: 24 }], color: '#E53935', label: 'Änderung',
}];

function Harness({ onReady }: { onReady: (fn: () => void) => void }): null {
  const { handleExportDXF } = useDrawingExport({
    drawing,
    displayOptions: { showHiddenLines: true, scale: 100, showScanSection: false, scanSectionOpacity: 1, scanSectionIncludeInExport: false },
    sectionPlane: { axis: 'down', position: 0, flipped: false },
    activePresetId: null,
    entityColorMap: new Map(),
    overridesEnabled: false,
    overrideEngine: new GraphicOverrideEngine([]),
    measure2DResults: [], polygonArea2DResults: areas, textAnnotations2D: texts, cloudAnnotations2D: clouds,
    sheetEnabled: false, activeSheet: null, dxfUnderlays: [], ifcDataStore: null,
    coordinateInfo: { wasmRtcOffset: { x: 1000, y: 2000, z: 0 }, originShift: { x: 0, y: 0, z: 0 } } as never,
    scanSection: { points: [], outline: { rings: [] } as never },
  });
  onReady(handleExportDXF);
  return null;
}

/** Run the real export and parse the DXF bytes it hands to the download. */
async function exportDxf(): Promise<DxfEntity[]> {
  useViewerStore.setState({ models: new Map() });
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
      root.render(<Harness onReady={(fn) => { run = fn; }} />);
    });
    let blob: Blob | null = null;
    await act(async () => {
      run!();
      blob = await dxfBlob;
    });
    const bytes = new Uint8Array(await (blob as unknown as Blob).arrayBuffer());
    return parseDxf(new TextDecoder('windows-1252').decode(bytes)).entities;
  } finally {
    URL.createObjectURL = originalCreate;
    if (root) await act(async () => { (root as Root).unmount(); });
    container.remove();
  }
}

type Text = Extract<DxfEntity, { kind: 'text' }>;
type Poly = Extract<DxfEntity, { kind: 'polyline' }>;
const near = (a: number, b: number): boolean => Math.abs(a - b) < 1e-6;

describe('useDrawingExport DXF carries text, area and cloud markups', () => {
  it('writes text boxes with umlauts at the SVG size and position, through the plan transform', async () => {
    const entities = await exportDxf();
    const notes = entities.filter((e): e is Text => e.kind === 'text' && e.layer === 'IFC-NOTES');
    assert.deepEqual(notes.map(n => n.text), ['Küche', 'Tür 12']);
    // 2.5 mm at 1:100 = 0.25 m; baseline 1 mm padding + 0.8 * 2.5 mm below the top-left anchor (plan: drawing y runs down).
    const [first, second] = notes;
    assert.ok(near(first.height, 0.25), `height ${first.height}`);
    assert.ok(near(first.x, 4 + 1000 + 0.1) && near(first.y, 2000 - (6 + 0.1 + 0.2)), `${first.x},${first.y}`);
    assert.ok(near(second.y, 2000 - (6 + 0.1 + 0.2 + 0.25 * 1.3)), `${second.y}`);
    const boxes = entities.filter((e): e is Poly => e.kind === 'polyline' && e.layer === 'IFC-NOTES-BOX');
    assert.equal(boxes.length, 1);
    assert.equal(boxes[0].vertices.length, 4);
  });

  it('writes the polygon area outline and its label at the centroid', async () => {
    const entities = await exportDxf();
    const outline = entities.filter((e): e is Poly => e.kind === 'polyline' && e.layer === 'IFC-AREAS');
    assert.equal(outline.length, 1);
    assert.ok(near(outline[0].vertices[0].x, 1010) && near(outline[0].vertices[0].y, 1990));
    const label = entities.find((e): e is Text => e.kind === 'text' && e.layer === 'IFC-AREAS-TEXT');
    assert.equal(label?.text, '12.00 m²');
    assert.ok(label && near(label.height, 0.3) && near(label.x, 1012) && near(label.y, 2000 - 11.5));
  });

  it('writes the cloud border and its umlaut label', async () => {
    const entities = await exportDxf();
    const border = entities.filter((e): e is Poly => e.kind === 'polyline' && e.layer === 'IFC-CLOUDS');
    assert.equal(border.length, 1);
    assert.ok(border[0].vertices.length > 8);
    const label = entities.find((e): e is Text => e.kind === 'text' && e.layer === 'IFC-CLOUDS-TEXT');
    assert.equal(label?.text, 'Änderung');
    assert.ok(label && near(label.x, 1023) && near(label.y, 2000 - 22));
  });
});

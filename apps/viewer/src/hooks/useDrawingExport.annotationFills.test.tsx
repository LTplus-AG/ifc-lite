/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The drawing panel's real SVG and DXF downloads carry the authored
 * `IfcAnnotationFillArea` regions of `drawing.annotationFills` (#12726): the
 * `annotation-fill` layer and the `IFC-ANNOTATION-FILL` polylines, in the same
 * frame as the cut (a plan is mirrored on Y), with a hole kept open.
 */

import '@/test/setup-dom.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { GraphicOverrideEngine, parseDxf, type Drawing2D, type DxfEntity } from '@ifc-lite/drawing-2d';
import { withAnnotationTexts } from '@/lib/drawing/annotation-texts';
import { createDefaultSheet } from '@/store/slices/sheetSlice';
import { waitFor } from '@/test/render.js';
import useDrawingExport from './useDrawingExport.js';

const sq = (x: number, y: number, s: number) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];
const makeDrawing = (scale = 50): Drawing2D => ({
  config: { plane: { axis: 'y', position: 0, flipped: false }, projectionDepth: 10, includeHiddenLines: true, creaseAngle: 30, scale },
  lines: [],
  cutPolygons: [{
    polygon: { outer: sq(1.5, 1.5, 1), holes: [] },
    ifcType: 'IfcWall',
    entityId: 99,
    modelIndex: 0,
    isCut: true,
  }],
  projectionPolygons: [],
  gridSymbols: [{
    entityId: 21, tag: 'A',
    line: { start: { x: 0, y: 9 }, end: { x: 9, y: 9 } },
    bubbles: [{ center: { x: 9.4, y: 9 }, radius: 0.4 }], tagHeight: 0.3,
  }],
  annotationTexts: [{
    entityId: 14, value: 'Room label', at: { x: 3, y: 3 }, height: 0.15,
    direction: { x: 1, y: 0 }, hAlign: 'left', vAlign: 'middle',
  }],
  annotationFills: [
    { polygon: { outer: sq(1, 1, 2), holes: [] }, style: { kind: 'solid', color: '#3366cc' }, entityId: 11 },
    { polygon: { outer: sq(5, 1, 3), holes: [sq(6, 2, 1)] }, style: { kind: 'hatch', color: '#aa0000', angle: 45, spacing: 0.4 }, entityId: 12 },
    { polygon: { outer: sq(1, 6, 2), holes: [] }, style: { kind: 'none' }, entityId: 13 },
  ],
  bounds: { min: { x: 0, y: 0 }, max: { x: 10, y: 10 } },
  stats: { cutLineCount: 0, projectionLineCount: 0, hiddenLineCount: 0, silhouetteLineCount: 0, polygonCount: 1, totalTriangles: 0, processingTimeMs: 0 },
});

type DownloadOptions = { scale?: number; sheetEnabled?: boolean; distantLabel?: boolean };

function Harness({ onReady, scale = 50, sheetEnabled = false, distantLabel = false }: DownloadOptions & {
  onReady: (svg: () => void, dxf: () => void) => void;
}): null {
  const previewDrawing = makeDrawing(scale);
  const drawing = distantLabel ? withAnnotationTexts(previewDrawing, [{
    ownerId: 15, content: 'Distant label', alignment: 'left', x: 100, y: 3, height: 0.15, dirX: 1, dirY: 0,
  }]) : previewDrawing;
  const h = useDrawingExport({
    drawing,
    sheetPlacementDrawing: previewDrawing,
    displayOptions: { showHiddenLines: true, scale, showScanSection: false, scanSectionOpacity: 0, scanSectionIncludeInExport: false },
    sectionPlane: { axis: 'down', position: 50, flipped: false },
    activePresetId: null, entityColorMap: new Map(), overridesEnabled: false, overrideEngine: new GraphicOverrideEngine([]),
    measure2DResults: [], polygonArea2DResults: [], textAnnotations2D: [], cloudAnnotations2D: [],
    sheetEnabled, activeSheet: sheetEnabled ? createDefaultSheet() : null,
    dxfUnderlays: [], ifcDataStore: null, coordinateInfo: undefined, scanSection: { points: [] }, isPinned: false,
  });
  onReady(h.handleExportSVG, h.handleExportDXF);
  return null;
}

async function download(which: 'svg' | 'dxf', opts: DownloadOptions = {}): Promise<string> {
  const container = document.createElement('div'); document.body.appendChild(container);
  let root: Root | null = null; let run: (() => void) | null = null; let blob: Blob | null = null;
  const orig = URL.createObjectURL;
  const type = which === 'svg' ? 'image/svg+xml' : 'application/dxf';
  URL.createObjectURL = function (o: Blob | MediaSource): string { if (o instanceof Blob && o.type === type) blob = o; return orig.call(URL, o); };
  try {
    await act(async () => { root = createRoot(container); root.render(<Harness {...opts} onReady={(svg, dxf) => { run = which === 'svg' ? svg : dxf; }} />); });
    await act(async () => { run!(); });
    await waitFor(() => blob !== null, 'the export finished');
    return new TextDecoder('windows-1252').decode(new Uint8Array(await (blob as unknown as Blob).arrayBuffer()));
  } finally {
    URL.createObjectURL = orig;
    if (root) await act(async () => { (root as Root).unmount(); });
    container.remove();
  }
}

describe('useDrawingExport carries the authored fill areas (#12726)', () => {
  it('the direct SVG has an annotation-fill layer: a solid, one patterned hatch with its hole, an outline-only region', async () => {
    const svg = await download('svg');
    const layer = svg.match(/<g id="annotation-fill">[\s\S]*?\n  <\/g>/)?.[0] ?? '';
    assert.ok(layer, 'the annotation-fill layer is in the file');
    const paths = layer.match(/<path [^>]*>/g) ?? [];
    assert.equal(paths.length, 3);
    assert.match(paths[0], /fill="#3366cc"/);
    assert.match(paths[1], /fill="url\(#annotation-fill-hatch-1\)"/);
    assert.equal((paths[1].match(/M /g) ?? []).length, 2); // the hole stays a ring of its own
    assert.match(paths[2], /fill="none"/);
    assert.equal((layer.match(/<line /g) ?? []).length, 1, 'the hatch is the pattern alone, not also drawn lines');
  });

  it('paints annotation fills between polygon-fills and polygon-outlines and preserves 1:1 outline stroke width', async () => {
    const directSvg = await download('svg', { scale: 1 });
    const fillsIdx = directSvg.indexOf('<g id="polygon-fills">');
    const annotIdx = directSvg.indexOf('<g id="annotation-fill">');
    const outlinesIdx = directSvg.indexOf('<g id="polygon-outlines">');
    assert.ok(fillsIdx >= 0 && annotIdx > fillsIdx && outlinesIdx > annotIdx, 'direct SVG paints annotation-fill between polygon-fills and polygon-outlines');
    const layer = directSvg.match(/<g id="annotation-fill">[\s\S]*?\n  <\/g>/)?.[0] ?? '';
    const nonePath = (layer.match(/<path [^>]*fill="none"[^>]*>/) ?? [])[0] ?? '';
    const strokeWidth = Number(nonePath.match(/stroke-width="([\d.]+)"/)?.[1]);
    assert.ok(strokeWidth > 0 && Math.abs(strokeWidth - 0.0002) < 1e-6, `expected positive 0.0002 model-unit stroke width at 1:1, got ${nonePath}`);

    const sheetSvg = await download('svg', { sheetEnabled: true });
    const sFillsIdx = sheetSvg.indexOf('<g id="polygon-fills">');
    const sAnnotIdx = sheetSvg.indexOf('<g id="annotation-fill">');
    const sOutlinesIdx = sheetSvg.indexOf('<g id="polygon-outlines">');
    assert.ok(sFillsIdx >= 0 && sAnnotIdx > sFillsIdx && sOutlinesIdx > sAnnotIdx, 'sheet SVG paints annotation-fill between polygon-fills and polygon-outlines');
  });

  it('the DXF has the boundaries on IFC-ANNOTATION-FILL, the hole as its own ring', async () => {
    const dxf = await download('dxf');
    const { entities } = parseDxf(dxf);
    const polys = entities.filter((e): e is Extract<DxfEntity, { kind: 'polyline' }> => e.kind === 'polyline' && e.layer === 'IFC-ANNOTATION-FILL');
    assert.equal(polys.length, 4); // solid, hatched outer + hole, outline-only
    assert.ok(polys.every((p) => p.closed));
    assert.ok(entities.some((e) => e.kind === 'text' && e.layer === 'IFC-ANNOTATION-TEXT' && e.text === 'Room label'));
    assert.ok(entities.some((e) => e.kind === 'text' && e.layer === 'IFC-GRID' && e.text === 'A'));
  });

  it('keeps authored labels and grid tags on separate layers in both SVG layouts (#12771)', async () => {
    for (const sheetEnabled of [false, true]) {
      const svg = await download('svg', { sheetEnabled });
      assert.match(svg, /<g id="annotation-text"[^>]*>\s*<text[^>]*>Room label<\/text>/);
      assert.match(svg, /<g id="grid"[^>]*>[\s\S]*?<text[^>]*>A<\/text>/);
    }
  });

  it('keeps unpinned sheet placement when a distant label expands the direct SVG (#12771)', async () => {
    const sheet = await download('svg', { sheetEnabled: true });
    const distantSheet = await download('svg', { sheetEnabled: true, distantLabel: true });
    const cutOutline = /<g id="polygon-outlines">\s*<path d="([^"]+)"/;
    const originalPath = sheet.match(cutOutline)?.[1];
    assert.ok(originalPath, 'the unpinned sheet contains the cut outline');
    assert.equal(distantSheet.match(cutOutline)?.[1], originalPath);
    assert.match(distantSheet, />Distant label<\/text>/);

    const direct = await download('svg', { distantLabel: true });
    const labelX = Number(direct.match(/<text x="([^"]+)"[^>]*>Distant label<\/text>/)?.[1]);
    const viewBox = direct.match(/viewBox="([^"]+)"/);
    assert.ok(viewBox, 'the direct drawing has a viewBox');
    const [minX, , width] = viewBox[1].split(/\s+/).map(Number);
    assert.ok(labelX > minX && labelX < minX + width, 'the direct viewBox contains the distant label');
  });
});

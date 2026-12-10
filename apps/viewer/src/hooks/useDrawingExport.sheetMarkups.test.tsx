/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The user's markups (polygon areas, text boxes, revision clouds) reach the
 * Drawing Sheet SVG and the Sheet PDF drawn from it (#13208): inside the
 * viewport clip, at the paper position the cut geometry under them lands on,
 * sized in paper millimetres. Both SVG layouts tint a cloud's fill with its
 * own colour and keep runs of spaces in user text.
 */

import '@/test/setup-dom.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import * as jspdf from 'jspdf';
import { GraphicOverrideEngine, type Drawing2D } from '@ifc-lite/drawing-2d';
import { createDefaultSheet } from '@/store/slices/sheetSlice';
import { pdfPlainText } from '@/test/pdf-plain-text';
import type { CloudAnnotation2D, PolygonArea2DResult, TextAnnotation2D } from '@/store/slices/drawing2DSlice';
import useDrawingExport, { type UseDrawingExportResult } from './useDrawingExport.js';

/** The markups sit exactly on the cut square, so the cut's outline says where they must land on paper. */
const SQUARE = [{ x: 2, y: 2 }, { x: 4, y: 2 }, { x: 4, y: 4 }, { x: 2, y: 4 }];
const NOTE = 'Fix  this';
const CLOUD_LABEL = 'Rev  B';
const areas: PolygonArea2DResult[] = [{ id: 'area', points: SQUARE, area: 4, perimeter: 8 }];
const texts: TextAnnotation2D[] = [{ id: 'note', position: SQUARE[0], text: NOTE, fontSize: 14, color: '#000000', backgroundColor: '#ffffff', borderColor: '#333333' }];
const clouds: CloudAnnotation2D[] = [{ id: 'cloud', points: [SQUARE[0], SQUARE[2]], color: '#1e88e5', label: CLOUD_LABEL }];

const drawing: Drawing2D = {
  config: { plane: { axis: 'y', position: 0, flipped: false }, projectionDepth: 10, includeHiddenLines: true, creaseAngle: 30, scale: 100 },
  lines: [],
  cutPolygons: [{ polygon: { outer: SQUARE, holes: [] }, ifcType: 'IfcWall', entityId: 7, modelIndex: 0, isCut: true }],
  projectionPolygons: [],
  bounds: { min: { x: 0, y: 0 }, max: { x: 6, y: 6 } },
  stats: { cutLineCount: 0, projectionLineCount: 0, hiddenLineCount: 0, silhouetteLineCount: 0, polygonCount: 1, totalTriangles: 0, processingTimeMs: 0 },
};

function Harness({ sheetEnabled, onReady }: { sheetEnabled: boolean; onReady: (e: UseDrawingExportResult) => void }): null {
  onReady(useDrawingExport({
    drawing,
    displayOptions: { showHiddenLines: true, scale: 100, showScanSection: false, scanSectionOpacity: 0, scanSectionIncludeInExport: false },
    sectionPlane: { axis: 'down', position: 50, flipped: false },
    activePresetId: null, entityColorMap: new Map(), overridesEnabled: false, overrideEngine: new GraphicOverrideEngine([]),
    measure2DResults: [], polygonArea2DResults: areas, textAnnotations2D: texts, cloudAnnotations2D: clouds,
    sheetEnabled, activeSheet: sheetEnabled ? createDefaultSheet() : null,
    dxfUnderlays: [], ifcDataStore: null, coordinateInfo: undefined, scanSection: { points: [] }, isPinned: false,
  }));
  return null;
}

async function withExporter<T>(sheetEnabled: boolean, run: (e: UseDrawingExportResult) => Promise<T>): Promise<T> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  let root: Root | null = null;
  let exporter: UseDrawingExportResult | null = null;
  try {
    await act(async () => {
      root = createRoot(container);
      root.render(<Harness sheetEnabled={sheetEnabled} onReady={(e) => { exporter = e; }} />);
    });
    let out: T | undefined;
    await act(async () => { out = await run(exporter!); });
    return out as T;
  } finally {
    if (root) await act(async () => { (root as Root).unmount(); });
    container.remove();
  }
}

const exportSvg = (sheetEnabled: boolean) => withExporter(sheetEnabled, (e) => e.createSvgArtifact().blob.text());

const numbers = (s: string) => (s.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
const near = (a: number, b: number) => Math.abs(a - b) < 1e-3;

describe('Sheet exports carry the user markups (#13208)', () => {
  it('draws areas, text boxes and clouds inside the clipped viewport group, on the cut they were drawn over', async () => {
    const svg = await exportSvg(true);
    // The clipped group closes with the blank line before the frame.
    const open = svg.indexOf('<g id="drawing-content" clip-path="url(#viewport-clip)">');
    assert.ok(open >= 0, 'the sheet has a clipped drawing-content group');
    const content = svg.slice(open, svg.indexOf('\n  </g>\n\n', open));
    for (const id of ['polygon-area-measurements', 'text-annotations', 'cloud-annotations']) {
      assert.ok(content.includes(`<g id="${id}">`), `${id} is inside the viewport clip`);
    }

    // The cut square's outline is the paper position of SQUARE, vertex by vertex.
    const outline = numbers(content.match(/<g id="polygon-outlines">\s*<path d="([^"]+)"/)?.[1] ?? '');
    assert.equal(outline.length, 8);
    const paper = [0, 2, 4, 6].map((i) => ({ x: outline[i], y: outline[i + 1] }));

    const area = numbers(content.match(/<g id="polygon-area-measurements">\s*<polygon points="([^"]+)"/)?.[1] ?? '');
    assert.equal(area.length, 8);
    paper.forEach((p, i) => assert.ok(near(area[2 * i], p.x) && near(area[2 * i + 1], p.y), `area vertex ${i} on the cut: ${area} vs ${outline}`));

    const box = content.match(/<g id="text-annotations">\s*<rect x="([^"]+)" y="([^"]+)"/);
    assert.ok(box && near(Number(box[1]), paper[0].x) && near(Number(box[2]), paper[0].y), 'the text box is anchored at its drawing position');

    const cloud = numbers(content.match(/<g id="cloud-annotations">\s*<path d="([^"]+)"/)?.[1] ?? '');
    // `M x y` then `A r r 0 0 sweep x y` per scallop: the endpoints run around the rectangle's corners.
    const ends = [{ x: cloud[0], y: cloud[1] }];
    for (let i = 2; i + 6 < cloud.length; i += 7) ends.push({ x: cloud[i + 5], y: cloud[i + 6] });
    const xs = paper.map((p) => p.x); const ys = paper.map((p) => p.y);
    assert.ok(near(Math.min(...ends.map((p) => p.x)), Math.min(...xs)) && near(Math.max(...ends.map((p) => p.x)), Math.max(...xs)), 'the cloud spans the cut in x');
    assert.ok(near(Math.min(...ends.map((p) => p.y)), Math.min(...ys)) && near(Math.max(...ends.map((p) => p.y)), Math.max(...ys)), 'the cloud spans the cut in y');
  });

  it('sizes the markups in paper millimetres', async () => {
    const svg = await exportSvg(true);
    const note = svg.match(/<text [^>]*font-size="([^"]+)"[^>]*>Fix {2}this<\/text>/);
    assert.ok(note && near(Number(note[1]), 2.5), `the note is 2.5 mm tall on paper: ${note?.[0]}`);
    const area = svg.match(/<polygon [^>]*stroke-width="([^"]+)" stroke-dasharray="([^"]+)"/);
    assert.ok(area, 'the area outline is drawn');
    assert.ok(near(Number(area[1]), 0.3), `the area outline is 0.3 mm wide: ${area[0]}`);
    assert.deepEqual(numbers(area[2]), [1, 0.5]);
  });

  it('tints the cloud fill with the cloud colour and keeps spaces in user text, in both SVG layouts', async () => {
    for (const sheetEnabled of [false, true]) {
      const svg = await exportSvg(sheetEnabled);
      const layout = sheetEnabled ? 'sheet' : 'direct';
      assert.match(svg, /<g id="cloud-annotations">\s*<path [^>]*fill="#1e88e5" fill-opacity="0.05" stroke="#1e88e5"/, `${layout}: cloud fill`);
      assert.match(svg, /<text [^>]*xml:space="preserve">Fix {2}this<\/text>/, `${layout}: note keeps its spaces`);
      assert.match(svg, /<text [^>]*xml:space="preserve">Rev {2}B<\/text>/, `${layout}: cloud label keeps its spaces`);
    }
  });

  it('prints the note and the cloud label in the Sheet PDF with their spaces', async () => {
    // svg2pdf's Node entry looks for its jsPDF dependency on the DOM window.
    const pdfWindow = window as Window & { jspdf?: typeof jspdf };
    const prior = pdfWindow.jspdf;
    pdfWindow.jspdf = jspdf;
    try {
      const raw = await withExporter(true, async (e) => pdfPlainText(new Uint8Array(await (await e.createPdfArtifact()).blob.arrayBuffer())));
      const shown = [...raw.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map((m) => m[1].replace(/\\(.)/g, '$1'));
      assert.ok(shown.includes(NOTE), `the note is printed: ${JSON.stringify(shown)}`);
      assert.ok(shown.includes(CLOUD_LABEL), 'the cloud label is printed');
    } finally {
      pdfWindow.jspdf = prior;
    }
  });
});

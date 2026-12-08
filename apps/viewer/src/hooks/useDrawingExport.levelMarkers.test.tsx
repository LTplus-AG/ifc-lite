/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Non-sheet SVG export (`generateExportSVG`) and non-sheet vector PDF export
 * (`createPdfArtifact`) must both emit `Drawing2D.levelMarkers` at their
 * physical `paperMm` sizes, keeping symbol non-encroachment and full label
 * bounds inside the SVG viewBox / PDF page even when exported at a different
 * scale than the drawing was built for (e.g. 1:100 -> 1:200).
 */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  DEFAULT_SECTION_CONFIG,
  GraphicOverrideEngine,
  type Drawing2D,
  type LevelMarker,
} from '@ifc-lite/drawing-2d';
import useDrawingExport from './useDrawingExport.js';

const PT_PER_MM = 72 / 25.4;

function makeMarker(name: string, elevation: number, y: number, label: string): LevelMarker {
  // Built at 1:100 for drawing min.x = 0, max.x = 12: symbol = 0.3 m (3 mm), text = 0.25 m (2.5 mm).
  const topY = y + 0.3 * 0.866;
  return {
    name,
    elevation,
    y,
    label,
    line: { start: { x: -0.45, y }, end: { x: 12, y } },
    symbol: [
      { start: { x: -0.45, y: topY }, end: { x: -0.15, y: topY } },
      { start: { x: -0.15, y: topY }, end: { x: -0.3, y } },
      { start: { x: -0.3, y }, end: { x: -0.45, y: topY } },
    ],
    text: { at: { x: -0.6, y }, heightM: 0.25, value: label },
    paperMm: { symbol: 3, text: 2.5 },
  };
}

function buildMarkedDrawing(axis: 'front' | 'side'): Drawing2D {
  const markers = [
    makeMarker('Ground', 0, 0, 'Ground ±0.00'),
    makeMarker('First', 3.1, 3.1, 'First +3.10'),
  ];
  return {
    config: {
      ...DEFAULT_SECTION_CONFIG,
      plane: { axis: axis === 'side' ? 'x' : 'z', position: 0, flipped: false },
      scale: 100,
    },
    lines: [
      {
        line: { start: { x: 0, y: 0 }, end: { x: 12, y: 0 } },
        category: 'cut',
        visibility: 'visible',
        entityId: 1,
        ifcType: 'IfcWall',
        modelIndex: 0,
        depth: 0,
      },
      {
        line: { start: { x: 0, y: 0 }, end: { x: 0, y: 6 } },
        category: 'cut',
        visibility: 'visible',
        entityId: 1,
        ifcType: 'IfcWall',
        modelIndex: 0,
        depth: 0,
      },
    ],
    cutPolygons: [],
    projectionPolygons: [],
    levelMarkers: markers,
    // Bounds widened for 1:100 (symbol = 0.3 m, label ~ 1.8 m); 1:200 export needs 2x the metre overhang.
    bounds: { min: { x: -2.55, y: -0.125 }, max: { x: 12, y: 6 } },
    stats: {
      cutLineCount: 2,
      projectionLineCount: 0,
      hiddenLineCount: 0,
      silhouetteLineCount: 0,
      polygonCount: 0,
      totalTriangles: 0,
      processingTimeMs: 0,
    },
  };
}

type Handlers = ReturnType<typeof useDrawingExport>;

const mounted: Array<{ root: Root; container: HTMLElement }> = [];

function mountHandlers(
  drawing: Drawing2D,
  axis: 'front' | 'side',
  displayScale: number,
): Handlers {
  let handlers!: Handlers;
  function Harness(): null {
    handlers = useDrawingExport({
      drawing,
      displayOptions: {
        showHiddenLines: true,
        scale: displayScale,
        showScanSection: false,
        scanSectionOpacity: 0,
        scanSectionIncludeInExport: false,
      },
      sectionPlane: { axis, position: 50, flipped: false },
      activePresetId: null,
      entityColorMap: new Map(),
      overridesEnabled: false,
      overrideEngine: new GraphicOverrideEngine([]),
      measure2DResults: [],
      polygonArea2DResults: [],
      textAnnotations2D: [],
      cloudAnnotations2D: [],
      sheetEnabled: false,
      activeSheet: null,
      dxfUnderlays: [],
      ifcDataStore: null,
      coordinateInfo: undefined,
      scanSection: { points: [] },
    });
    return null;
  }
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(<Harness />));
  mounted.push({ root, container });
  return handlers;
}

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
});

async function captureSvgExport(
  axis: 'front' | 'side',
  exportScale: number,
  drawingOverride?: Drawing2D,
): Promise<string> {
  const blobs: Blob[] = [];
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;
  const origClick = HTMLAnchorElement.prototype.click;
  URL.createObjectURL = ((blob: Blob) => {
    blobs.push(blob);
    return 'blob:test-svg';
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = () => {};
  HTMLAnchorElement.prototype.click = () => {};
  try {
    const handlers = mountHandlers(drawingOverride ?? buildMarkedDrawing(axis), axis, exportScale);
    handlers.handleExportSVG();
    assert.equal(blobs.length, 1, 'expected handleExportSVG to emit one SVG blob');
    return await blobs[0].text();
  } finally {
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
    HTMLAnchorElement.prototype.click = origClick;
  }
}

describe('useDrawingExport non-sheet level markers (#12707)', () => {
  it('emits paper-mm level markers inside the viewBox for non-sheet SVG export at 1:200', async () => {
    for (const axis of ['front', 'side'] as const) {
      const svg = await captureSvgExport(axis, 200);
      assert.ok(svg.includes('id="level-markers"'), `${axis}: missing level-markers group in non-sheet SVG`);
      assert.ok(!svg.includes('inkscape:'), `${axis}: non-sheet SVG must not emit unbound inkscape namespace attributes`);

      const vbMatch = /viewBox="([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)"/.exec(svg);
      assert.ok(vbMatch, `${axis}: missing viewBox`);
      const [vbX, vbY, vbW, vbH] = vbMatch.slice(1).map(Number);

      const layerMatch = /<g id="level-markers"[^>]*>([\s\S]*?)\n  <\/g>/.exec(svg);
      assert.ok(layerMatch, `${axis}: could not extract level-markers layer`);
      const layer = layerMatch[1];

      // 1:200 => 5 mm per model metre (1 model unit = 5 mm on paper).
      const mmPerUnit = 1000 / 200;
      const texts = [...layer.matchAll(/<text x="([-\d.]+)" y="([-\d.]+)"[^>]*font-size="([\d.]+)"[^>]*text-anchor="(start|end)"[^>]*>([^<]+)<\/text>/g)];
      assert.equal(texts.length, 2, `${axis}: expected 2 level marker labels`);
      assert.deepEqual(texts.map((m) => m[5]), ['Ground ±0.00', 'First +3.10']);

      for (const [, xs, ys, fs, anchor, label] of texts) {
        const [x, y, fontSize] = [Number(xs), Number(ys), Number(fs)];
        assert.equal(anchor, axis === 'side' ? 'start' : 'end', `${axis}: wrong text-anchor`);
        assert.ok(Math.abs(fontSize * mmPerUnit - 2.5) < 1e-2, `${axis}: expected 2.5 mm label, got ${fontSize * mmPerUnit} mm`);
        const width = label.length * fontSize * 0.6;
        const minX = anchor === 'end' ? x - width : x;
        const maxX = anchor === 'end' ? x : x + width;
        assert.ok(minX >= vbX - 1e-3, `${axis}: label left ${minX} clipped outside viewBox minX ${vbX}`);
        assert.ok(maxX <= vbX + vbW + 1e-3, `${axis}: label right ${maxX} clipped outside viewBox maxX ${vbX + vbW}`);
        assert.ok(y - fontSize / 2 >= vbY - 1e-3, `${axis}: label top clipped outside viewBox`);
        assert.ok(y + fontSize / 2 <= vbY + vbH + 1e-3, `${axis}: label bottom clipped outside viewBox`);
      }

      const groundGroup = /<g data-level="Ground"[^>]*>([\s\S]*?)<\/g>/.exec(layer)![1];
      const lines = [...groundGroup.matchAll(/<line x1="([-\d.]+)" y1="([-\d.]+)" x2="([-\d.]+)" y2="([-\d.]+)"/g)].map((m) => m.slice(1).map(Number));
      assert.equal(lines.length, 4, `${axis}: expected datum + 3 symbol lines`);
      // lines[1] is [left, right] of symbol triangle -> 3 mm on paper = 0.6 m at 1:200.
      const symbolWidthMm = Math.abs(lines[1][0] - lines[1][2]) * mmPerUnit;
      assert.ok(Math.abs(symbolWidthMm - 3) < 1e-2, `${axis}: expected 3 mm symbol, got ${symbolWidthMm} mm`);
      // Drawing edge is at x = 0; symbol must stay strictly outside (0.3 m = 1.5 mm clear).
      const symbolMinX = Math.min(lines[1][0], lines[1][2]);
      const symbolMaxX = Math.max(lines[1][0], lines[1][2]);
      if (axis === 'front') {
        assert.ok(symbolMaxX <= -0.29, `${axis}: symbol encroached into drawing (${symbolMaxX})`);
      } else {
        assert.ok(symbolMinX >= 0.29, `${axis}: symbol encroached into drawing (${symbolMinX})`);
      }
      for (const [x1, y1, x2, y2] of lines) {
        for (const x of [x1, x2]) {
          assert.ok(x >= vbX - 1e-3 && x <= vbX + vbW + 1e-3, `${axis}: line x=${x} outside viewBox`);
        }
        for (const y of [y1, y2]) {
          assert.ok(y >= vbY - 1e-3 && y <= vbY + vbH + 1e-3, `${axis}: line y=${y} outside viewBox`);
        }
      }
    }
  });

  it('draws vector paper-mm level markers inside the page for non-sheet PDF export at 1:200', async () => {
    for (const axis of ['front', 'side'] as const) {
      const handlers = mountHandlers(buildMarkedDrawing(axis), axis, 200);
      const artifact = await handlers.createPdfArtifact(200);
      const pdf = new TextDecoder('latin1').decode(await artifact.blob.arrayBuffer());

      // Non-sheet PDF stays pure vector (no raster image XObject).
      assert.doesNotMatch(pdf, /\/Subtype\s+\/Image/, `${axis}: non-sheet PDF must stay pure vector`);

      const boxMatch = /\/MediaBox\s*\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]/.exec(pdf);
      assert.ok(boxMatch, `${axis}: missing MediaBox in PDF`);
      const pageWidthMm = Number(boxMatch[3]) / PT_PER_MM;
      const pageHeightMm = Number(boxMatch[4]) / PT_PER_MM;

      // Real PDF text operators for both storeys (latin1 keeps WinAnsi `±` as 0xB1).
      assert.ok(pdf.includes('(Ground \u00b10.00) Tj'), `${axis}: missing Ground ±0.00 text in PDF`);
      assert.ok(pdf.includes('(First +3.10) Tj'), `${axis}: missing First +3.10 text in PDF`);

      // Font size matches 2.5 mm (~7.09 pt) and every text placement lies inside the page.
      const textBlocks = [...pdf.matchAll(/BT[\s\S]*?\/F\d+\s+([\d.]+)\s+Tf[\s\S]*?([-\d.]+)\s+([-\d.]+)\s+Td\s*\(([^)]+)\)\s*Tj[\s\S]*?ET/g)];
      const levelTexts = textBlocks.filter((m) => m[4] === 'Ground \u00b10.00' || m[4] === 'First +3.10');
      assert.equal(levelTexts.length, 2, `${axis}: expected 2 level marker text blocks in PDF`);
      for (const [, tfPt, txPt, tyPt] of levelTexts) {
        const fontMm = Number(tfPt) / PT_PER_MM;
        const xMm = Number(txPt) / PT_PER_MM;
        const yMm = Number(tyPt) / PT_PER_MM;
        assert.ok(Math.abs(fontMm - 2.5) < 0.05, `${axis}: expected 2.5 mm font size, got ${fontMm} mm`);
        assert.ok(xMm >= 0 && xMm <= pageWidthMm, `${axis}: PDF text x=${xMm} outside [0, ${pageWidthMm}]`);
        assert.ok(yMm >= 0 && yMm <= pageHeightMm, `${axis}: PDF text y=${yMm} outside [0, ${pageHeightMm}]`);
      }

      // Vector line segments include the 3 mm horizontal symbol top bar and stay inside the page.
      const segs = [...pdf.matchAll(/([-\d.]+)\s+([-\d.]+)\s+m\s+([-\d.]+)\s+([-\d.]+)\s+l\b/g)].map((m) => ({
        x1: Number(m[1]) / PT_PER_MM,
        y1: Number(m[2]) / PT_PER_MM,
        x2: Number(m[3]) / PT_PER_MM,
        y2: Number(m[4]) / PT_PER_MM,
      }));
      const symbolTops = segs.filter(
        (s) => Math.abs(s.y1 - s.y2) < 1e-2 && Math.abs(Math.abs(s.x2 - s.x1) - 3) < 0.05,
      );
      assert.ok(symbolTops.length >= 2, `${axis}: expected at least two 3 mm symbol top bars in PDF, found ${symbolTops.length}`);
      for (const s of segs) {
        assert.ok(s.x1 >= -0.1 && s.x1 <= pageWidthMm + 0.1 && s.x2 >= -0.1 && s.x2 <= pageWidthMm + 0.1, `${axis}: PDF line X outside page`);
        assert.ok(s.y1 >= -0.1 && s.y1 <= pageHeightMm + 0.1 && s.y2 >= -0.1 && s.y2 <= pageHeightMm + 0.1, `${axis}: PDF line Y outside page`);
      }
    }
  });

  it('keeps long CJK storey names inside the non-sheet SVG viewBox', async () => {
    const cjkName = '一'.repeat(80);
    const label = `${cjkName} ±0.00`;
    const d: Drawing2D = {
      ...buildMarkedDrawing('front'),
      geometryBounds: { min: { x: 0, y: 0 }, max: { x: 12, y: 6 } },
      levelMarkers: [makeMarker(cjkName, 0, 0, label)],
    };
    const svg = await captureSvgExport('front', 100, d);
    const vbMatch = /viewBox="([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)"/.exec(svg);
    assert.ok(vbMatch, 'missing viewBox');
    const vbX = Number(vbMatch[1]);
    const textMatch = /<text x="([-\d.]+)" y="([-\d.]+)"[^>]*font-size="([\d.]+)"[^>]*text-anchor="(start|end)"[^>]*>([^<]+)<\/text>/.exec(
      /<g id="level-markers"[^>]*>([\s\S]*?)<\/g>\s*<\/svg>/.exec(svg)?.[1] ?? '',
    );
    assert.ok(textMatch, 'missing CJK level marker text');
    assert.equal(textMatch[5], label, 'SVG must preserve original CJK storey name');
    const anchorX = Number(textMatch[1]);
    const fontSize = Number(textMatch[3]);
    // 80 full-width CJK ideographs (1.0 em each) + ' ±0.00' (~3.1 em) at fontSize = 0.25 m -> ~20.78 m.
    const cjkLabelWidthM = (80 * 1.0 + 3.1) * fontSize;
    assert.ok(
      anchorX - cjkLabelWidthM >= vbX - 1e-3,
      `CJK label left (${anchorX - cjkLabelWidthM}) clipped outside viewBox minX (${vbX})`,
    );
  });

  it('writes a storey name with line breaks as one PDF text line', async () => {
    // #12760: jsPDF splits text at each line feed, so a raw multi-line name would print as stacked lines the page was not sized for.
    // Loaded here, not at the top, so the file still loads on main, which lacks it (revert oracle).
    const { withLevelMarkers } = await import('@ifc-lite/drawing-2d');
    const d = withLevelMarkers(buildMarkedDrawing('front'), [{ name: 'Upper\nGround\r\nFloor', elevation: 0, y: 0 }]);
    const artifact = await mountHandlers(d, 'front', 100).createPdfArtifact(100);
    const pdf = new TextDecoder('latin1').decode(await artifact.blob.arrayBuffer());
    assert.ok(pdf.includes('(Upper Ground Floor \u00b10.00) Tj'), 'expected the label as one PDF text line');
  });

  it('sizes the vector PDF page from the expanded printable label when symbols transliterate', async () => {
    const name = '∞'.repeat(8);
    const rawLabel = `${name} ±0.00`;
    const printedLabel = `${'infinity'.repeat(8)} \u00b10.00`;
    const d: Drawing2D = {
      ...buildMarkedDrawing('front'),
      geometryBounds: { min: { x: 0, y: 0 }, max: { x: 12, y: 6 } },
      levelMarkers: [makeMarker(name, 0, 0, rawLabel)],
    };
    const handlers = mountHandlers(d, 'front', 100);
    const artifact = await handlers.createPdfArtifact(100);
    const pdf = new TextDecoder('latin1').decode(await artifact.blob.arrayBuffer());
    const boxMatch = /\/MediaBox\s*\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]/.exec(pdf);
    assert.ok(boxMatch, 'missing MediaBox');
    const pageWidthMm = Number(boxMatch[3]) / PT_PER_MM;

    const textBlock = [...pdf.matchAll(/BT[\s\S]*?\/F\d+\s+([\d.]+)\s+Tf[\s\S]*?([-\d.]+)\s+([-\d.]+)\s+Td\s*\(([^)]+)\)\s*Tj[\s\S]*?ET/g)]
      .find((m) => m[4] === printedLabel);
    assert.ok(textBlock, 'expected transliterated infinity label in vector PDF');
    // jsPDF right-aligns by shifting Td X to the text's left start; that start must stay inside the page.
    const leftXMm = Number(textBlock[2]) / PT_PER_MM;
    assert.ok(leftXMm >= 0 && leftXMm < pageWidthMm, `expanded PDF label start x=${leftXMm} mm fell outside [0, ${pageWidthMm}]`);
    assert.ok(artifact.warnings.length > 0, 'expected transliteration notice in PDF export warnings');
  });

  it('warns through the export warning path when vector PDF replaces non-ASCII storey names with ?', async () => {
    const d: Drawing2D = {
      ...buildMarkedDrawing('front'),
      geometryBounds: { min: { x: 0, y: 0 }, max: { x: 12, y: 6 } },
      levelMarkers: [
        makeMarker('一階', 0, 0, '一階 ±0.00'),
        makeMarker('二階', 3.1, 3.1, '二階 +3.10'),
      ],
    };
    const svg = await captureSvgExport('front', 100, d);
    assert.ok(svg.includes('一階 ±0.00') && svg.includes('二階 +3.10'), 'SVG export must preserve CJK storey names');

    const handlers = mountHandlers(d, 'front', 100);
    const artifact = await handlers.createPdfArtifact(100);
    assert.ok(artifact.warnings.length > 0, 'vector PDF must report CJK character replacement in artifact.warnings');
    assert.match(artifact.warnings.join('\n'), /replaced by "\?"/, 'warning must explain ? substitution');
    assert.match(artifact.warnings.join('\n'), /SVG/i, 'warning must advise SVG export to preserve storey names');
  });
});

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { exportToSVG } from './svg-exporter.js';
import { exportToDXF } from './dxf-exporter.js';
import { createAnnotationTextLayer } from './svg-annotation-text.js';
import { parseDxf } from './dxf/parser.js';
import { DEFAULT_SECTION_CONFIG, type AnnotationText, type Drawing2D } from './types.js';
import type { DxfTextEntity } from './dxf/types.js';

const drawing = (annotationTexts?: AnnotationText[]): Drawing2D => ({
  config: { ...DEFAULT_SECTION_CONFIG, plane: { axis: 'y', position: 0, flipped: false }, scale: 100 },
  lines: [], cutPolygons: [], projectionPolygons: [], annotationTexts,
  bounds: { min: { x: 0, y: 0 }, max: { x: 10, y: 10 } },
  stats: { cutLineCount: 0, projectionLineCount: 0, hiddenLineCount: 0, silhouetteLineCount: 0, polygonCount: 0, totalTriangles: 0, processingTimeMs: 0 },
});

const label: AnnotationText = {
  at: { x: 5, y: 5 }, value: 'HELLO PLAN', height: 0.175, direction: { x: 1, y: 0 }, hAlign: 'left', vAlign: 'bottom',
};

describe('annotation text channel', () => {
  it('DXF: TEXT on IFC-ANNOTATION-TEXT with height, alignment and the baseline angle, umlauts intact', () => {
    // Drawing Y runs down the sheet on a plan, so a baseline (1, 1) is 45 deg clockwise on paper, -45 deg in the Y-up DXF.
    const dxf = exportToDXF(drawing([
      label,
      { ...label, at: { x: 1, y: 2 }, value: 'Küche', direction: { x: 1, y: 1 }, hAlign: 'center', vAlign: 'middle' },
    ]));
    const texts = parseDxf(dxf).entities.filter((e): e is DxfTextEntity => e.kind === 'text');
    expect(texts.map((t) => t.layer)).toEqual(['IFC-ANNOTATION-TEXT', 'IFC-ANNOTATION-TEXT']);
    expect([texts[0].text, texts[0].height, texts[0].x, texts[0].y]).toEqual(['HELLO PLAN', 0.175, 5, -5]);
    expect([texts[0].hAlign, texts[0].vAlign, texts[0].rotationDeg]).toEqual(['left', 'bottom', 0]);
    expect(texts[1].text).toBe('Küche');
    expect([texts[1].hAlign, texts[1].vAlign]).toEqual(['center', 'middle']);
    expect(texts[1].rotationDeg).toBeCloseTo(-45, 9);
  });

  it('DXF: the text height follows the output scale of coordinateTransform, like its position', () => {
    const doubled = exportToDXF(drawing([label]), { coordinateTransform: (p) => ({ x: 2 * p.x, y: 2 * p.y }) });
    const [t] = parseDxf(doubled).entities.filter((e): e is DxfTextEntity => e.kind === 'text');
    expect(t.height).toBeCloseTo(0.35, 9);
    expect([t.x, t.y]).toEqual([10, -10]);
    // A rotated baseline scales across the baseline, not along the x axis.
    const turned = exportToDXF(drawing([{ ...label, direction: { x: 0, y: 1 } }]), { coordinateTransform: (p) => ({ x: 3 * p.x, y: p.y }) });
    const [u] = parseDxf(turned).entities.filter((e): e is DxfTextEntity => e.kind === 'text');
    expect(u.height).toBeCloseTo(0.175 * 3, 9);
    // A diagonal baseline under non-uniform scale preserves perpendicular height (area / mapped baseline length).
    const diag = exportToDXF(drawing([{ ...label, height: 1, direction: { x: 1, y: 1 } }]), { coordinateTransform: (p) => ({ x: 3 * p.x, y: p.y }) });
    const [d] = parseDxf(diag).entities.filter((e): e is DxfTextEntity => e.kind === 'text');
    expect(d.height).toBeCloseTo(3 / Math.sqrt(5), 5);
  });

  it('DXF and SVG write nothing without texts', () => {
    expect(exportToDXF(drawing())).not.toContain('IFC-ANNOTATION-TEXT');
    expect(exportToSVG(drawing())).not.toContain('annotation-text');
    expect(exportToSVG(drawing([]))).not.toContain('annotation-text');
  });

  it('SVG: an annotation-text layer sized by the output scale, anchored per alignment', () => {
    const svg = exportToSVG(drawing([label]));
    const layer = svg.match(/<g id="annotation-text"[^>]*>([^]*?)<\/g>/);
    expect(layer).not.toBeNull();
    expect(layer![1]).toContain('>HELLO PLAN</text>');
    expect(layer![1]).toContain('text-anchor="start"');
    expect(layer![1]).toContain('dominant-baseline="text-after-edge"');
    // At 1:100 one metre is 10 sheet mm: anchors a unit apart sit 10 mm apart and 0.175 m glyphs are 1.75 mm.
    const two = exportToSVG(drawing([{ ...label, at: { x: 0, y: 0 } }, { ...label, at: { x: 1, y: 0 } }]));
    const xs = [...two.matchAll(/<text x="([-\d.]+)"/g)].map((m) => Number(m[1]));
    expect(xs[1] - xs[0]).toBeCloseTo(10, 6);
    expect(Number(layer![1].match(/font-size="([\d.]+)"/)![1])).toBeCloseTo(1.75, 6);
  });

  it('layer: the glyph height scales across the baseline, not along it', () => {
    // #12771 review: the height followed the stretch along the baseline.
    const stretch = (p: { x: number; y: number }) => ({ x: 3 * p.x, y: p.y });
    const sizeOf = (direction: { x: number; y: number }, map = stretch) =>
      Number(createAnnotationTextLayer([{ ...label, height: 1, direction }], map).match(/font-size="([\d.]+)"/)![1]);
    // Along the baseline the stretch only widens the line; across it, it scales the height.
    expect(sizeOf({ x: 1, y: 0 })).toBe(1);
    expect(sizeOf({ x: 0, y: 1 })).toBe(3);
    // A diagonal baseline: mapped area over mapped baseline length, as the DXF writer does.
    expect(sizeOf({ x: 1, y: 1 })).toBeCloseTo(3 / Math.sqrt(5), 3);
    // A mirror keeps the size.
    expect(sizeOf({ x: 1, y: 0 }, (p) => ({ x: p.x, y: -p.y }))).toBe(1);
    // A map that collapses the baseline leaves no line to write on.
    expect(createAnnotationTextLayer([label], (p) => ({ x: 0, y: p.y }))).toBe('');
  });

  it('SVG fits distant annotation text and fill to the page when geometryBounds is set (#12771)', () => {
    const marked = drawing([{ ...label, at: { x: 100, y: 5 } }]);
    const svg = exportToSVG({
      ...marked,
      geometryBounds: marked.bounds,
      bounds: { min: { x: -110, y: 0 }, max: { x: 110, y: 10 } },
      annotationFills: [{
        polygon: { outer: [{ x: -100, y: 3 }, { x: -100, y: 6 }, { x: -97, y: 3 }], holes: [] },
        style: { kind: 'solid', color: '#000000' },
      }],
    });
    const textX = Number(svg.match(/<g id="annotation-text"[^>]*>\s*<text x="([\d.-]+)"/)?.[1]);
    const fillX = Number(svg.match(/<g id="annotation-fill"[^>]*>\s*<path d="M ([\d.-]+)/)?.[1]);
    expect(textX).toBeGreaterThan(20);
    expect(textX).toBeLessThan(400);
    expect(fillX).toBeGreaterThanOrEqual(20);
    expect(fillX).toBeLessThan(textX);
  });

  it('layer: rotation follows the mapped baseline, escapes markup, preserves authored whitespace, skips blanks', () => {
    const svg = createAnnotationTextLayer([
      { ...label, value: 'A<B & "C"', direction: { x: 0, y: 1 } },
      { ...label, value: 'A   B', direction: { x: 1, y: 0 } },
      { ...label, value: '   ' },
    ], (p) => ({ x: p.x * 2, y: p.y * 2 }));
    expect(svg).toContain('xml:space="preserve"');
    expect(svg).toContain('A&lt;B &amp; &quot;C&quot;');
    expect(svg).toContain('>A   B</text>');
    expect(svg).toContain('rotate(90.000 10.000 10.000)');
    expect(svg).toContain('font-size="0.350"');
    expect(svg.match(/<text /g)).toHaveLength(2);
  });

  it('SVG and DXF preserve authored text colour and fall back to black when absent', () => {
    const redLabel: AnnotationText = { ...label, value: 'RED', color: '#ff0000' };
    const svg = exportToSVG(drawing([redLabel, label]));
    const texts = svg.match(/<text [^>]*>[^<]*<\/text>/g) ?? [];
    expect(texts).toHaveLength(2);
    expect(texts[0]).toContain('fill="#ff0000"');
    expect(texts[1]).not.toContain('fill=');

    const dxfTexts = parseDxf(exportToDXF(drawing([redLabel, label]))).entities
      .filter((e): e is DxfTextEntity => e.kind === 'text');
    expect(dxfTexts).toHaveLength(2);
    expect(dxfTexts[0].colorNumber).toBe(1); // ACI 1 = #ff0000
    expect(dxfTexts[1].colorNumber).not.toBe(1);
  });

  it('SVG: preserves small positive model-space font sizes, anchors, and rotation pivots without changing ordinary text', () => {
    const svg = createAnnotationTextLayer([
      { ...label, value: 'TINY', at: { x: 0.0004, y: 0.0004 }, height: 0.0001, direction: { x: 0, y: 1 } },
      { ...label, value: 'SMALL', height: 0.00035 },
      { ...label, value: 'NORMAL', height: 0.35 },
    ], (p) => p);
    const sizes = [...svg.matchAll(/font-size="([\d.]+)"/g)].map((m) => m[1]);
    expect(sizes).toEqual(['0.000100', '0.000350', '0.350']);
    expect(svg).toContain('x="0.000400" y="0.000400" font-size="0.000100"');
    expect(svg).toContain('rotate(90.000 0.000400 0.000400)');
    expect(svg).toContain('x="5.000" y="5.000" font-size="0.350"');
  });
});

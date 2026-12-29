/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { validateXML } from 'xmllint-wasm';
import { exportToDXF } from './dxf-exporter.js';
import { parseDxf } from './dxf/parser.js';
import type { DxfPolylineEntity } from './dxf/types.js';
import { exportToSVG } from './svg-exporter.js';
import { DEFAULT_SECTION_CONFIG, type Drawing2D } from './types.js';
// A namespace import, so the file still loads against a revision without the export.
import * as d2d from './index.js';

// These tests enter through the SVG and DXF exporters with a hand-built `gridSymbols` field,
// so they load against any revision of the package. The placement rules (plan, section,
// crossing, dedupe) are covered end to end by the viewer's useDrawingGeneration.grid test.

const R = 0.4;
/** Axis "A" along X at y = 3, 0..10 m, with a bubble just past each end. */
const symbolA = {
  entityId: 7,
  tag: 'A',
  line: { start: { x: 0, y: 3 }, end: { x: 10, y: 3 } },
  bubbles: [{ center: { x: -R, y: 3 }, radius: R }, { center: { x: 10 + R, y: 3 }, radius: R }],
  tagHeight: R,
};

const planWithGrid = (): Drawing2D => ({
  config: { ...DEFAULT_SECTION_CONFIG, plane: { axis: 'y', position: 0, flipped: false }, scale: 100 },
  lines: [{ line: { start: { x: 0, y: 0 }, end: { x: 5, y: 0 } }, category: 'cut', visibility: 'visible', entityId: 1, ifcType: 'IfcWall', modelIndex: 0, depth: 0 }],
  cutPolygons: [],
  projectionPolygons: [],
  bounds: { min: { x: -2 * R, y: 0 }, max: { x: 10 + 2 * R, y: 3 + R } },
  stats: { cutLineCount: 1, projectionLineCount: 0, hiddenLineCount: 0, silhouetteLineCount: 0, polygonCount: 0, totalTriangles: 0, processingTimeMs: 0 },
  gridSymbols: [symbolA],
});

const withoutGrid = (): Drawing2D => ({ ...planWithGrid(), gridSymbols: undefined });

describe('grid symbols in the exports (#12776)', () => {
  it('SVG carries the axis chain-dotted, its bubbles and its tag in a grid layer', () => {
    const svg = exportToSVG(planWithGrid());
    const layer = svg.match(/<g id="grid"[\s\S]*?\n {2}<\/g>/);
    expect(layer, 'a grid layer').not.toBeNull();
    expect(layer![0]).toContain('data-entity-id="7"');
    expect(layer![0]).toMatch(/<line [^>]*stroke-dasharray="[\d. ]+ [\d. ]+ [\d. ]+ [\d. ]+"/);
    expect(layer![0].match(/<circle /g)).toHaveLength(2);
    expect(layer![0].match(/>A<\/text>/g)).toHaveLength(2);
    expect(svg.replace(layer![0], '')).not.toContain('>A</text>');
  });

  it('SVG with a grid layer is well-formed, namespaced XML (libxml2)', async () => {
    const svg = exportToSVG(planWithGrid(), { showTitleBlock: true, title: 'Grid' });
    expect(svg).toContain('<g id="grid" inkscape:label="Grid"');
    const r = await validateXML({ xml: [{ fileName: 'grid.svg', contents: svg }], normalization: 'format' });
    expect(r.valid, r.errors.map((e) => e.message).join('\n')).toBe(true);
    // An undeclared prefix is only a libxml2 warning, so `valid` stays true; read its diagnostics.
    expect(r.rawOutput).not.toMatch(/namespace error/i);
  });

  it('DXF writes the line, bubbles and tag on one IFC-GRID layer with a chain-dotted linetype', () => {
    const dxf = exportToDXF(planWithGrid());
    const doc = parseDxf(dxf);
    const onGrid = doc.entities.filter((e) => e.layer === 'IFC-GRID');
    expect(onGrid.filter((e) => e.kind === 'line')).toHaveLength(1);
    expect(onGrid.filter((e) => e.kind === 'polyline')).toHaveLength(2);
    expect(onGrid.filter((e) => e.kind === 'text').map((e) => (e as { text: string }).text)).toEqual(['A', 'A']);
    expect(doc.entities.filter((e) => e.layer !== 'IFC-GRID').some((e) => e.kind === 'text')).toBe(false);
    expect(dxf).toMatch(/0\nLAYER\n2\nIFC-GRID\n70\n0\n62\n\d+\n6\nCENTER\n/);
    expect(dxf).toContain('0\nLTYPE\n2\nCENTER\n');
  });

  it('DXF writes no TEXT for an axis without a tag, like the SVG and the canvas', () => {
    const untagged = { ...planWithGrid(), gridSymbols: [{ ...symbolA, tag: '' }] };
    const onGrid = parseDxf(exportToDXF(untagged)).entities.filter((e) => e.layer === 'IFC-GRID');
    expect(onGrid.filter((e) => e.kind === 'polyline')).toHaveLength(2);
    expect(onGrid.some((e) => e.kind === 'text')).toBe(false);
  });

  it('DXF scales the tag with its bubble when the coordinate transform scales', () => {
    const dxf = exportToDXF(planWithGrid(), { coordinateTransform: (p) => ({ x: p.x * 0.1, y: p.y * 0.1 }) });
    const heights = [...dxf.matchAll(/0\nTEXT\n8\nIFC-GRID\n[\s\S]*?\n40\n([\d.]+)\n/g)].map((m) => Number(m[1]));
    expect(heights).toHaveLength(2);
    for (const h of heights) expect(h).toBeCloseTo(R * 0.1, 6);
  });

  it('DXF keeps the tag inside a bubble squashed by a non-uniform transform', () => {
    const dxf = exportToDXF(planWithGrid(), { coordinateTransform: (p) => ({ x: p.x, y: p.y * 0.1 }) });
    const heights = [...dxf.matchAll(/0\nTEXT\n8\nIFC-GRID\n[\s\S]*?\n40\n([\d.]+)\n/g)].map((m) => Number(m[1]));
    expect(heights).toHaveLength(2);
    for (const h of heights) expect(h).toBeCloseTo(R * 0.1, 6);
  });

  it('SVG and DXF draw a curved axis along its course, on the same layer (#14579)', () => {
    const curved = { ...planWithGrid(), gridSymbols: [{ ...symbolA, via: [{ x: 5, y: 8 }] }] };
    const layer = exportToSVG(curved).match(/<g id="grid"[\s\S]*?\n {2}<\/g>/)![0];
    expect(layer).not.toContain('<line ');
    expect(layer.match(/<polyline points="([^"]+)" stroke-dasharray=/)![1].split(' ')).toHaveLength(3);

    const onGrid = parseDxf(exportToDXF(curved)).entities.filter((e) => e.layer === 'IFC-GRID');
    expect(onGrid.some((e) => e.kind === 'line')).toBe(false);
    const open = onGrid.filter((e): e is DxfPolylineEntity => e.kind === 'polyline' && !e.closed);
    expect(open.map((e) => e.vertices.length)).toEqual([3]);
    expect(d2d.withGridSymbols(withoutGrid(), curved.gridSymbols).bounds.max.y).toBe(8);
  });

  it('keeps two axes with the same ends on different courses, and drops a true repeat (#14579)', () => {
    const at = (x: number, z: number) => ({ x, y: 0, z });
    const arc = (entityId: number, side: number) =>
      ({ entityId, tag: '', start: at(0, 0), via: [at(1.5, 3.5 * side), at(5, 5 * side), at(8.5, 3.5 * side)], end: at(10, 0) });
    const reversed = (a: ReturnType<typeof arc>, entityId: number) =>
      ({ ...a, entityId, start: a.end, via: [...a.via].reverse(), end: a.start });
    const axes = [arc(1, 1), arc(2, -1), arc(3, 1), reversed(arc(1, 1), 4)];
    expect(d2d.planGridSymbols(axes, false).map((s) => s.entityId)).toEqual([1, 2]);
  });

  it('an empty grid still marks the drawing as owning it, bounds unchanged', () => {
    const drawing = withoutGrid();
    const owned = d2d.withGridSymbols(drawing, []);
    expect(owned.gridSymbols).toEqual([]);
    expect(owned.bounds).toEqual(drawing.bounds);
    expect(owned).not.toBe(drawing);
    expect(drawing.gridSymbols).toBeUndefined();
  });

  it('the CENTER linetype states its pattern length as the sum of its elements', () => {
    const ltype = exportToDXF(planWithGrid()).match(/0\nLTYPE\n2\nCENTER\n[\s\S]*?(?=\n0\nENDTAB)/)![0];
    const total = Number(ltype.match(/\n40\n([\d.]+)/)![1]);
    const elements = [...ltype.matchAll(/\n49\n(-?[\d.]+)/g)].map((m) => Math.abs(Number(m[1])));
    expect(total).toBeCloseTo(elements.reduce((a, b) => a + b, 0), 9);
  });

  it('a drawing without a grid writes no grid layer and no CENTER linetype', () => {
    expect(exportToDXF(withoutGrid())).not.toMatch(/IFC-GRID|CENTER/);
    expect(exportToSVG(withoutGrid())).not.toContain('id="grid"');
  });
});

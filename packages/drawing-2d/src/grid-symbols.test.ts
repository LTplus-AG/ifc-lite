/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { exportToDXF } from './dxf-exporter.js';
import { parseDxf } from './dxf/parser.js';
import { exportToSVG } from './svg-exporter.js';
import {
  GRID_BUBBLE_RADIUS_M,
  planGridSymbols,
  sectionGridSymbols,
  withGridSymbols,
  type GridAxisWorld,
} from './grid-symbols.js';
import { DEFAULT_SECTION_CONFIG, type Drawing2D } from './types.js';

/** Render frame: x, elevation y, z. Axis "A" runs along X at render z = -3 (IFC y = 3), 0..10 m. */
const axisA: GridAxisWorld = { entityId: 7, tag: 'A', start: { x: 0, y: 0, z: -3 }, end: { x: 10, y: 0, z: -3 } };
/** Axis "1" runs along render z, 0 elevation, far from any section at z = -3. */
const axis1: GridAxisWorld = { entityId: 8, tag: '1', start: { x: 4, y: 0, z: -3 }, end: { x: 4, y: 0, z: 40 } };

const emptyDrawing = (axis: 'x' | 'y' | 'z'): Drawing2D => ({
  config: { ...DEFAULT_SECTION_CONFIG, plane: { axis, position: 0, flipped: false }, scale: 100 },
  lines: [{ line: { start: { x: 0, y: 0 }, end: { x: 5, y: 0 } }, category: 'cut', visibility: 'visible', entityId: 1, ifcType: 'IfcWall', modelIndex: 0, depth: 0 }],
  cutPolygons: [],
  projectionPolygons: [],
  bounds: { min: { x: 0, y: 0 }, max: { x: 5, y: 3 } },
  stats: { cutLineCount: 1, projectionLineCount: 0, hiddenLineCount: 0, silhouetteLineCount: 0, polygonCount: 0, totalTriangles: 0, processingTimeMs: 0 },
});

describe('plan grid symbols (#12776)', () => {
  it('draws the axis in the plan frame with a bubble just past each end', () => {
    const [symbol] = planGridSymbols([axisA], false);
    expect(symbol.line).toEqual({ start: { x: 0, y: 3 }, end: { x: 10, y: 3 } });
    expect(symbol.bubbles.map((b) => b.center.x)).toEqual([-GRID_BUBBLE_RADIUS_M, 10 + GRID_BUBBLE_RADIUS_M]);
    expect(symbol.bubbles.every((b) => b.center.y === 3 && b.radius === GRID_BUBBLE_RADIUS_M)).toBe(true);
    expect(symbol.tag).toBe('A');
  });

  it('mirrors X on a flipped cut and skips a zero-length axis', () => {
    const [symbol] = planGridSymbols([axisA], true);
    expect(symbol.line.start.x).toBe(-0);
    expect(symbol.line.end.x).toBe(-10);
    const point: GridAxisWorld = { entityId: 9, tag: 'P', start: { x: 1, y: 0, z: 1 }, end: { x: 1, y: 0, z: 1 } };
    expect(planGridSymbols([point], false)).toEqual([]);
  });

  it('draws one symbol for the same tag at the same place', () => {
    expect(planGridSymbols([axisA, { ...axisA, entityId: 99 }], false)).toHaveLength(1);
  });
});

describe('vertical section grid symbols (#12776)', () => {
  const elevation = { min: 0, max: 9 };

  it('puts a vertical line and a top bubble at the crossing, however far the axis centroid is from the plane', () => {
    // Section plane z = 20: axis 1 spans z -3..40, so its centroid (z 18.5) is near, but axis A at z -3 is not crossed.
    const found = sectionGridSymbols([axis1, axisA], { axis: 'z', position: 20, flipped: false }, elevation);
    expect(found.map((s) => s.tag)).toEqual(['1']);
    expect(found[0].line).toEqual({ start: { x: 4, y: 0 }, end: { x: 4, y: 9 } });
    expect(found[0].bubbles).toEqual([{ center: { x: 4, y: 9 + GRID_BUBBLE_RADIUS_M }, radius: GRID_BUBBLE_RADIUS_M }]);
  });

  it('finds the crossing when the centroid lies far outside any depth slab', () => {
    const remote: GridAxisWorld = { entityId: 3, tag: 'R', start: { x: 6, y: 0, z: -500 }, end: { x: 6, y: 0, z: 500 } };
    const [symbol] = sectionGridSymbols([remote], { axis: 'z', position: 100, flipped: false }, elevation);
    expect(symbol.line.start.x).toBe(6);
  });

  it('interpolates the crossing of a diagonal axis, and mirrors it when flipped', () => {
    const diagonal: GridAxisWorld = { entityId: 4, tag: 'D', start: { x: 0, y: 0, z: 0 }, end: { x: 10, y: 0, z: 10 } };
    expect(sectionGridSymbols([diagonal], { axis: 'z', position: 2.5, flipped: false }, elevation)[0].line.start.x).toBeCloseTo(2.5);
    expect(sectionGridSymbols([diagonal], { axis: 'z', position: 2.5, flipped: true }, elevation)[0].line.start.x).toBeCloseTo(-2.5);
  });

  it('uses render z as the across axis for an x section', () => {
    const [symbol] = sectionGridSymbols([axisA], { axis: 'x', position: 5, flipped: false }, elevation);
    expect(symbol.line.start.x).toBe(-3);
  });

  it('produces nothing for an axis the plane does not cross, or that runs along it', () => {
    expect(sectionGridSymbols([axisA], { axis: 'z', position: 5, flipped: false }, elevation)).toEqual([]);
    expect(sectionGridSymbols([axisA], { axis: 'z', position: -3, flipped: false }, elevation)).toEqual([]);
    expect(sectionGridSymbols([axis1], { axis: 'z', position: 41, flipped: false }, elevation)).toEqual([]);
    expect(sectionGridSymbols([axis1], { axis: 'z', position: 5, flipped: false }, { min: 0, max: 0 })).toEqual([]);
  });
});

describe('grid symbols in the exports (#12776)', () => {
  const planWithGrid = () => withGridSymbols(emptyDrawing('y'), planGridSymbols([axisA], false));

  it('grows the bounds to hold the bubbles and leaves the drawing alone without a grid', () => {
    const drawing = emptyDrawing('y');
    expect(withGridSymbols(drawing, [])).toBe(drawing);
    const grown = planWithGrid();
    expect(grown.bounds.min.x).toBeCloseTo(-2 * GRID_BUBBLE_RADIUS_M);
    expect(grown.bounds.max.x).toBeCloseTo(10 + 2 * GRID_BUBBLE_RADIUS_M);
  });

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

  it('a drawing without a grid writes no grid layer and no CENTER linetype', () => {
    expect(exportToDXF(emptyDrawing('y'))).not.toMatch(/IFC-GRID|CENTER/);
    expect(exportToSVG(emptyDrawing('y'))).not.toContain('id="grid"');
  });
});

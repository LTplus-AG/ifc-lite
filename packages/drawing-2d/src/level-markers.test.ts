/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Storey level markers on sections and elevations (issue #12707). The tests
 * reach the feature through the namespace so a tree without it fails on the
 * assertion rather than on the import.
 */

import { describe, expect, it } from 'vitest';
import * as lib from './index.js';
import { exportToSVG } from './svg-exporter.js';
import { exportToDXF } from './dxf-exporter.js';
import { parseDxf } from './dxf/parser.js';
import type { DxfLineEntity, DxfTextEntity } from './dxf/types.js';
import { DEFAULT_SECTION_CONFIG, type Drawing2D, type SectionPlaneConfig } from './types.js';
import { COMMON_SCALES, PAPER_SIZES } from './styles.js';

const SECTION_Z: SectionPlaneConfig = { axis: 'z', position: 0, flipped: false };
const SECTION_X: SectionPlaneConfig = { axis: 'x', position: 0, flipped: false };
const PLAN: SectionPlaneConfig = { axis: 'y', position: 0, flipped: false };

const drawing = (plane: SectionPlaneConfig): Drawing2D => ({
  config: { ...DEFAULT_SECTION_CONFIG, plane, scale: 100 },
  lines: [],
  cutPolygons: [],
  projectionPolygons: [],
  bounds: { min: { x: 0, y: 99.5 }, max: { x: 12, y: 109 } },
  stats: { cutLineCount: 0, projectionLineCount: 0, hiddenLineCount: 0, silhouetteLineCount: 0, polygonCount: 0, totalTriangles: 0, processingTimeMs: 0 },
});

// Elevations in metres (unit scale already applied); the drawing frame sits
// 100 m above the model-relative one, as a model placed at height does.
const STOREYS = [
  { name: 'Ground', elevation: 0, y: 100 },
  { name: 'First', elevation: 3.1, y: 103.1 },
  { name: 'Roof', elevation: 6.15, y: 106.15 },
];

const withMarkers = (plane = SECTION_Z, options = {}): Drawing2D => {
  const out = lib.withLevelMarkers(drawing(plane), STOREYS, options);
  return out;
};

describe('level markers', () => {
  it('puts each datum line at the storey height, labelled against the +/-0.00 storey', () => {
    const markers = withMarkers().levelMarkers!;
    expect(markers.map((m) => m.label)).toEqual(['Ground ±0.00', 'First +3.10', 'Roof +6.15']);
    expect(markers.map((m) => m.line.start.y)).toEqual([100, 103.1, 106.15]);
    for (const m of markers) expect(m.line.end.y).toBe(m.line.start.y);
  });

  it('spans the drawing extent and widens the bounds to hold symbol and label', () => {
    const out = withMarkers();
    const original = drawing(SECTION_Z).bounds;
    for (const m of out.levelMarkers!) {
      expect(m.line.start.x).toBeLessThan(original.min.x);
      expect(m.line.end.x).toBe(original.max.x);
    }
    expect(out.bounds.min.x).toBeLessThan(original.min.x);
    expect(out.bounds.max.y).toBeGreaterThanOrEqual(106.15);
  });

  it('uses a chosen reference storey and signs levels below it', () => {
    const out = withMarkers(SECTION_Z, { referenceElevation: 3.1 });
    expect(out.levelMarkers!.map((m) => m.label)).toEqual(['Ground -3.10', 'First ±0.00', 'Roof +3.05']);
  });

  it('falls back to the lowest storey when none reads 0', () => {
    const out = lib.withLevelMarkers(drawing(SECTION_X), [{ name: 'B', elevation: 2, y: 2 }, { name: 'A', elevation: -1, y: -1 }]);
    expect(out.levelMarkers!.map((m) => m.label)).toEqual(['A ±0.00', 'B +3.00']);
  });

  it('marks nothing on a plan, a custom plane or an empty storey list, and returns the drawing itself', () => {
    const plan = drawing(PLAN);
    expect(lib.withLevelMarkers(plan, STOREYS)).toBe(plan);
    const custom = drawing({ ...SECTION_Z, customPlane: { normal: { x: 0, y: 0, z: 1 }, distance: 0, origin: { x: 0, y: 0, z: 0 }, tangent: { x: 1, y: 0, z: 0 }, bitangent: { x: 0, y: 1, z: 0 } } });
    expect(lib.withLevelMarkers(custom, STOREYS)).toBe(custom);
    const section = drawing(SECTION_Z);
    expect(lib.withLevelMarkers(section, [])).toBe(section);
    expect(lib.withLevelMarkers(section, [{ name: 'X', elevation: NaN, y: 0 }])).toBe(section);
  });

  it('is off by default: a plain drawing exports without any level layer', () => {
    expect(exportToSVG(drawing(SECTION_Z))).not.toContain('level-markers');
    expect(exportToDXF(drawing(SECTION_Z))).not.toContain('IFC-LEVELS');
  });

  it('writes the markers to SVG at paper-true spacing, with the label text', () => {
    const svg = exportToSVG(withMarkers(), { paperSize: PAPER_SIZES.A3_LANDSCAPE, scale: COMMON_SCALES.find((s) => s.factor === 100)! });
    expect(svg).toContain('id="level-markers"');
    expect(svg).toContain('>First +3.10</text>');
    const ys = [...svg.matchAll(/<g data-level="([^"]+)"[^>]*>\s*<line [^>]*y1="([-\d.]+)"/g)].map((m) => [m[1], Number(m[2])] as const);
    expect(ys.map(([n]) => n)).toEqual(['Ground', 'First', 'Roof']);
    // Paper Y runs against drawing Y; 1:100 is 10 mm of paper per metre.
    expect(ys[0][1] - ys[1][1]).toBeCloseTo(31, 2);
    expect(ys[1][1] - ys[2][1]).toBeCloseTo(30.5, 2);
  });

  it('writes the markers to DXF as LINEs and TEXT on IFC-LEVELS, in drawing metres', () => {
    const doc = parseDxf(exportToDXF(withMarkers()));
    const lines = doc.entities.filter((e): e is DxfLineEntity => e.kind === 'line' && e.layer === 'IFC-LEVELS');
    const texts = doc.entities.filter((e): e is DxfTextEntity => e.kind === 'text' && e.layer === 'IFC-LEVELS');
    expect(texts.map((t) => t.text)).toEqual(['Ground ±0.00', 'First +3.10', 'Roof +6.15']);
    expect(texts.map((t) => t.y)).toEqual([100, 103.1, 106.15]);
    const datum = lines.filter((l) => l.y1 === l.y2 && l.x2 - l.x1 > 10).map((l) => l.y1).sort((a, b) => a - b);
    expect(datum).toEqual([100, 103.1, 106.15]);
    expect(texts[0].height).toBeCloseTo(0.25, 6);
  });

  it('keeps the label on the outer side when an x section mirrors the sheet', () => {
    const svg = exportToSVG(withMarkers(SECTION_X));
    expect(svg).toContain('text-anchor="start"');
    expect(exportToSVG(withMarkers(SECTION_Z))).toContain('text-anchor="end"');
    const dxf = parseDxf(exportToDXF(withMarkers(SECTION_X)));
    expect(dxf.entities.filter((e): e is DxfTextEntity => e.kind === 'text').every((t) => t.hAlign === 'left')).toBe(true);
  });
});

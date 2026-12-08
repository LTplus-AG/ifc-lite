/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { exportToSVG } from './svg-exporter.js';
import { createAnnotationFillLayer } from './svg-annotation-fill.js';
import { exportToDXF } from './dxf-exporter.js';
import { parseDxf } from './dxf/parser.js';
import { DEFAULT_SECTION_CONFIG, type AnnotationFill, type Drawing2D } from './types.js';
import type { DxfPolylineEntity } from './dxf/types.js';

const drawing = (annotationFills?: AnnotationFill[]): Drawing2D => ({
  config: { ...DEFAULT_SECTION_CONFIG, plane: { axis: 'y', position: 0, flipped: false }, scale: 100 },
  lines: [], cutPolygons: [], projectionPolygons: [], annotationFills,
  bounds: { min: { x: 0, y: 0 }, max: { x: 10, y: 10 } },
  stats: { cutLineCount: 0, projectionLineCount: 0, hiddenLineCount: 0, silhouetteLineCount: 0, polygonCount: 0, totalTriangles: 0, processingTimeMs: 0 },
});
const square = (x: number, y: number, s: number) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];
const solid: AnnotationFill = { polygon: { outer: square(1, 1, 4), holes: [] }, style: { kind: 'solid', color: '#3366cc' }, entityId: 11 };
const hatched: AnnotationFill = { polygon: { outer: square(6, 1, 3), holes: [] }, style: { kind: 'hatch', color: '#aa0000', angle: 30, spacing: 0.5 }, entityId: 12 };
const bare: AnnotationFill = { polygon: { outer: square(1, 6, 2), holes: [] }, style: { kind: 'none' }, entityId: 13 };
const holed: AnnotationFill = { polygon: { outer: square(4, 6, 4), holes: [square(5, 7, 2)] }, style: { kind: 'solid', color: '#00aa00' }, entityId: 14 };

const layer = (svg: string): string => svg.match(/<g id="annotation-fill">[\s\S]*?\n  <\/g>/)?.[0] ?? '';

describe('annotation fill channel', () => {
  it('SVG: a solid fill is one path in the fill colour, a hole stays open under evenodd', () => {
    const body = layer(exportToSVG(drawing([solid, holed])));
    const paths = body.match(/<path [^>]*>/g) ?? [];
    expect(paths).toHaveLength(2);
    expect(paths[0]).toContain('fill="#3366cc"');
    expect(paths[0]).toContain('fill-rule="evenodd"');
    expect(paths[1]).toContain('fill="#00aa00"');
    expect(paths[1].match(/M /g)).toHaveLength(2); // outer ring + the hole ring
    expect(paths[1].match(/ Z/g)).toHaveLength(2);
  });

  it('SVG: an unstyled fill draws its outline only, never an opaque black', () => {
    const body = layer(exportToSVG(drawing([bare])));
    expect(body).toContain('fill="none"');
    expect(body).toContain('stroke="#000000"');
    expect(body).not.toMatch(/fill="#000000"/);
  });

  it('SVG: a hatch is one path filled by a pattern, not the pattern plus drawn lines (#12641)', () => {
    const body = layer(exportToSVG(drawing([hatched])));
    expect(body.match(/<path /g)).toHaveLength(1);
    expect(body).toMatch(/<path [^>]*fill="url\(#annotation-fill-hatch-1\)"/);
    expect(body.match(/<line /g)).toHaveLength(1); // the pattern's own tile line
    const pattern = body.match(/<pattern [^>]*>/)?.[0] ?? '';
    // Drawing Y runs down the sheet, so a +30 degree hatch (towards +Y) turns clockwise on paper: +30 in SVG.
    expect(Number(pattern.match(/rotate\((-?[\d.]+)\)/)?.[1])).toBeCloseTo(30, 6);
    // 0.5 m at 1:100 is 5 mm on paper.
    expect(Number(pattern.match(/width="([\d.]+)"/)?.[1])).toBeCloseTo(5, 6);
  });

  it('SVG: equal hatch styles from the same reference point share one pattern; another point has its own phase', () => {
    const body = layer(exportToSVG(drawing([hatched, { ...hatched, polygon: { outer: square(6, 1, 1), holes: [] } }])));
    expect(body.match(/<pattern /g)).toHaveLength(1);
    expect(body.match(/<path /g)).toHaveLength(2);
    const moved = layer(exportToSVG(drawing([hatched, { ...hatched, polygon: { outer: square(0, 0, 1), holes: [] } }])));
    expect(moved.match(/<pattern /g)).toHaveLength(2);
  });

  it('SVG: the hatch angle keeps its sign, and a section that mirrors Y turns it the other way', () => {
    const turn = (angle: number, axis: 'y' | 'z' = 'y'): number => {
      const d = drawing([{ ...hatched, style: { kind: 'hatch', color: '#aa0000', angle, spacing: 0.5 } }]);
      d.config = { ...d.config, plane: { axis, position: 0, flipped: false } };
      return Number(layer(exportToSVG(d)).match(/rotate\((-?[\d.]+)\)/)?.[1]);
    };
    expect(turn(30)).toBeCloseTo(30, 6);
    expect(turn(-30)).toBeCloseTo(-30, 6);
    expect(turn(30, 'z')).toBeCloseTo(-30, 6);
  });

  it('SVG and DXF write nothing without fills, and skip a region with no outer boundary', () => {
    expect(exportToSVG(drawing())).not.toContain('annotation-fill');
    expect(exportToSVG(drawing([{ ...solid, polygon: { outer: [{ x: 0, y: 0 }, { x: 1, y: 1 }], holes: [] } }]))).not.toContain('annotation-fill');
    expect(exportToDXF(drawing())).not.toContain('IFC-ANNOTATION-FILL');
    // An invalid/empty outer boundary must not export its holes as orphan polylines.
    expect(parseDxf(exportToDXF(drawing([{ ...solid, polygon: { outer: [], holes: [square(1, 1, 2)] } }]))).entities).toHaveLength(0);
  });

  it('DXF: closed polylines on IFC-ANNOTATION-FILL, a hole as its own ring, colour from the style', () => {
    const dxf = exportToDXF(drawing([solid, holed, bare]));
    const polys = parseDxf(dxf).entities.filter((e): e is DxfPolylineEntity => e.kind === 'polyline' && e.layer === 'IFC-ANNOTATION-FILL');
    expect(polys).toHaveLength(4); // solid, holed outer + hole, bare
    expect(polys.every((p) => p.closed)).toBe(true);
    expect(polys.map((p) => p.vertices.length)).toEqual([4, 4, 4, 4]);
    // The plan is written north-up, so drawing Y is negated.
    expect(polys[0].vertices[0]).toMatchObject({ x: 1, y: -1 });
  });

  it('SVG: the colour behind a hatch is a backdrop in the pattern; the lines keep their own colour', () => {
    const withBg: AnnotationFill = { ...hatched, style: { kind: 'hatch', color: '#aa0000', angle: 30, spacing: 0.5, background: { color: '#0000ff' } } };
    const body = layer(exportToSVG(drawing([withBg])));
    const pattern = body.match(/<pattern[\s\S]*?<\/pattern>/)?.[0] ?? '';
    expect(pattern).toMatch(/<rect [^>]*fill="#0000ff"/);
    expect(pattern).toMatch(/<line [^>]*stroke="#aa0000"/);
    // A hatch without one paints nothing behind its lines.
    expect(layer(exportToSVG(drawing([hatched])))).not.toContain('<rect');
    // A different background is a different pattern.
    const other: AnnotationFill = { ...withBg, style: { ...(withBg.style as object), background: { color: '#00ff00' } } as AnnotationFill['style'] };
    expect(layer(exportToSVG(drawing([withBg, other]))).match(/<pattern /g)).toHaveLength(2);
  });

  it('SVG: a hatched region has no outline in the hatch colour, as on the canvas', () => {
    const path = layer(exportToSVG(drawing([hatched]))).match(/<path [^>]*>/)?.[0] ?? '';
    expect(path).toContain('stroke="none"');
  });

  it('SVG: the lines run through the first boundary point, so screen and file share one phase', () => {
    // Pattern space -> sheet: translate(o) rotate(turn) translate(0 -pitch/2); the tile's line sits at y = pitch/2.
    const body = layer(exportToSVG(drawing([hatched])));
    const pattern = body.match(/<pattern [^>]*>/)?.[0] ?? '';
    const m = pattern.match(/translate\((-?[\d.]+) (-?[\d.]+)\) rotate\((-?[\d.]+)\) translate\(0 (-?[\d.]+)\)/);
    expect(m).not.toBeNull();
    const [ox, oy, turn, shift] = (m ?? []).slice(1).map(Number);
    const pitch = Number(pattern.match(/height="([\d.]+)"/)?.[1]);
    expect(shift).toBeCloseTo(-pitch / 2, 3);
    // The first ring point of `hatched` is (6, 1) drawing units; at 1:100 that is the sheet point in mm.
    const d = body.match(/<path d="M ([-\d.]+) ([-\d.]+)/);
    expect([ox, oy]).toEqual([Number(d?.[1]), Number(d?.[2])]);
    expect(turn).toBeCloseTo(30, 6);
  });

  it('layer: hatch pitch and line width scale across the lines, not along them', () => {
    // #12771 review: pitch and width followed the stretch along the lines.
    const diagonal: AnnotationFill = { ...hatched, style: { kind: 'hatch', color: '#aa0000', angle: 45, spacing: 1, lineWidth: 0.1 } };
    const hatchOf = (map: (p: { x: number; y: number }) => { x: number; y: number }) => {
      const body = createAnnotationFillLayer([diagonal], map, 0.1);
      return [
        Number(body.match(/<pattern [^>]*height="([\d.]+)"/)?.[1]),
        Number(body.match(/<line [^>]*stroke-width="([\d.]+)"/)?.[1]),
      ];
    };
    // Under x * 3 the 45 deg lines lie 3 / sqrt(5) apart, not |(-3, 1)| / sqrt(2) = sqrt(5).
    const [pitch, width] = hatchOf((p) => ({ x: 3 * p.x, y: p.y }));
    expect(pitch).toBeCloseTo(3 / Math.sqrt(5), 3);
    expect(width).toBeCloseTo(0.3 / Math.sqrt(5), 3);
    // Uniform scales and mirrors are unchanged.
    expect(hatchOf((p) => ({ x: 2 * p.x, y: 2 * p.y }))).toEqual([2, 0.2]);
    expect(hatchOf((p) => ({ x: p.x, y: -p.y }))).toEqual([1, 0.1]);
  });

  it('SVG: a very fine hatch keeps a positive stroke width and pitch', () => {
    const fine: AnnotationFill = { ...hatched, style: { kind: 'hatch', color: '#aa0000', angle: 0, spacing: 0.0005 } }; // 0.005 mm pitch (0.0003 mm stroke) at 1:100
    const body = layer(exportToSVG(drawing([fine])));
    const pattern = body.match(/<pattern [^>]*>/)?.[0] ?? '';
    expect(Number(pattern.match(/width="([\d.]+)"/)?.[1])).toBeGreaterThan(0);
    expect(Number(body.match(/<line [^>]*stroke-width="([\d.]+)"/)?.[1])).toBeGreaterThan(0);
  });

  it('SVG: a very fine outline width (e.g. 0.2 mm at 1:1 in model metres) does not round to zero', () => {
    const body = createAnnotationFillLayer([bare], (p) => p, 0.0002);
    const width = Number(body.match(/stroke-width="([\d.]+)"/)?.[1]);
    expect(width).toBeCloseTo(0.0002, 6);
    expect(width).toBeGreaterThan(0);
  });

  it('SVG: submillimetre fill rings remain nondegenerate while ordinary polygons keep 3 decimals', () => {
    const tiny: AnnotationFill = { polygon: { outer: square(0, 0, 0.0004), holes: [] }, style: { kind: 'solid', color: '#3366cc' }, entityId: 21 };
    const tinyOffset: AnnotationFill = { polygon: { outer: square(10, 10, 0.0004), holes: [] }, style: { kind: 'solid', color: '#3366cc' }, entityId: 22 };
    const body = createAnnotationFillLayer([tiny, tinyOffset, solid], (p) => p, 0.0002);
    const ds = [...body.matchAll(/<path d="([^"]+)"/g)].map((m) => m[1]);
    expect(ds).toHaveLength(3);
    expect(ds[0]).toContain('0.000400');
    expect(new Set(ds[0].replace(/^M | Z$/g, '').split(' L ')).size).toBe(4);
    expect(ds[1]).toContain('10.000400');
    expect(new Set(ds[1].replace(/^M | Z$/g, '').split(' L ')).size).toBe(4);
    expect(ds[2]).toBe('M 1.000 1.000 L 5.000 1.000 L 5.000 5.000 L 1.000 5.000 Z');
  });

  it('DXF: the background of a hatch is not written (R12 has no fill); the boundary is, in the line colour', () => {
    const withBg: AnnotationFill = { ...hatched, style: { kind: 'hatch', color: '#aa0000', angle: 30, spacing: 0.5, background: { color: '#0000ff' } } };
    const dxf = exportToDXF(drawing([withBg]));
    const parsed = parseDxf(dxf);
    expect(parsed.entities).toHaveLength(1);
    const polys = parsed.entities.filter((e): e is DxfPolylineEntity => e.kind === 'polyline' && e.layer === 'IFC-ANNOTATION-FILL');
    expect(polys).toHaveLength(1);
    // #aa0000 maps to ACI 14 (dark red), never ACI 5 (blue background #0000ff).
    expect(polys[0].colorNumber).toBe(14);
    expect(polys[0].colorNumber).not.toBe(5);
  });
});

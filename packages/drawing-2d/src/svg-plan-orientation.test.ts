/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { Drawing2DGenerator, generateFloorPlan } from './drawing-generator.js';
import { createSectionConfig } from './section-config.js';
import { exportToSVG } from './svg-exporter.js';
import { exportToDXF } from './dxf-exporter.js';
import { parseDxf } from './dxf/parser.js';

type V3 = [number, number, number];

function box(expressId: number, ifcType: string, min: V3, max: V3): MeshData {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const positions = new Float32Array([
    x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
    x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
  ]);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
    3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
  ]);
  return { expressId, ifcType, modelIndex: 0, positions, normals: new Float32Array(positions.length), indices, color: [1, 1, 1, 1] };
}

function hatchPathY(svg: string, entityId: number): number {
  const match = new RegExp(`<path d="M [-\\d.]+ ([-\\d.]+)[^"]*"[^>]*data-entity-id="${entityId}"`).exec(svg);
  if (!match) throw new Error(`no hatch path for entity ${entityId}`);
  return Number(match[1]);
}

function hatchPathX(svg: string, entityId: number): number {
  const match = new RegExp(`<path d="M ([-\\d.]+) [-\\d.]+[^"]*"[^>]*data-entity-id="${entityId}"`).exec(svg);
  if (!match) throw new Error(`no hatch path for entity ${entityId}`);
  return Number(match[1]);
}

const options = { useGPU: false, includeHiddenLines: false } as const;

describe('exportToSVG sheet orientation (#10930)', () => {
  it('draws a plan north-up: IFC +Y (render -Z) sits above IFC -Y on the sheet', async () => {
    const south = box(1, 'IfcWall', [0, 0, 0], [4, 3, 0.3]);
    const north = box(2, 'IfcWall', [0, 0, -10.3], [4, 3, -10]);
    const svg = exportToSVG(await generateFloorPlan([south, north], 1.2, options));
    expect(hatchPathY(svg, 2)).toBeLessThan(hatchPathY(svg, 1));
  });

  it('keeps model up at the top of a vertical section', async () => {
    const low = box(1, 'IfcSlab', [0, 0, 0], [4, 0.3, 4]);
    const high = box(2, 'IfcSlab', [0, 3, 0], [4, 3.3, 4]);
    const drawing = await new Drawing2DGenerator().generate([low, high], createSectionConfig('x', 2), options);
    const svg = exportToSVG(drawing);
    expect(hatchPathY(svg, 2)).toBeLessThan(hatchPathY(svg, 1));
  });

  // The kept half of a cardinal cut is the negative-signed-depth side, so the
  // viewer stands on the +axis side looking along -axis (projection-bands.ts,
  // view-plane.ts: `right × up = normal`).
  it('draws an x section as seen from +X: IFC +Y (render -Z) is on the right of the sheet', async () => {
    const south = box(1, 'IfcWall', [0, 0, 0], [4, 3, 0.3]);
    const north = box(2, 'IfcWall', [0, 0, -10.3], [4, 3, -10]);
    const drawing = await new Drawing2DGenerator().generate([south, north], createSectionConfig('x', 2), options);
    const svg = exportToSVG(drawing);
    expect(hatchPathX(svg, 2)).toBeGreaterThan(hatchPathX(svg, 1));
  });

  it('draws a z section as seen from +Z: +X is on the right of the sheet', async () => {
    const west = box(1, 'IfcWall', [0, 0, 0], [0.3, 3, 4]);
    const east = box(2, 'IfcWall', [10, 0, 0], [10.3, 3, 4]);
    const drawing = await new Drawing2DGenerator().generate([west, east], createSectionConfig('z', 2), options);
    const svg = exportToSVG(drawing);
    expect(hatchPathX(svg, 2)).toBeGreaterThan(hatchPathX(svg, 1));
  });

  // DXF is written in the same sheet frame as SVG, so the same rule applies.
  // The walls differ in width so each cut polygon is identifiable by extent.
  function dxfCutBoxes(dxf: string): { minX: number; width: number; minY: number }[] {
    // Coincident fill rings may be omitted. Measure the visible cut outlines.
    type Point = readonly [number, number];
    const outlines = new Map<string, Set<Point>>();
    const key = ([x, y]: Point) => `${x},${y}`;
    for (const entity of parseDxf(dxf).entities) {
      if (entity.kind !== 'line' || entity.layer !== 'IFC-CUT') continue;
      const start: Point = [entity.x1, entity.y1], end: Point = [entity.x2, entity.y2];
      const points = outlines.get(key(start)) ?? new Set<Point>();
      for (const point of outlines.get(key(end)) ?? []) points.add(point);
      points.add(start);
      points.add(end);
      for (const point of points) outlines.set(key(point), points);
    }
    return [...new Set(outlines.values())].map((points) => {
      const xs = [...points].map(([x]) => x);
      const minX = Math.min(...xs);
      return { minX, width: Math.max(...xs) - minX, minY: Math.min(...[...points].map(([, y]) => y)) };
    });
  }
  const thin = (boxes: ReturnType<typeof dxfCutBoxes>) => boxes.reduce((a, b) => (a.width < b.width ? a : b));
  const thick = (boxes: ReturnType<typeof dxfCutBoxes>) => boxes.reduce((a, b) => (a.width > b.width ? a : b));

  it('exportToDXF writes an x section as seen from +X: IFC +Y (render -Z) is on the right', async () => {
    const south = box(1, 'IfcWall', [0, 0, 0], [4, 3, 0.3]);
    const north = box(2, 'IfcWall', [0, 0, -10.5], [4, 3, -10]);
    const drawing = await new Drawing2DGenerator().generate([south, north], createSectionConfig('x', 2), options);
    const boxes = dxfCutBoxes(exportToDXF(drawing));
    expect(boxes).toHaveLength(2);
    expect(thick(boxes).minX).toBeGreaterThan(thin(boxes).minX);
  });

  it('exportToDXF keeps a z section reading +X to the right and y up', async () => {
    const west = box(1, 'IfcWall', [0, 0, 0], [0.3, 3, 4]);
    const east = box(2, 'IfcWall', [10, 0, 0], [10.5, 3, 4]);
    const drawing = await new Drawing2DGenerator().generate([west, east], createSectionConfig('z', 2), options);
    const boxes = dxfCutBoxes(exportToDXF(drawing));
    expect(thick(boxes).minX).toBeGreaterThan(thin(boxes).minX);
  });

  it('exportToDXF leaves a plan (y axis) unflipped in X', async () => {
    const west = box(1, 'IfcWall', [0, 0, 0], [0.3, 4, 4]);
    const east = box(2, 'IfcWall', [10, 0, 0], [10.5, 4, 4]);
    const drawing = await new Drawing2DGenerator().generate([west, east], createSectionConfig('y', 2), options);
    const boxes = dxfCutBoxes(exportToDXF(drawing));
    expect(thick(boxes).minX).toBeGreaterThan(thin(boxes).minX);
  });

  // DXF is Y-up. A plan's drawing y is render z (IFC south), so it must flip
  // to put north at the top, where the SVG's own Y-down flip does it.
  it('exportToDXF writes a plan north-up: IFC +Y (render -Z) has the larger DXF Y', async () => {
    const south = box(1, 'IfcWall', [0, 0, 0], [4, 3, 0.3]);
    const north = box(2, 'IfcWall', [0, 0, -10.5], [5, 3, -10]);
    const boxes = dxfCutBoxes(exportToDXF(await generateFloorPlan([south, north], 1.2, options)));
    expect(boxes).toHaveLength(2);
    expect(thick(boxes).minY).toBeCloseTo(10, 1);
    expect(thin(boxes).minY).toBeCloseTo(-0.3, 1);
  });

  it('exportToDXF keeps a vertical section with model up at the larger DXF Y', async () => {
    const low = box(1, 'IfcSlab', [0, 0, 0], [4, 0.3, 4]);
    const high = box(2, 'IfcSlab', [0, 3, 0], [4, 3.5, 4]);
    const drawing = await new Drawing2DGenerator().generate([low, high], createSectionConfig('x', 2), options);
    const boxes = dxfCutBoxes(exportToDXF(drawing));
    expect(boxes).toHaveLength(2);
    expect(Math.max(...boxes.map(b => b.minY))).toBeGreaterThan(2.5);
  });
});

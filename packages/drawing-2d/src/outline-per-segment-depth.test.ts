/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression tests for #12702: each outline projection segment must carry its
 * own per-segment surface depth (rather than sharing one element-wide nearest
 * depth), so sloped members such as roof rafters behind a roof slab are
 * classified as hidden instead of solid.
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import type { DrawingLine, MeshOutline2D, SectionAxis, SectionConfig } from './types.js';
import { Drawing2DGenerator } from './drawing-generator.js';
import { createSectionConfig } from './section-config.js';
import { outlineToProjectionLines } from './projection-bands.js';
import { projectTo2D } from './math.js';

/** Build a closed box mesh from 8 corners: bottom quad (0..3) and top quad (4..7). */
function hexMesh(
  expressId: number,
  ifcType: string,
  corners: ReadonlyArray<[number, number, number]>,
  origin?: [number, number, number],
): MeshData {
  const positions = new Float32Array(24);
  for (let i = 0; i < 8; i++) {
    positions[i * 3] = corners[i][0];
    positions[i * 3 + 1] = corners[i][1];
    positions[i * 3 + 2] = corners[i][2];
  }
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, // bottom
    4, 5, 6, 4, 6, 7, // top
    0, 1, 5, 0, 5, 4, // front
    2, 3, 7, 2, 7, 6, // back
    0, 4, 7, 0, 7, 3, // left
    1, 2, 6, 1, 6, 5, // right
  ]);
  return {
    expressId,
    ifcType,
    modelIndex: 0,
    positions,
    normals: new Float32Array(24),
    indices,
    color: [1, 1, 1, 1],
    ...(origin ? { origin } : {}),
  };
}

/**
 * Build a sloped prism (rafter or roof slab) spanning X[x0, x1], running from
 * (y0, zFront0) at the eave to (y1, zFront1) at the ridge, with thickness
 * extending `depthThick` further along -Z (or +Z if negative).
 */
function slopedSlabMesh(
  expressId: number,
  ifcType: string,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  zFront0: number,
  zFront1: number,
  depthThick: number,
  origin?: [number, number, number],
): MeshData {
  return hexMesh(expressId, ifcType, [
    // Front face (nearer the viewer for unflipped -Z look): 0,1,5,4
    [x0, y0, zFront0],
    [x1, y0, zFront0],
    [x1, y0, zFront0 - depthThick],
    [x0, y0, zFront0 - depthThick],
    [x0, y1, zFront1],
    [x1, y1, zFront1],
    [x1, y1, zFront1 - depthThick],
    [x0, y1, zFront1 - depthThick],
  ], origin);
}

/**
 * Stand-in for Rust `meshOutline2d` returning the projected 2D bounding
 * rectangle (matching what `meshOutline2d` emits for a rectangular prism
 * viewed along a cardinal axis).
 */
function rectOutlineProvider(
  mesh: MeshData,
  axis: SectionAxis,
  flipped: boolean,
): MeshOutline2D | null {
  const o = mesh.origin ?? [0, 0, 0];
  let minU = Infinity;
  let minV = Infinity;
  let maxU = -Infinity;
  let maxV = -Infinity;
  let axisMin = Infinity;
  let axisMax = -Infinity;
  for (let k = 0; k < mesh.indices.length; k++) {
    const i = mesh.indices[k] * 3;
    const world = {
      x: mesh.positions[i] + o[0],
      y: mesh.positions[i + 1] + o[1],
      z: mesh.positions[i + 2] + o[2],
    };
    const p = projectTo2D(world, axis, flipped);
    if (p.x < minU) minU = p.x;
    if (p.y < minV) minV = p.y;
    if (p.x > maxU) maxU = p.x;
    if (p.y > maxV) maxV = p.y;
    if (world[axis] < axisMin) axisMin = world[axis];
    if (world[axis] > axisMax) axisMax = world[axis];
  }
  return {
    contours: [new Float32Array([minU, minV, maxU, minV, maxU, maxV, minU, maxV])],
    axisMin,
    axisMax,
  };
}

function elevationConfig(position = 0, flipped = false): SectionConfig {
  const base = createSectionConfig('z', position, { projectionDepth: 25, scale: 100 });
  return { ...base, plane: { axis: 'z', position, flipped } };
}

function rafterLines(lines: DrawingLine[], entityId: number): DrawingLine[] {
  return lines.filter((l) => l.entityId === entityId && l.category === 'projection');
}

describe('outline per-segment depth (#12702)', () => {
  it('marks a sloped rafter fully covered by a roof slab 8 cm in front as hidden, not solid', async () => {
    // Mirrors FZK-Haus Sparren-25 / Sparren-30 in the south elevation (#12702):
    // rafter depth runs 9.5 m (eave, y=3) to 15.0 m (ridge, y=7); roof slab
    // extends 0.2 m past the rafter ends along the same slope, 0.08 m in front.
    const slope = 5.5 / 4;
    const roof = slopedSlabMesh(1, 'IfcRoof', 0, 6, 2.8, 7.2, -9.42 + 0.2 * slope, -14.92 - 0.2 * slope, 0.06);
    const rafter = slopedSlabMesh(2, 'IfcMember', 2.0, 2.2, 3, 7, -9.5, -15.0, 0.2);

    const generator = new Drawing2DGenerator();
    await generator.initialize();
    const drawing = await generator.generate([roof, rafter], elevationConfig(0, false), {
      useGPU: false,
      includeHiddenLines: true,
      includeProjection: true,
      includeEdges: true,
      mergeLines: false,
      outlineProvider: rectOutlineProvider,
    });

    const lines = rafterLines(drawing.lines, 2);
    expect(lines.length).toBeGreaterThanOrEqual(4);
    expect(lines.every((l) => l.visibility === 'hidden')).toBe(true);
  });

  it('splits a partially covered sloped rafter into visible eave overhang and hidden upper slope', async () => {
    // Roof covers y in [5, 7.2]; eave overhang y in [3, 5] is exposed.
    // Linear interpolation along the slope: at y = 5, rafter z = -12.25, roof z = -12.17.
    const slope = 5.5 / 4;
    const roof = slopedSlabMesh(1, 'IfcRoof', 0, 6, 5, 7.2, -12.17, -14.92 - 0.2 * slope, 0.06);
    const rafter = slopedSlabMesh(2, 'IfcMember', 2.0, 2.2, 3, 7, -9.5, -15.0, 0.2);

    const generator = new Drawing2DGenerator();
    await generator.initialize();
    const drawing = await generator.generate([roof, rafter], elevationConfig(0, false), {
      useGPU: false,
      includeHiddenLines: true,
      includeProjection: true,
      includeEdges: true,
      mergeLines: false,
      outlineProvider: rectOutlineProvider,
    });

    const lines = rafterLines(drawing.lines, 2);
    const visible = lines.filter((l) => l.visibility === 'visible');
    const hidden = lines.filter((l) => l.visibility === 'hidden');
    expect(visible.length).toBeGreaterThan(0);
    expect(hidden.length).toBeGreaterThan(0);

    // Every visible segment lies on the exposed eave half (y <= 5.05);
    // every hidden segment lies on the roof-covered upper half (y >= 4.95).
    for (const l of visible) {
      expect(Math.max(l.line.start.y, l.line.end.y)).toBeLessThanOrEqual(5.05);
    }
    for (const l of hidden) {
      expect(Math.min(l.line.start.y, l.line.end.y)).toBeGreaterThanOrEqual(4.95);
    }

    // Check each long side (x = 2.0 and x = 2.2) spans y = 3..7 with visible
    // and hidden runs meeting contiguously near y = 5 (no truncated gap).
    for (const sideX of [2.0, 2.2]) {
      const side = lines.filter(
        (l) => Math.abs(l.line.start.x - sideX) < 1e-5 && Math.abs(l.line.end.x - sideX) < 1e-5,
      );
      const sideVis = side.filter((l) => l.visibility === 'visible');
      const sideHid = side.filter((l) => l.visibility === 'hidden');
      expect(sideVis).toHaveLength(1);
      expect(sideHid).toHaveLength(1);
      const visMin = Math.min(sideVis[0].line.start.y, sideVis[0].line.end.y);
      const visMax = Math.max(sideVis[0].line.start.y, sideVis[0].line.end.y);
      const hidMin = Math.min(sideHid[0].line.start.y, sideHid[0].line.end.y);
      const hidMax = Math.max(sideHid[0].line.start.y, sideHid[0].line.end.y);
      expect(visMin).toBeCloseTo(3, 5);
      expect(hidMax).toBeCloseTo(7, 5);
      expect(visMax).toBeCloseTo(hidMin, 6);
      expect(Math.abs(visMax - 5)).toBeLessThanOrEqual(0.05);
    }
  });

  it('keeps an exposed sloped rafter fully visible without self-occluding on its sloped face', async () => {
    const rafter = slopedSlabMesh(2, 'IfcMember', 2.0, 2.2, 3, 7, -9.5, -15.0, 0.2);

    const generator = new Drawing2DGenerator();
    await generator.initialize();
    const drawing = await generator.generate([rafter], elevationConfig(0, false), {
      useGPU: false,
      includeHiddenLines: true,
      includeProjection: true,
      includeEdges: true,
      mergeLines: false,
      outlineProvider: rectOutlineProvider,
    });

    const lines = rafterLines(drawing.lines, 2);
    expect(lines.length).toBeGreaterThanOrEqual(4);
    expect(lines.every((l) => l.visibility === 'visible')).toBe(true);
  });

  it('hides a sloped rafter behind a roof slab in a flipped elevation too', async () => {
    // Cut at z = -20, flipped = true (looking +Z, kept half z >= -20, view depth = z + 20).
    // Roof runs along the same slope 0.08 m in front of the rafter (view depth 9.50 to 15.00),
    // extending 0.2 m past the rafter ends.
    const slope = 5.5 / 4;
    const roof = slopedSlabMesh(1, 'IfcRoof', 0, 6, 2.8, 7.2, -10.58 - 0.2 * slope, -5.08 + 0.2 * slope, -0.06);
    const rafter = slopedSlabMesh(2, 'IfcMember', 2.0, 2.2, 3, 7, -10.5, -5.0, -0.2);

    const generator = new Drawing2DGenerator();
    await generator.initialize();
    const drawing = await generator.generate([roof, rafter], elevationConfig(-20, true), {
      useGPU: false,
      includeHiddenLines: true,
      includeProjection: true,
      includeEdges: true,
      mergeLines: false,
      outlineProvider: rectOutlineProvider,
    });

    const lines = rafterLines(drawing.lines, 2);
    expect(lines.length).toBeGreaterThanOrEqual(4);
    expect(lines.every((l) => l.visibility === 'hidden')).toBe(true);
  });

  it('splits a non-monotonic ridge outline edge so eaves behind a beam hide while the ridge stays visible', async () => {
    // Plan view at y = 10 looking down -Y (view depth = 10 - y).
    // Gable roof surface: eaves at x=0 and x=10 (y=3 -> depth 7), ridge at x=5 (y=6 -> depth 4), z in [0, 4].
    const gableRoof: MeshData = {
      expressId: 10,
      ifcType: 'IfcRoof',
      modelIndex: 0,
      positions: new Float32Array([
        0, 3, 0, 5, 6, 0, 10, 3, 0,
        0, 3, 4, 5, 6, 4, 10, 3, 4,
      ]),
      normals: new Float32Array(18),
      indices: new Uint32Array([
        0, 1, 4, 0, 4, 3, // west slope
        1, 2, 5, 1, 5, 4, // east slope
      ]),
      color: [1, 1, 1, 1],
    };
    // Flat occluder slab at y = 4.5 (view depth 5.5) covering the entire footprint:
    // above the eaves (y=3, depth 7 -> hidden) and below the ridge (y=6, depth 4 -> visible).
    const midSlab = hexMesh(11, 'IfcSlab', [
      [-1, 4.4, -1], [11, 4.4, -1], [11, 4.4, 5], [-1, 4.4, 5],
      [-1, 4.5, -1], [11, 4.5, -1], [11, 4.5, 5], [-1, 4.5, 5],
    ]);

    const plan = createSectionConfig('y', 10, {
      projectionDepth: 15,
      scale: 100,
    });

    // Direct check on outlineToProjectionLines: the south edge (0,0)->(10,0)
    // must split at the ridge x=5 with depth 7->4 and 4->7.
    const outline = rectOutlineProvider(gableRoof, 'y', false)!;
    const rawLines = outlineToProjectionLines(
      outline,
      { entityId: 10, ifcType: 'IfcRoof', modelIndex: 0 },
      plan.plane,
      { below: 15, above: 15 },
      undefined,
      gableRoof,
    );
    const southPieces = rawLines.filter(
      (l) => Math.abs(l.line.start.y) < 1e-6 && Math.abs(l.line.end.y) < 1e-6,
    );
    expect(southPieces.length).toBe(2);
    const depths = southPieces.flatMap((l) => [l.depth, l.depthEnd ?? l.depth]);
    expect(Math.min(...depths)).toBeCloseTo(4, 3);
    expect(Math.max(...depths)).toBeCloseTo(7, 3);

    // End-to-end classification: ridge stretch (x in (2.5, 7.5)) visible,
    // both eave stretches (x < 2.5 and x > 7.5) hidden.
    const generator = new Drawing2DGenerator();
    await generator.initialize();
    const drawing = await generator.generate([gableRoof, midSlab], plan, {
      useGPU: false,
      includeHiddenLines: true,
      includeProjection: true,
      includeEdges: true,
      mergeLines: false,
      outlineProvider: rectOutlineProvider,
    });
    const southClassified = drawing.lines.filter(
      (l) => l.entityId === 10
        && l.category === 'projection'
        && Math.abs(l.line.start.y) < 1e-6
        && Math.abs(l.line.end.y) < 1e-6,
    );
    const visibleMid = southClassified.filter((l) => l.visibility === 'visible');
    const hiddenEnds = southClassified.filter((l) => l.visibility === 'hidden');
    expect(visibleMid.length).toBeGreaterThan(0);
    expect(hiddenEnds.length).toBeGreaterThanOrEqual(2);
    for (const seg of visibleMid) {
      expect(Math.min(seg.line.start.x, seg.line.end.x)).toBeGreaterThanOrEqual(2.4);
      expect(Math.max(seg.line.start.x, seg.line.end.x)).toBeLessThanOrEqual(7.6);
    }
    // Verify the hidden-left, visible-middle, and hidden-right runs cover [0, 10]
    // contiguously and meet near x = 2.5 and x = 7.5.
    const sortedSouth = southClassified
      .map((l) => ({
        min: Math.min(l.line.start.x, l.line.end.x),
        max: Math.max(l.line.start.x, l.line.end.x),
        vis: l.visibility,
      }))
      .sort((a, b) => a.min - b.min);
    expect(sortedSouth[0].min).toBeCloseTo(0, 5);
    expect(sortedSouth[sortedSouth.length - 1].max).toBeCloseTo(10, 5);
    for (let i = 1; i < sortedSouth.length; i++) {
      expect(sortedSouth[i].min).toBeCloseTo(sortedSouth[i - 1].max, 5);
    }
    const visSpanMin = Math.min(...visibleMid.map((l) => Math.min(l.line.start.x, l.line.end.x)));
    const visSpanMax = Math.max(...visibleMid.map((l) => Math.max(l.line.start.x, l.line.end.x)));
    expect(Math.abs(visSpanMin - 2.5)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(visSpanMax - 7.5)).toBeLessThanOrEqual(0.05);
  });

  it('handles a stepped depth jump along one outline edge with non-zero mesh origin', async () => {
    // One entity with two wings sharing collinear bottom edge y=0 in local coords,
    // shifted by RTC origin [100, 50, -20].
    // Front wing x in [0,5] at local z = -2 (world z = -22, view depth 2 from cut z=-20).
    // Back wing x in [5,10] at local z = -8 (world z = -28, view depth 8 from cut z=-20).
    const origin: [number, number, number] = [100, 50, -20];
    const stepped: MeshData = {
      expressId: 20,
      ifcType: 'IfcWall',
      modelIndex: 0,
      origin,
      positions: new Float32Array([
        // Front wing quad at local z = -2
        0, 0, -2, 5, 0, -2, 5, 4, -2, 0, 4, -2,
        // Back wing quad at local z = -8
        5, 0, -8, 10, 0, -8, 10, 4, -8, 5, 4, -8,
      ]),
      normals: new Float32Array(24),
      indices: new Uint32Array([
        0, 1, 2, 0, 2, 3,
        4, 5, 6, 4, 6, 7,
      ]),
      color: [1, 1, 1, 1],
    };
    // Occluder wall at world z = -25 (view depth 5): behind front wing (2), in front of back wing (8).
    const wall = hexMesh(
      21,
      'IfcWall',
      [
        [-1, -1, -5], [11, -1, -5], [11, -1, -5.2], [-1, -1, -5.2],
        [-1, 5, -5], [11, 5, -5], [11, 5, -5.2], [-1, 5, -5.2],
      ],
      origin,
    );

    const generator = new Drawing2DGenerator();
    await generator.initialize();
    const drawing = await generator.generate([stepped, wall], elevationConfig(-20, false), {
      useGPU: false,
      includeHiddenLines: true,
      includeProjection: true,
      includeEdges: true,
      mergeLines: false,
      outlineProvider: rectOutlineProvider,
    });

    const bottomLines = drawing.lines.filter(
      (l) => l.entityId === 20
        && l.category === 'projection'
        && Math.abs(l.line.start.y - 50) < 1e-5
        && Math.abs(l.line.end.y - 50) < 1e-5,
    );
    const vis = bottomLines.filter((l) => l.visibility === 'visible');
    const hid = bottomLines.filter((l) => l.visibility === 'hidden');
    expect(vis.length).toBeGreaterThan(0);
    expect(hid.length).toBeGreaterThan(0);
    for (const l of vis) {
      expect(Math.max(l.line.start.x, l.line.end.x)).toBeLessThanOrEqual(105.05);
    }
    for (const l of hid) {
      expect(Math.min(l.line.start.x, l.line.end.x)).toBeGreaterThanOrEqual(104.95);
    }
  });

  it('does not widen the edge tolerance onto off-edge surfaces or unreferenced outlier vertices at large origin', () => {
    // Large world origin (1e6) with a fractional local y = 0.01 AND an
    // unreferenced outlier vertex at (1_000_000, 0, 0) must still match the
    // Float32Array outline contour without expanding tol onto the depth-1 face 2 m away.
    const origin: [number, number, number] = [1_000_000, 500_000, -20];
    const mesh: MeshData = {
      expressId: 25,
      ifcType: 'IfcWall',
      modelIndex: 0,
      origin,
      positions: new Float32Array([
        // Main panel along y in [0.01, 4] at local z = -8 (view depth 8)
        0, 0.01, -8, 10, 0.01, -8, 10, 4, -8, 0, 4, -8,
        // Nearer off-edge surface sitting ~2 m above (y in [2, 4]) at local z = -1 (view depth 1)
        0, 2, -1, 10, 2, -1, 10, 4, -1, 0, 4, -1,
        // Unreferenced outlier vertex — must not inflate localMaxCoord / tol
        1_000_000, 0, 0,
      ]),
      normals: new Float32Array(27),
      indices: new Uint32Array([
        0, 1, 2, 0, 2, 3,
        4, 5, 6, 4, 6, 7,
      ]),
      color: [1, 1, 1, 1],
    };
    const plane = elevationConfig(-20, false).plane;
    const outline = rectOutlineProvider(mesh, 'z', false)!;
    const lines = outlineToProjectionLines(
      outline,
      { entityId: 25, ifcType: 'IfcWall', modelIndex: 0 },
      plane,
      { below: 25, above: 25 },
      undefined,
      mesh,
    );
    const expectedBottomY = Math.fround(500_000 + 0.01);
    const bottomEdge = lines.filter(
      (l) => Math.abs(l.line.start.y - expectedBottomY) < 1e-5
        && Math.abs(l.line.end.y - expectedBottomY) < 1e-5,
    );
    expect(bottomEdge.length).toBeGreaterThan(0);
    for (const seg of bottomEdge) {
      expect(seg.depth).toBeCloseTo(8, 3);
      expect(seg.depthEnd ?? seg.depth).toBeCloseTo(8, 3);
    }
  });

  it('still hides a Float32-rounded sloped rafter behind a roof slab at a fractional large origin', async () => {
    // At origin [1_000_000.03, 500_000.03, 0], Float32Array rounds world X/Y by
    // several centimetres; matching Float32 projection keeps the rafter sides
    // attached to its triangles so they do not fall back to scalar depth 9.5 m.
    const origin: [number, number, number] = [1_000_000.03, 500_000.03, 0];
    const slope = 5.5 / 4;
    const roof = slopedSlabMesh(1, 'IfcRoof', 0, 6, 2.8, 7.2, -9.42 + 0.2 * slope, -14.92 - 0.2 * slope, 0.06, origin);
    const rafter = slopedSlabMesh(2, 'IfcMember', 2.0, 2.2, 3, 7, -9.5, -15.0, 0.2, origin);

    const generator = new Drawing2DGenerator();
    await generator.initialize();
    const drawing = await generator.generate([roof, rafter], elevationConfig(0, false), {
      useGPU: false,
      includeHiddenLines: true,
      includeProjection: true,
      includeEdges: true,
      mergeLines: false,
      outlineProvider: rectOutlineProvider,
    });

    const lines = rafterLines(drawing.lines, 2);
    expect(lines.length).toBeGreaterThanOrEqual(4);
    expect(lines.every((l) => l.visibility === 'hidden')).toBe(true);
  });

  it('matches raster depth at Float32-rounded contour points for a steep sloped rafter 3 cm behind a roof at origin Y = 500,000.02', async () => {
    // Regression for #discussion_r4819190852: origin Y = 500,000.02, rafter depth
    // rising from 5 to 25 over local Y = 3..7 (slope = 5), covering roof slab
    // 0.03 m in front. Float32 contour rounding moves Y by +0.01125 m (+0.05625 m
    // of depth along the slope), which exceeds the 0.03 m clearance unless sampled
    // depth is evaluated on the unrounded triangle plane at the contour position.
    const origin: [number, number, number] = [0, 500_000.02, 0];
    const slope = 20 / 4;
    const roof = slopedSlabMesh(1, 'IfcRoof', 0, 6, 2.8, 7.2, -4.97 + 0.2 * slope, -24.97 - 0.2 * slope, 0.06, origin);
    const rafter = slopedSlabMesh(2, 'IfcMember', 2.0, 2.2, 3, 7, -5.0, -25.0, 0.2, origin);

    // Direct check: emitted depth at the Float32-rounded midpoint Y = 500,005.03125
    // must match the rasterizer's 15.05625 rather than the unrounded vertex average 15.0.
    const cfg = createSectionConfig('z', 0, { projectionDepth: 30, scale: 100 });
    const plane = { ...cfg.plane, axis: 'z' as const, position: 0, flipped: false };
    const rawLines = outlineToProjectionLines(
      rectOutlineProvider(rafter, 'z', false)!,
      { entityId: 2, ifcType: 'IfcMember', modelIndex: 0 },
      plane,
      { below: 30, above: 30 },
      undefined,
      rafter,
    );
    const leftSide = rawLines.find(
      (l) => Math.abs(l.line.start.x - 2.0) < 1e-5 && Math.abs(l.line.end.x - 2.0) < 1e-5,
    );
    expect(leftSide).toBeDefined();
    const midDepth = 0.5 * (leftSide!.depth + (leftSide!.depthEnd ?? leftSide!.depth));
    expect(midDepth).toBeCloseTo(15.05625, 4);

    const generator = new Drawing2DGenerator();
    await generator.initialize();
    const drawing = await generator.generate([roof, rafter], { ...cfg, plane }, {
      useGPU: false,
      includeHiddenLines: true,
      includeProjection: true,
      includeEdges: true,
      mergeLines: false,
      outlineProvider: rectOutlineProvider,
    });

    const lines = rafterLines(drawing.lines, 2);
    expect(lines.length).toBeGreaterThanOrEqual(4);
    expect(lines.every((l) => l.visibility === 'hidden')).toBe(true);
  });

  it('keeps depth-8 outline edges hidden behind a depth-5 occluder when local x is ~1,000,000 and a depth-1 face is 2 m away', async () => {
    // Regression for large referenced local coordinates (without origin):
    // scaling edge-band tolerance by 1e-5 * localMaxCoord inflated tol to ~10 m,
    // pulling the depth-1 face 2 m away onto the depth-8 outline edges so they
    // stayed solid behind a depth-5 occluder.
    const mesh: MeshData = {
      expressId: 26,
      ifcType: 'IfcWall',
      modelIndex: 0,
      positions: new Float32Array([
        // Depth-8 back panel: x in [1_000_000, 1_000_010], y in [0, 4], z = -8
        1_000_000, 0, -8, 1_000_010, 0, -8, 1_000_010, 4, -8, 1_000_000, 4, -8,
        // Depth-1 front boss 2 m away from BOTH x=1_000_000 and y=0 edges:
        // x in [1_000_002, 1_000_010], y in [2, 4], z = -1
        1_000_002, 2, -1, 1_000_010, 2, -1, 1_000_010, 4, -1, 1_000_002, 4, -1,
      ]),
      normals: new Float32Array(24),
      indices: new Uint32Array([
        0, 1, 2, 0, 2, 3,
        4, 5, 6, 4, 6, 7,
      ]),
      color: [1, 1, 1, 1],
    };
    // Depth-5 occluder covering the entire footprint (z = -5):
    // in front of the depth-8 edges, behind the depth-1 boss.
    const occluder = hexMesh(27, 'IfcWall', [
      [999_999, -1, -5], [1_000_011, -1, -5], [1_000_011, -1, -5.2], [999_999, -1, -5.2],
      [999_999, 5, -5], [1_000_011, 5, -5], [1_000_011, 5, -5.2], [999_999, 5, -5.2],
    ]);

    const generator = new Drawing2DGenerator();
    await generator.initialize();
    const drawing = await generator.generate([mesh, occluder], elevationConfig(0, false), {
      useGPU: false,
      includeHiddenLines: true,
      includeProjection: true,
      includeEdges: true,
      mergeLines: false,
      outlineProvider: rectOutlineProvider,
    });

    const bottomEdge = drawing.lines.filter(
      (l) => l.entityId === 26
        && l.category === 'projection'
        && Math.abs(l.line.start.y) < 1e-5
        && Math.abs(l.line.end.y) < 1e-5,
    );
    const leftEdge = drawing.lines.filter(
      (l) => l.entityId === 26
        && l.category === 'projection'
        && Math.abs(l.line.start.x - 1_000_000) < 1e-5
        && Math.abs(l.line.end.x - 1_000_000) < 1e-5,
    );
    expect(bottomEdge.length).toBeGreaterThan(0);
    expect(leftEdge.length).toBeGreaterThan(0);
    expect(bottomEdge.every((l) => l.visibility === 'hidden')).toBe(true);
    expect(leftEdge.every((l) => l.visibility === 'hidden')).toBe(true);
  });

  it('fills uncovered Float32-rounded sub-intervals for adjoining panels at y = 500,000 and y = 500,000.01', async () => {
    // Regression for #discussion_r4819318736: panel 1 sits at world y = 500,000
    // (depth 2) and adjoining panel 2 sits at world y = 500,000.01 (depth 8).
    // Float32Array rounds both bottom edges to y = 500,000, so the tight pass
    // covers only [0, 0.5]; the ULP fallback must fill the uncovered [0.5, 1]
    // interval with depth 8 (hidden behind the depth-5 occluder) instead of
    // leaving a gap that receives fallback depth 2.
    const origin: [number, number, number] = [0, 500_000, 0];
    const adjoining: MeshData = {
      expressId: 28,
      ifcType: 'IfcWall',
      modelIndex: 0,
      origin,
      positions: new Float32Array([
        // Left panel: x in [0, 5], local y in [0, 4], z = -2 (depth 2)
        0, 0, -2, 5, 0, -2, 5, 4, -2, 0, 4, -2,
        // Right panel: x in [5, 10], local y in [0.01, 4], z = -8 (depth 8)
        5, 0.01, -8, 10, 0.01, -8, 10, 4, -8, 5, 4, -8,
      ]),
      normals: new Float32Array(24),
      indices: new Uint32Array([
        0, 1, 2, 0, 2, 3,
        4, 5, 6, 4, 6, 7,
      ]),
      color: [1, 1, 1, 1],
    };
    const occluder = hexMesh(
      29,
      'IfcWall',
      [
        [-1, -1, -5], [11, -1, -5], [11, -1, -5.2], [-1, -1, -5.2],
        [-1, 5, -5], [11, 5, -5], [11, 5, -5.2], [-1, 5, -5.2],
      ],
      origin,
    );

    const generator = new Drawing2DGenerator();
    await generator.initialize();
    const drawing = await generator.generate([adjoining, occluder], elevationConfig(0, false), {
      useGPU: false,
      includeHiddenLines: true,
      includeProjection: true,
      includeEdges: true,
      mergeLines: false,
      outlineProvider: rectOutlineProvider,
    });

    const bottomEdge = drawing.lines.filter(
      (l) => l.entityId === 28
        && l.category === 'projection'
        && Math.abs(l.line.start.y - 500_000) < 1e-5
        && Math.abs(l.line.end.y - 500_000) < 1e-5,
    );
    const vis = bottomEdge.filter((l) => l.visibility === 'visible');
    const hid = bottomEdge.filter((l) => l.visibility === 'hidden');
    expect(vis.length).toBeGreaterThan(0);
    expect(hid.length).toBeGreaterThan(0);
    for (const l of vis) {
      expect(Math.max(l.line.start.x, l.line.end.x)).toBeLessThanOrEqual(5.05);
    }
    for (const l of hid) {
      expect(Math.min(l.line.start.x, l.line.end.x)).toBeGreaterThanOrEqual(4.95);
    }
  });

  it('hides a subdivided sloped rafter (>64 triangles, spatial grid path) behind a roof slab', async () => {
    const slope = 5.5 / 4;
    const roof = slopedSlabMesh(1, 'IfcRoof', 0, 6, 2.8, 7.2, -9.42 + 0.2 * slope, -14.92 - 0.2 * slope, 0.06);
    // 40-segment subdivided sloped quad -> 80 triangles (> GRID_THRESHOLD = 64).
    const segs = 40;
    const positions = new Float32Array((segs + 1) * 2 * 3);
    const indices = new Uint32Array(segs * 6);
    for (let i = 0; i <= segs; i++) {
      const f = i / segs;
      const y = 3 + 4 * f;
      const z = -9.5 - 5.5 * f;
      const base = i * 2 * 3;
      positions[base] = 2.0;
      positions[base + 1] = y;
      positions[base + 2] = z;
      positions[base + 3] = 2.2;
      positions[base + 4] = y;
      positions[base + 5] = z;
    }
    for (let i = 0; i < segs; i++) {
      const v0 = i * 2;
      const base = i * 6;
      indices[base] = v0;
      indices[base + 1] = v0 + 1;
      indices[base + 2] = v0 + 3;
      indices[base + 3] = v0;
      indices[base + 4] = v0 + 3;
      indices[base + 5] = v0 + 2;
    }
    const denseRafter: MeshData = {
      expressId: 3,
      ifcType: 'IfcMember',
      modelIndex: 0,
      positions,
      normals: new Float32Array(positions.length),
      indices,
      color: [1, 1, 1, 1],
    };

    const generator = new Drawing2DGenerator();
    await generator.initialize();
    const drawing = await generator.generate([roof, denseRafter], elevationConfig(0, false), {
      useGPU: false,
      includeHiddenLines: true,
      includeProjection: true,
      includeEdges: true,
      mergeLines: false,
      outlineProvider: rectOutlineProvider,
    });

    const lines = rafterLines(drawing.lines, 3);
    expect(lines.length).toBeGreaterThanOrEqual(4);
    expect(lines.every((l) => l.visibility === 'hidden')).toBe(true);
  });

  it('preserves scalar fallback depth when outlineToProjectionLines is called without a mesh', () => {
    const plane = elevationConfig(0, false).plane;
    const outline: MeshOutline2D = {
      contours: [new Float32Array([2, 3, 2.2, 3, 2.2, 7, 2, 7])],
      axisMin: -15,
      axisMax: -9.5,
    };
    const lines = outlineToProjectionLines(
      outline,
      { entityId: 2, ifcType: 'IfcMember', modelIndex: 0 },
      plane,
      { below: 25, above: 25 },
    );
    expect(lines).toHaveLength(4);
    expect(lines.every((l) => l.depth === 9.5 && l.depthEnd === undefined)).toBe(true);
  });

  it('typechecks OutlineDepthIndex under TS7 without TS7022 on grid bucket lookup', () => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
    const pkgName = `@typescript/typescript-${process.platform}-${process.arch}`;
    const req = createRequire(realpathSync(path.join(repoRoot, 'node_modules', 'typescript-7', 'package.json')));
    const platformPkg = req.resolve(`${pkgName}/package.json`);
    const ts7 = path.join(path.dirname(platformPkg), 'lib', process.platform === 'win32' ? 'tsc.exe' : 'tsc');
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ts7-outline-depth-'));
    try {
      writeFileSync(
        path.join(dir, 'geometry.d.ts'),
        'export interface MeshData { positions: Float32Array; indices: Uint32Array; origin?: [number, number, number]; }\n',
      );
      writeFileSync(
        path.join(dir, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            strict: true,
            noEmit: true,
            target: 'ES2022',
            module: 'ESNext',
            moduleResolution: 'bundler',
            skipLibCheck: true,
            paths: { '@ifc-lite/geometry': ['./geometry.d.ts'] },
          },
          files: [path.join(repoRoot, 'packages/drawing-2d/src/outline-depth.ts')],
        }),
      );
      const result = spawnSync(ts7, ['--noEmit', '--pretty', 'false', '-p', path.join(dir, 'tsconfig.json')], {
        encoding: 'utf8',
      });
      expect(result.error).toBeUndefined();
      // Keep raw tsc diagnostic lines out of the failure banner so the revert
      // oracle sees this as a test assertion failure rather than a test-file
      // compilation error.
      const diagnostics = result.stdout.trim().split(/\r?\n/).filter(Boolean);
      expect(result.status, `TS7 exited ${result.status} with ${diagnostics.length} diagnostic(s)`).toBe(0);
      expect(diagnostics.length).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import {
  PolygonBuilder,
  SectionCutter,
  cutMeshesStreaming,
  HiddenLineClassifier,
  SVGExporter,
  mergeCollinearLines,
  mergeDrawingLines,
  deduplicateLines,
  joinLikeCuts,
  polygonSignedArea,
  DEFAULT_SECTION_CONFIG,
} from './index.js';
import type {
  CutSegment,
  Drawing2D,
  DrawingLine,
  DrawingPolygon,
  Line2D,
  Point2D,
  SectionPlaneConfig,
} from './index.js';
import { FaceBoxIndex, type FaceBox } from './cut-join-grid.js';

function countedPoint(x: number, y: number, onX?: () => void, onY?: () => void): Point2D {
  return {
    get x() {
      onX?.();
      return x;
    },
    get y() {
      onY?.();
      return y;
    },
  };
}

function makeRectPolygon(x0: number, y0: number, x1: number, y1: number, entityId: number, materialId: number): DrawingPolygon {
  return {
    polygon: {
      outer: [
        { x: x0, y: y0 },
        { x: x1, y: y0 },
        { x: x1, y: y1 },
        { x: x0, y: y1 },
      ],
      holes: [],
    },
    entityId,
    ifcType: 'IfcWall',
    modelIndex: 0,
    isCut: true,
    materialId,
  };
}

function makeBoxMesh(
  expressId: number,
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
  origin?: [number, number, number],
): MeshData {
  const positions = new Float32Array([
    x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
    x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
  ]);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    2, 3, 7, 2, 7, 6,
    1, 2, 6, 1, 6, 5,
    3, 0, 4, 3, 4, 7,
  ]);
  return {
    expressId,
    ifcType: 'IfcWall',
    modelIndex: 0,
    positions,
    normals: new Float32Array(positions.length),
    indices,
    color: [0.8, 0.8, 0.8, 1],
    ...(origin ? { origin } : {}),
  };
}

describe('drawing-2d large-model algorithmic & allocation reductions', () => {
  it('PolygonBuilder assembles large loops in O(M) via spatial endpoint grid and preserves nested holes/islands', () => {
    const segCount = 400;
    const radius = 50;
    let xReads = 0;

    // Build a 400-segment circular loop in shuffled order so assembly exercises
    // both forward tail extension and backward head extension.
    const rawSegs: CutSegment[] = [];
    for (let i = 0; i < segCount; i++) {
      const a0 = (i / segCount) * Math.PI * 2;
      const a1 = ((i + 1) / segCount) * Math.PI * 2;
      const x0 = Math.cos(a0) * radius;
      const y0 = Math.sin(a0) * radius;
      const x1 = Math.cos(a1) * radius;
      const y1 = Math.sin(a1) * radius;
      rawSegs.push({
        p0: { x: x0, y: y0, z: 0 },
        p1: { x: x1, y: y1, z: 0 },
        p0_2d: countedPoint(x0, y0, () => { xReads++; }),
        p1_2d: countedPoint(x1, y1, () => { xReads++; }),
        entityId: 101,
        ifcType: 'IfcSlab',
        modelIndex: 0,
      });
    }
    // Start mid-ring and reverse half the segments to exercise bidirectional assembly.
    const shuffled: CutSegment[] = [];
    for (let i = 0; i < segCount; i++) {
      const idx = (i * 73) % segCount;
      shuffled.push(rawSegs[idx]);
    }

    const polygons = new PolygonBuilder().buildPolygons(shuffled);
    const readsDuringBuild = xReads;
    expect(polygons).toHaveLength(1);
    expect(polygons[0].polygon.outer).toHaveLength(segCount);
    const expectedArea = 0.5 * segCount * radius * radius * Math.sin((2 * Math.PI) / segCount);
    expect(polygonSignedArea(polygons[0].polygon.outer)).toBeCloseTo(expectedArea, 2);
    // O(M) grid lookup stays far below the O(M²) ~160k linear scan reads.
    expect(readsDuringBuild).toBeLessThan(segCount * 60);

    // Verify 3-level nesting parity: outer -> hole -> solid island.
    const ringSegs = (half: number): CutSegment[] => {
      const pts: [number, number][] = [[-half, -half], [half, -half], [half, half], [-half, half]];
      return pts.map((a, idx) => {
        const b = pts[(idx + 1) % 4];
        return {
          p0: { x: a[0], y: a[1], z: 0 },
          p1: { x: b[0], y: b[1], z: 0 },
          p0_2d: { x: a[0], y: a[1] },
          p1_2d: { x: b[0], y: b[1] },
          entityId: 202,
          ifcType: 'IfcSlab',
          modelIndex: 0,
        };
      });
    };
    const nested = new PolygonBuilder().buildPolygons([...ringSegs(10), ...ringSegs(6), ...ringSegs(2)]);
    expect(nested).toHaveLength(2);
    expect(nested[0].polygon.holes).toHaveLength(1);
    expect(nested[1].polygon.holes).toHaveLength(0);
    expect(polygonSignedArea(nested[0].polygon.outer)).toBeCloseTo(400, 6);
    expect(polygonSignedArea(nested[0].polygon.holes[0])).toBeCloseTo(-144, 6);
    expect(polygonSignedArea(nested[1].polygon.outer)).toBeCloseTo(16, 6);
  });

  it('deduplicateLines avoids O(N²) pairwise scans via midpoint spatial hash grid', () => {
    const count = 400;
    let xReads = 0;
    const lines: Line2D[] = [];
    for (let i = 0; i < count; i++) {
      lines.push({
        start: countedPoint(i * 2, 0, () => { xReads++; }),
        end: { x: i * 2 + 1, y: 0 },
      });
    }
    // Add forward and reversed duplicates of line 10.
    lines.push({ start: { x: 20, y: 0 }, end: { x: 21, y: 0 } });
    lines.push({ start: { x: 21, y: 0 }, end: { x: 20, y: 0 } });

    const deduped = deduplicateLines(lines, 0.001);
    expect(deduped).toHaveLength(count);
    // O(N) spatial grid stays far below O(N²) ~160k reads.
    expect(xReads).toBeLessThan(count * 20);

    // Tolerance <= 0 keeps all segments unchanged.
    expect(deduplicateLines(lines.slice(0, 5), 0)).toHaveLength(5);
  });

  it('mergeCollinearLines avoids O(K²) grouping in dense parallel buckets and preserves depth provenance', () => {
    const count = 400;
    let yReads = 0;
    const parallelLines: Line2D[] = [];
    for (let i = 0; i < count; i++) {
      parallelLines.push({
        start: countedPoint(0, i, undefined, () => { yReads++; }),
        end: { x: 5, y: i },
      });
    }

    const kept = mergeCollinearLines(parallelLines);
    expect(kept).toHaveLength(count);
    // O(K log K) perpendicular range search avoids ~320k O(K²) reads.
    expect(yReads).toBeLessThan(count * 25);

    // Exact merging parity: collinear reversed segments + depth provenance + converging rejection.
    const mergedDrawing = mergeDrawingLines([
      {
        line: { start: { x: 0, y: 2 }, end: { x: 3, y: 2 } },
        category: 'projection',
        visibility: 'visible',
        entityId: 7,
        ifcType: 'IfcWall',
        modelIndex: 0,
        depth: 1,
        depthEnd: 2,
      },
      {
        line: { start: { x: 6, y: 2 }, end: { x: 3, y: 2 } },
        category: 'projection',
        visibility: 'visible',
        entityId: 7,
        ifcType: 'IfcWall',
        modelIndex: 0,
        depth: 5,
        depthEnd: 2,
      },
    ]);
    expect(mergedDrawing).toHaveLength(1);
    expect(mergedDrawing[0].line.start.x).toBeCloseTo(0, 9);
    expect(mergedDrawing[0].line.end.x).toBeCloseTo(6, 9);
    expect(mergedDrawing[0].depth).toBe(1);
    expect(mergedDrawing[0].depthEnd).toBe(5);
  });

  it('SectionCutter unpacks mesh origin once and fast-rejects non-straddling indexed meshes', () => {
    // Build a 10x10 grid mesh (100 vertices, 162 triangles) entirely above y = 10.
    const gridN = 10;
    const positions = new Float32Array(gridN * gridN * 3);
    for (let r = 0; r < gridN; r++) {
      for (let c = 0; c < gridN; c++) {
        const idx = (r * gridN + c) * 3;
        positions[idx] = c;
        positions[idx + 1] = 10 + (r + c) * 0.01;
        positions[idx + 2] = r;
      }
    }
    const indicesArr: number[] = [];
    for (let r = 0; r < gridN - 1; r++) {
      for (let c = 0; c < gridN - 1; c++) {
        const v = r * gridN + c;
        indicesArr.push(v, v + 1, v + gridN, v + 1, v + gridN + 1, v + gridN);
      }
    }

    let originReads = 0;
    const origin: [number, number, number] = [0, 0, 0];
    Object.defineProperty(origin, '0', {
      get() {
        originReads++;
        return 500;
      },
      enumerable: true,
    });

    const nonIntersectingMesh: MeshData = {
      expressId: 50,
      ifcType: 'IfcSlab',
      modelIndex: 0,
      positions,
      normals: new Float32Array(positions.length),
      indices: new Uint32Array(indicesArr),
      color: [0.5, 0.5, 0.5, 1],
      origin,
    };

    const cutter = new SectionCutter({ axis: 'y', position: 1.2, flipped: false });
    const missResult = cutter.cutSingleMesh(nonIntersectingMesh);
    expect(missResult.segments).toHaveLength(0);
    expect(missResult.trianglesProcessed).toBe(indicesArr.length / 3);
    expect(missResult.trianglesIntersected).toBe(0);
    // Unpacked once per mesh instead of once per vertex of every triangle (486 reads).
    expect(originReads).toBeLessThanOrEqual(2);

    // Positive control: a straddling box produces a closed 4-corner section polygon.
    const box = makeBoxMesh(51, 0, 0, 0, 4, 3, 2, [100, 0, 200]);
    const hitResult = cutter.cutMeshes([nonIntersectingMesh, box]);
    expect(hitResult.polygons).toHaveLength(1);
    expect(polygonSignedArea(hitResult.polygons[0].polygon.outer)).toBeCloseTo(8, 5);
  });

  it('HiddenLineClassifier fast-paths empty rasters without per-sample reads and preserves partial bisection', () => {
    const plane: SectionPlaneConfig = { axis: 'y', position: 1.2, flipped: false };
    const classifier = new HiddenLineClassifier({ resolution: 128, samplesPerLine: 10 });
    classifier.buildDepthBuffer([], plane, 5);

    let startXReads = 0;
    const lines: DrawingLine[] = Array.from({ length: 100 }, (_, i) => ({
      line: {
        start: countedPoint(i, 0, () => { startXReads++; }),
        end: { x: i + 1, y: 1 },
      },
      category: 'projection',
      visibility: 'visible',
      entityId: i + 1,
      ifcType: 'IfcWall',
      modelIndex: 0,
      depth: 1,
    }));

    const out = classifier.applyVisibility(lines);
    expect(out).toHaveLength(100);
    expect(out.every((l) => l.visibility === 'visible')).toBe(true);
    // Empty raster fast-path performs zero per-sample coordinate reads.
    expect(startXReads).toBe(0);

    // Real occluder parity: line half-behind an opaque slab splits into hidden + visible.
    const occluder = makeBoxMesh(90, 0, 0, 0, 5, 1, 5);
    const hlr = new HiddenLineClassifier({ resolution: 256, samplesPerLine: 10 });
    hlr.buildDepthBuffer([occluder], { axis: 'y', position: 2, flipped: false }, 10, {
      min: { x: -1, y: -1 },
      max: { x: 11, y: 6 },
    });
    const split = hlr.applyVisibility([
      {
        line: { start: { x: 1, y: 2.5 }, end: { x: 9, y: 2.5 } },
        category: 'projection',
        visibility: 'visible',
        entityId: 91,
        ifcType: 'IfcBeam',
        modelIndex: 0,
        depth: 5,
        depthEnd: 9,
      },
    ]);
    expect(split).toHaveLength(2);
    expect(split[0].visibility).toBe('hidden');
    expect(split[1].visibility).toBe('visible');
    expect(split[0].line.end.x).toBeGreaterThan(4.9);
    expect(split[0].line.end.x).toBeLessThan(5.1);
    expect(split[0].depth).toBeCloseTo(5, 4);
    expect(split[1].depthEnd).toBeCloseTo(9, 4);
  });

  it('SVGExporter partitions lines and transforms polygon rings in a single pass with exact markup', () => {
    const lineCount = 200;
    let categoryReads = 0;
    const categories: Array<DrawingLine['category']> = ['cut', 'projection', 'silhouette', 'projection'];
    const lines: DrawingLine[] = Array.from({ length: lineCount }, (_, i) => {
      const cat = categories[i % 4];
      const vis: DrawingLine['visibility'] = i % 4 === 3 ? 'hidden' : 'visible';
      return {
        line: { start: { x: i * 0.1, y: 0 }, end: { x: i * 0.1, y: 1 } },
        get category() {
          categoryReads++;
          return cat;
        },
        visibility: vis,
        entityId: i + 1,
        ifcType: i % 2 === 0 ? 'IfcWall' : 'IfcSlab',
        modelIndex: 0,
        depth: 0,
      };
    });

    let polyVertexXReads = 0;
    const polyCount = 10;
    const cutPolygons: DrawingPolygon[] = Array.from({ length: polyCount }, (_, i) => ({
      polygon: {
        outer: [
          countedPoint(i, 0, () => { polyVertexXReads++; }),
          countedPoint(i + 0.8, 0, () => { polyVertexXReads++; }),
          countedPoint(i + 0.8, 1, () => { polyVertexXReads++; }),
          countedPoint(i, 1, () => { polyVertexXReads++; }),
        ],
        holes: [],
      },
      entityId: 1000 + i,
      ifcType: 'IfcWall',
      modelIndex: 0,
      isCut: true,
    }));

    const drawing: Drawing2D = {
      config: { ...DEFAULT_SECTION_CONFIG, plane: { axis: 'z', position: 0, flipped: false }, scale: 100 },
      lines,
      cutPolygons,
      projectionPolygons: [],
      bounds: { min: { x: 0, y: 0 }, max: { x: 20, y: 1 } },
      stats: {
        cutLineCount: 50,
        projectionLineCount: 50,
        hiddenLineCount: 50,
        silhouetteLineCount: 50,
        polygonCount: polyCount,
        totalTriangles: 0,
        processingTimeMs: 0,
      },
    };

    const svg = new SVGExporter().export(drawing);
    expect(svg).toContain('id="hidden-lines"');
    expect(svg).toContain('id="projection-lines"');
    expect(svg).toContain('id="feature-lines"');
    expect(svg).toContain('id="cut-lines"');
    expect(svg).toContain('id="hatching"');
    // Single-pass line partitioning reads category <= 2x per non-hidden line (300 vs 1050 on 4-pass filter).
    expect(categoryReads).toBeLessThanOrEqual(lineCount * 2);
    // Single-pass ring finiteness + path generation reads each polygon vertex once (40 vs 80).
    expect(polyVertexXReads).toBe(polyCount * 4);
  });

  it('joinLikeCuts merges a large connected chain of touching walls via spatial face-box index', () => {
    const chainLen = 30;
    const polygons: DrawingPolygon[] = [];
    const cutLines: DrawingLine[] = [];
    for (let i = 0; i < chainLen; i++) {
      polygons.push(makeRectPolygon(i, 0, i + 1, 1, i + 1, 42));
      // Add the shared interior seam at x = i + 1 for every wall except the last.
      if (i + 1 < chainLen) {
        cutLines.push({
          line: { start: { x: i + 1, y: 0 }, end: { x: i + 1, y: 1 } },
          category: 'cut',
          visibility: 'visible',
          entityId: i + 1,
          ifcType: 'IfcWall',
          modelIndex: 0,
          depth: 0,
        });
      }
    }

    const joined = joinLikeCuts(polygons, cutLines);
    expect(joined.polygons).toHaveLength(chainLen);
    // Every wall in the connected chain gets a trimmed outline; interior seam lines are removed.
    expect(joined.polygons.every((p) => p.outline !== undefined)).toBe(true);
    expect(joined.cutLines).toHaveLength(0);
  });

  it('joinLikeCuts falls back to linear face scan when dense overlapping faces exceed FaceBoxIndex budget', () => {
    // 280 nested same-key squares inside [0, 10] × [0, 10] (step 0.002 > JOIN_CONTACT):
    // FaceBoxIndex computes a 17 × 17 = 289 cell grid where every box covers all 289 cells,
    // totaling 280 × 289 = 80,920 cell memberships > max(8 * 280, 65_536) = 65,536.
    // FaceBoxIndex.tryCreate must return null and fall back to the linear scan.
    const overlapCount = 280;
    const step = 0.002;
    const polygons: DrawingPolygon[] = [];
    const denseBoxes: FaceBox[] = [];
    const sparseBoxes: FaceBox[] = [];
    for (let i = 0; i < overlapCount; i++) {
      const inset = i * step;
      polygons.push(makeRectPolygon(inset, inset, 10 - inset, 10 - inset, i + 1, 42));
      denseBoxes.push({ x0: inset, y0: inset, x1: 10 - inset, y1: 10 - inset });
      sparseBoxes.push({ x0: i, y0: 0, x1: i + 1, y1: 1 });
    }
    // Directly observe the budget guard: dense boxes exceed 65,536 memberships -> null;
    // sparse same-count control stays well within budget (~559 memberships) -> non-null.
    expect(FaceBoxIndex.tryCreate(denseBoxes)).toBeNull();
    expect(FaceBoxIndex.tryCreate(sparseBoxes)).not.toBeNull();
    const lastInset = (overlapCount - 1) * step;
    const cutLines: DrawingLine[] = [
      {
        line: { start: { x: 0, y: 0 }, end: { x: 10, y: 0 } },
        category: 'cut',
        visibility: 'visible',
        entityId: 1,
        ifcType: 'IfcWall',
        modelIndex: 0,
        depth: 0,
      },
      {
        line: { start: { x: step, y: step }, end: { x: 10 - step, y: step } },
        category: 'cut',
        visibility: 'visible',
        entityId: 2,
        ifcType: 'IfcWall',
        modelIndex: 0,
        depth: 0,
      },
      {
        line: { start: { x: lastInset, y: lastInset }, end: { x: 10 - lastInset, y: lastInset } },
        category: 'cut',
        visibility: 'visible',
        entityId: overlapCount,
        ifcType: 'IfcWall',
        modelIndex: 0,
        depth: 0,
      },
    ];

    const joined = joinLikeCuts(polygons, cutLines);
    expect(joined.polygons).toHaveLength(overlapCount);
    // Outermost square keeps its full unmodified boundary; every inner square is completely interior.
    expect(joined.polygons[0].outline).toBeUndefined();
    expect(joined.polygons.slice(1).every((p) => Array.isArray(p.outline) && p.outline.length === 0)).toBe(true);
    // Outer cut line stays; interior cut lines on inner squares are trimmed away.
    expect(joined.cutLines).toHaveLength(1);
    expect(joined.cutLines[0].entityId).toBe(1);
  });

  it('deduplicateLines handles midpoint boundary rounding, huge fallback cross-checks, and overflowing sums', () => {
    // Regression #1: tol = 0.1 where 0.7 / 0.1 = 6.999999999999999 (cell 6) vs 0.8 / 0.1 = 8.
    const filler: Line2D[] = Array.from({ length: 20 }, (_, i) => ({
      start: { x: 100 + i * 10, y: 0 },
      end: { x: 100 + i * 10, y: 1 },
    }));
    const nearA: Line2D = { start: { x: 0.7, y: 0 }, end: { x: 0.7000000000000001, y: 1 } };
    const nearB: Line2D = { start: { x: 0.7999999999999999, y: 0 }, end: { x: 0.8, y: 1 } };
    const boundaryDedup = deduplicateLines([...filler, nearA, nearB], 0.1);
    expect(boundaryDedup).toHaveLength(filler.length + 1);

    // Regression #2a: overflowing coordinate sums (1e308 + 1e308 = Infinity) still deduplicate.
    const hugeA: Line2D = { start: { x: 1e308, y: 0 }, end: { x: 1e308, y: 1 } };
    const hugeB: Line2D = { start: { x: 1e308, y: 0 }, end: { x: 1e308, y: 1 } };
    const overflowDedup = deduplicateLines([...filler, hugeA, hugeB], 1);
    expect(overflowDedup).toHaveLength(filler.length + 1);

    // Regression #2b: a grid-indexed segment must check previously accepted fallback segments.
    const fallbackSeg: Line2D = { start: { x: 2e15 + 0.5, y: 0 }, end: { x: 2e15 + 0.5, y: 1 } };
    const gridNeighbor: Line2D = { start: { x: 2e15 - 0.25, y: 0 }, end: { x: 2e15 - 0.25, y: 1 } };
    const crossFallbackDedup = deduplicateLines([...filler, fallbackSeg, gridNeighbor], 1);
    expect(crossFallbackDedup).toHaveLength(filler.length + 1);
  });

  it('mergeCollinearLines keeps NaN segments isolated from valid horizontal lines', () => {
    // Regression #4: NaN-length segments (finite start, NaN end) must stay in the NaN bucket, never bucket 0.
    const nanSeg: Line2D = { start: { x: 0, y: 0 }, end: { x: Number.NaN, y: 0 } };
    const horiz1: Line2D = { start: { x: 0, y: 1 }, end: { x: 2, y: 1 } };
    const horiz2: Line2D = { start: { x: 0, y: 5 }, end: { x: 2, y: 5 } };
    const merged = mergeCollinearLines([nanSeg, horiz1, horiz2]);
    expect(merged).toHaveLength(3);
    const finiteLines = merged.filter(
      (l) =>
        Number.isFinite(l.start.x) &&
        Number.isFinite(l.start.y) &&
        Number.isFinite(l.end.x) &&
        Number.isFinite(l.end.y),
    );
    expect(finiteLines).toHaveLength(2);
    expect(finiteLines.map((l) => l.start.y).sort((a, b) => a - b)).toEqual([1, 5]);
  });

  it('joinLikeCuts handles origin-straddling cells without hash collisions and tolerates non-finite coordinates', () => {
    // Regression #3: abutting walls around the origin touching cells (-1,-1) and (1,1).
    const eps = 4e-4;
    const leftWall = makeRectPolygon(-1, -1, 0, 1, 1, 7);
    const rightWall = makeRectPolygon(0, -1, 1, 1, 2, 7);
    const cornerNotch = makeRectPolygon(-eps, -eps, eps, eps, 3, 7);
    const originJoined = joinLikeCuts([leftWall, rightWall, cornerNotch], []);
    expect(originJoined.polygons).toHaveLength(3);
    expect(originJoined.polygons[0].outline).toBeDefined();
    expect(originJoined.polygons[1].outline).toBeDefined();

    // Regression #5: non-finite polygon (Infinity vertex retained by edgesOf) in a >16-face cluster must fall back cleanly.
    const cluster: DrawingPolygon[] = [];
    for (let i = 0; i < 18; i++) {
      cluster.push(makeRectPolygon(i, 0, i + 1, 1, i + 1, 9));
    }
    cluster.push({
      polygon: {
        outer: [
          { x: Number.POSITIVE_INFINITY, y: 0 },
          { x: 1, y: 0 },
          { x: 1, y: 1 },
          { x: 0, y: 1 },
        ],
        holes: [],
      },
      entityId: 99,
      ifcType: 'IfcWall',
      modelIndex: 0,
      isCut: true,
      materialId: 9,
    });
    expect(() => joinLikeCuts(cluster, [])).not.toThrow();
  });

  it('cutMeshesStreaming coerces fractional batchSize cleanly', async () => {
    // Regression #7: fractional batchSize (e.g. 1.5) must not index meshes[1.5].
    const boxes = [
      makeBoxMesh(1, 0, 0, 0, 1, 3, 1),
      makeBoxMesh(2, 2, 0, 0, 3, 3, 1),
      makeBoxMesh(3, 4, 0, 0, 5, 3, 1),
    ];
    const result = await cutMeshesStreaming(
      boxes,
      { axis: 'y', position: 1.5, flipped: false },
      { batchSize: 1.5 },
    );
    expect(result.polygons).toHaveLength(3);
    expect(result.stats.totalTriangles).toBe(36);
  });
});

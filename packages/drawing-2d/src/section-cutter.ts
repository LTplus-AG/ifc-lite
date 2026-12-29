/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Section Cutter - Core algorithm for cutting 3D triangle meshes with a plane
 *
 * Generates 2D line segments and reconstructed polygons for architectural drawings.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type {
  Vec3,
  SectionPlaneConfig,
  CutSegment,
  MeshCutResult,
  SectionCutResult,
} from './types.js';
import {
  vec3,
  EPSILON,
  getAxisNormal,
  projectTo2D,
  projectTo2DBasis,
} from './math.js';
import { PolygonBuilder } from './polygon-builder.js';
import { OpenSurfaceIndex } from './open-surface.js';
import { cutPointNoiseCoord } from './cut-noise.js';
import { intersectTrianglePlane, viewedSide } from './plane-side.js';
import { yieldForPaint } from '@ifc-lite/data/yield';

/** Matches `PLANE_EPSILON` and the float32 ULP scale in `plane-side.ts`. */
const PLANE_EPSILON = 1e-5;
const TWO_POW_NEG_22 = 2 ** -22;

// ═══════════════════════════════════════════════════════════════════════════
// SECTION CUTTER CLASS
// ═══════════════════════════════════════════════════════════════════════════

export class SectionCutter {
  private planeNormal: Vec3;
  private planeDistance: number;
  private axis: 'x' | 'y' | 'z';
  private flipped: boolean;
  /** The sign of the signed distance of what the drawing looks at; a vertex on the plane counts on the other side. */
  private viewed: 1 | -1;
  /** Set when `config.customPlane` is supplied — disables cardinal projection. */
  private customPlane: SectionPlaneConfig['customPlane'];
  /** Reusable per-vertex plane-side scratch buffer (1 = viewed side, 0 = far side). */
  private vertexSides = new Uint8Array(0);

  constructor(private config: SectionPlaneConfig) {
    this.axis = config.axis;
    this.flipped = config.flipped;
    this.viewed = viewedSide(config);
    this.customPlane = config.customPlane;

    if (this.customPlane) {
      this.planeNormal = this.customPlane.normal;
      this.planeDistance = this.customPlane.distance;
    } else {
      this.planeNormal = getAxisNormal(config.axis, false);
      this.planeDistance = config.position;
    }
  }

  /**
   * Cut all meshes with the section plane
   */
  cutMeshes(meshes: MeshData[]): SectionCutResult {
    const startTime = performance.now();

    const allSegments: CutSegment[] = [];
    let totalTriangles = 0;
    let intersectedTriangles = 0;

    for (let i = 0; i < meshes.length; i++) {
      const result = this.cutSingleMesh(meshes[i]);
      const segs = result.segments;
      for (let k = 0; k < segs.length; k++) {
        allSegments.push(segs[k]);
      }
      totalTriangles += result.trianglesProcessed;
      intersectedTriangles += result.trianglesIntersected;
    }

    const openSurfaceSegments = new Set<CutSegment>();
    const polygons = new PolygonBuilder().buildPolygons(allSegments, new OpenSurfaceIndex(meshes), openSurfaceSegments);

    const processingTimeMs = performance.now() - startTime;

    return {
      segments: allSegments,
      polygons,
      openSurfaceSegments,
      stats: {
        totalTriangles,
        intersectedTriangles,
        segmentCount: allSegments.length,
        polygonCount: polygons.length,
        processingTimeMs,
      },
    };
  }

  /**
   * Cut a single mesh with the section plane
   */
  cutSingleMesh(mesh: MeshData): MeshCutResult {
    const segments: CutSegment[] = [];
    if (this.config.sectionExcludedIds?.has(mesh.expressId)) {
      return { segments, trianglesProcessed: 0, trianglesIntersected: 0 };
    }
    const { positions, indices, expressId, ifcType, modelIndex, origin, color, materialId } = mesh;

    const triangleCount = indices.length / 3;
    if (triangleCount === 0) {
      return { segments, trianglesProcessed: 0, trianglesIntersected: 0 };
    }

    const nx = this.planeNormal.x;
    const ny = this.planeNormal.y;
    const nz = this.planeNormal.z;
    const dist = this.planeDistance;
    const viewed = this.viewed;
    const hasOrigin = origin !== undefined;
    const ox = hasOrigin ? origin[0] : 0;
    const oy = hasOrigin ? origin[1] : 0;
    const oz = hasOrigin ? origin[2] : 0;

    // Pre-classify each vertex once when `positions` is not larger than `indices`
    // (avoids redundant per-triangle work and fast-rejects non-straddling meshes).
    const vertexCount = Math.floor(positions.length / 3);
    const useVertexSides = vertexCount > 0 && vertexCount <= indices.length;
    let sides: Uint8Array | null = null;

    if (useVertexSides) {
      if (this.vertexSides.length < vertexCount) {
        this.vertexSides = new Uint8Array(vertexCount);
      }
      sides = this.vertexSides;
      let hasViewed = false;
      let hasFar = false;

      for (let v = 0; v < vertexCount; v++) {
        const b = v * 3;
        const px = positions[b];
        const py = positions[b + 1];
        const pz = positions[b + 2];
        const d = hasOrigin
          ? (px + ox) * nx + (py + oy) * ny + (pz + oz) * nz - dist
          : px * nx + py * ny + pz * nz - dist;
        const eps = Math.max(
          PLANE_EPSILON,
          (Math.abs(nx * px) + Math.abs(ny * py) + Math.abs(nz * pz)) * TWO_POW_NEG_22,
        );
        if (d * viewed > eps) {
          sides[v] = 1;
          hasViewed = true;
        } else {
          sides[v] = 0;
          hasFar = true;
        }
      }

      if (!hasViewed) {
        return { segments, trianglesProcessed: triangleCount, trianglesIntersected: 0 };
      }
      if (!hasFar) {
        let allInBounds = true;
        for (let k = 0; k < indices.length; k++) {
          if (indices[k] >= vertexCount) {
            allInBounds = false;
            break;
          }
        }
        if (allInBounds) {
          return { segments, trianglesProcessed: triangleCount, trianglesIntersected: 0 };
        }
      }
    }

    const epsSq = EPSILON * EPSILON;
    const resolvedType = ifcType || 'Unknown';
    const resolvedModel = modelIndex || 0;
    const customPlane = this.customPlane;
    let intersectedCount = 0;

    for (let t = 0; t < triangleCount; t++) {
      const i0 = indices[t * 3];
      const i1 = indices[t * 3 + 1];
      const i2 = indices[t * 3 + 2];

      if (sides !== null) {
        const s0 = i0 < vertexCount ? sides[i0] : 0;
        const s1 = i1 < vertexCount ? sides[i1] : 0;
        const s2 = i2 < vertexCount ? sides[i2] : 0;
        if (s0 === s1 && s1 === s2) continue;
      }

      const b0 = i0 * 3;
      const b1 = i1 * 3;
      const b2 = i2 * 3;
      const p0x = positions[b0], p0y = positions[b0 + 1], p0z = positions[b0 + 2];
      const p1x = positions[b1], p1y = positions[b1 + 1], p1z = positions[b1 + 2];
      const p2x = positions[b2], p2y = positions[b2 + 1], p2z = positions[b2 + 2];

      const w0x = hasOrigin ? p0x + ox : p0x;
      const w0y = hasOrigin ? p0y + oy : p0y;
      const w0z = hasOrigin ? p0z + oz : p0z;
      const w1x = hasOrigin ? p1x + ox : p1x;
      const w1y = hasOrigin ? p1y + oy : p1y;
      const w1z = hasOrigin ? p1z + oz : p1z;
      const w2x = hasOrigin ? p2x + ox : p2x;
      const w2y = hasOrigin ? p2y + oy : p2y;
      const w2z = hasOrigin ? p2z + oz : p2z;

      const d0 = w0x * nx + w0y * ny + w0z * nz - dist;
      const d1 = w1x * nx + w1y * ny + w1z * nz - dist;
      const d2 = w2x * nx + w2y * ny + w2z * nz - dist;

      const e0 = Math.max(
        PLANE_EPSILON,
        (Math.abs(nx * p0x) + Math.abs(ny * p0y) + Math.abs(nz * p0z)) * TWO_POW_NEG_22,
      );
      const e1 = Math.max(
        PLANE_EPSILON,
        (Math.abs(nx * p1x) + Math.abs(ny * p1y) + Math.abs(nz * p1z)) * TWO_POW_NEG_22,
      );
      const e2 = Math.max(
        PLANE_EPSILON,
        (Math.abs(nx * p2x) + Math.abs(ny * p2y) + Math.abs(nz * p2z)) * TWO_POW_NEG_22,
      );

      if (sides === null) {
        const s0 = d0 * viewed > e0;
        const s1 = d1 * viewed > e1;
        const s2 = d2 * viewed > e2;
        if (s0 === s1 && s1 === s2) continue;
      }

      const intersection = intersectTrianglePlane(
        vec3(w0x, w0y, w0z),
        vec3(w1x, w1y, w1z),
        vec3(w2x, w2y, w2z),
        d0, d1, d2, e0, e1, e2, viewed,
      );

      if (intersection) {
        intersectedCount++;

        const p0_2d = customPlane
          ? projectTo2DBasis(intersection.p0, customPlane.origin, customPlane.tangent, customPlane.bitangent)
          : projectTo2D(intersection.p0, this.axis, this.flipped);
        const p1_2d = customPlane
          ? projectTo2DBasis(intersection.p1, customPlane.origin, customPlane.tangent, customPlane.bitangent)
          : projectTo2D(intersection.p1, this.axis, this.flipped);

        const dx = p1_2d.x - p0_2d.x;
        const dy = p1_2d.y - p0_2d.y;
        if (dx * dx + dy * dy < epsSq) {
          continue;
        }

        const maxLocal = Math.max(
          Math.abs(p0x), Math.abs(p0y), Math.abs(p0z),
          Math.abs(p1x), Math.abs(p1y), Math.abs(p1z),
          Math.abs(p2x), Math.abs(p2y), Math.abs(p2z),
        );

        segments.push({
          p0: intersection.p0,
          p1: intersection.p1,
          p0_2d,
          p1_2d,
          entityId: expressId,
          ifcType: resolvedType,
          modelIndex: resolvedModel,
          color,
          ...(materialId !== undefined ? { materialId } : {}),
          localMaxCoord: cutPointNoiseCoord(
            positions, i0, i1, i2, this.config, maxLocal, intersection,
          ),
        });
      }
    }

    return {
      segments,
      trianglesProcessed: triangleCount,
      trianglesIntersected: intersectedCount,
    };
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// STREAMING SECTION CUTTER (for large models)
// ═══════════════════════════════════════════════════════════════════════════

export interface StreamingSectionCutterOptions {
  /** Callback when a batch of segments is ready */
  onSegments?: (segments: CutSegment[], progress: number) => void;
  /** Batch size for streaming (number of meshes per batch) */
  batchSize?: number;
  /** Yield to event loop every N milliseconds */
  yieldIntervalMs?: number;
}

/**
 * Streaming section cutter for large models
 * Processes meshes in batches to avoid blocking the main thread
 */
export async function cutMeshesStreaming(
  meshes: MeshData[],
  config: SectionPlaneConfig,
  options: StreamingSectionCutterOptions = {}
): Promise<SectionCutResult> {
  const { onSegments, batchSize = 100, yieldIntervalMs = 16 } = options;

  const cutter = new SectionCutter(config);
  const startTime = performance.now();

  const allSegments: CutSegment[] = [];
  let totalTriangles = 0;
  let intersectedTriangles = 0;
  let lastYield = performance.now();

  const step = Number.isFinite(batchSize) ? Math.max(1, Math.trunc(batchSize)) : Math.max(1, meshes.length);

  for (let i = 0; i < meshes.length; i += step) {
    const end = Math.min(i + step, meshes.length);
    const batchSegments: CutSegment[] = [];

    for (let m = i; m < end; m++) {
      const result = cutter.cutSingleMesh(meshes[m]);
      const segs = result.segments;
      for (let k = 0; k < segs.length; k++) {
        const seg = segs[k];
        batchSegments.push(seg);
        allSegments.push(seg);
      }
      totalTriangles += result.trianglesProcessed;
      intersectedTriangles += result.trianglesIntersected;
    }

    const progress = Math.min(1, end / meshes.length);
    onSegments?.(batchSegments, progress);

    const now = performance.now();
    if (now - lastYield > yieldIntervalMs) {
      await yieldForPaint();
      lastYield = performance.now();
    }
  }

  const openSurfaceSegments = new Set<CutSegment>();
  const polygons = new PolygonBuilder().buildPolygons(allSegments, new OpenSurfaceIndex(meshes), openSurfaceSegments);

  const processingTimeMs = performance.now() - startTime;

  return {
    segments: allSegments,
    polygons,
    openSurfaceSegments,
    stats: {
      totalTriangles,
      intersectedTriangles,
      segmentCount: allSegments.length,
      polygonCount: polygons.length,
      processingTimeMs,
    },
  };
}

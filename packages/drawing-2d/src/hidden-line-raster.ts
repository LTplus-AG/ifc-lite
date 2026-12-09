/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Internal software depth rasterizer backing HiddenLineClassifier.
 *
 * Rasterizes the KEPT half of the section - flip-adjusted signed depth
 * `d` in `[-occluderDepth, 0]`, see the sign-convention comment in
 * projection-bands.ts - into a per-pixel minimum buffer of VIEW DEPTHS
 * (`-d`): 0 at the cut plane, increasing into the kept half, smaller means
 * nearer the viewer. Before issue #2639 the rasterizer sampled the CUT-AWAY
 * half instead, so nothing that could actually occlude was ever rasterized.
 *
 * Depth and 2D projection reuse the exact plane-aware helpers the line
 * producers use (`signedDepth` / `projectPointForPlane`), so the buffer and
 * the lines sampled against it agree on frame and sign by construction,
 * for cardinal and custom planes alike.
 *
 * The vertex fetch, the projected-extent walk and the barycentric test are
 * shared with the shaded colour raster via `raster-core.ts`. The per-pixel
 * loop below is NOT shared: this one maps the extent onto `width - 1` (pixel
 * CENTRES sit on the bounds edges), which is right for sampling a buffer and
 * wrong for an image whose rectangle must cover the extent exactly, so
 * `color-raster.ts` maps edge-to-edge instead.
 *
 * Internal module: not exported from the package index.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { Bounds2D, SectionPlaneConfig } from './types.js';
import { EPSILON } from './math.js';
import { signedDepth, projectPointForPlane } from './projection-bands.js';
import type { RasterVertex } from './raster-core.js';
import { getVertex, barycentricCoords, computeProjectedBounds, MIN_PIXEL_AREA, OPAQUE_ALPHA, pixelArea2 } from './raster-core.js';

/** Identity of an element across federated models, as one exact double. */
export function ownerKey(modelIndex: number | undefined, expressId: number): number {
  return (modelIndex ?? 0) * 4294967296 + expressId;
}

export interface DepthRaster {
  /** Per-pixel minimum view depth; Infinity where nothing rasterized. */
  buffer: Float32Array;
  /** Per pixel, {@link ownerKey} of the element that wrote `buffer`. */
  owner: Float64Array;
  /**
   * Per pixel, the minimum view depth among elements OTHER than `owner`;
   * Infinity where there is none. Lets a line be tested against everything but
   * its own element (#12711) without a buffer per element.
   */
  other: Float32Array;
  /**
   * Per pixel, how the depth of the surface in `buffer` changes from one pixel to the next along x (`gradX`) and y
   * (`gradY`): 0 for a face seen square on, large for one seen at a glancing angle. `buffer` holds the depth at the
   * pixel's centre; with these, the depth of the same surface anywhere in the pixel.
   */
  gradX: Float32Array;
  gradY: Float32Array;
  /** The same gradients for the surface in `other`. */
  otherGradX: Float32Array;
  otherGradY: Float32Array;
  width: number;
  height: number;
  bounds: Bounds2D;
}

/**
 * 2D bounds of every occluder vertex whose view depth lies in
 * `[0, occluderDepth]` (the kept half of the section), grown by a 1% margin
 * so geometry on the exact edge still rasterizes cleanly. Empty (non-finite)
 * when no vertex is in the window: the caller degrades to "everything
 * visible".
 */
export function computeOccluderBounds(
  meshes: MeshData[],
  plane: SectionPlaneConfig,
  occluderDepth: number,
): Bounds2D {
  return computeProjectedBounds(meshes, plane, occluderDepth, 0.01);
}

/**
 * Build the min-view-depth raster for the kept half of the section.
 * Returns `null` when the bounds are empty or degenerate (no in-window
 * occluder and none supplied): nothing can occlude, so the caller must
 * classify every line visible instead of sampling a buffer with NaN
 * coordinates (which classified EVERYTHING hidden - issue #2639).
 */
export function buildDepthRaster(
  meshes: MeshData[],
  plane: SectionPlaneConfig,
  occluderDepth: number,
  size: DepthRasterSizing,
  depthBias: number,
  bounds?: Bounds2D,
): DepthRaster | null {
  const raster = createDepthRaster(bounds ?? computeOccluderBounds(meshes, plane, occluderDepth), size);
  if (raster) rasterizeOccluders(raster, meshes, plane, occluderDepth, depthBias);
  return raster;
}

/**
 * How many pixels a depth raster gets.
 *
 * `resolution` is the minimum number of pixels on the longest axis. When a
 * positive `maxPixelSize` (model units) is supplied and `resolution` leaves a
 * pixel larger than `maxPixelSize`, the longest axis gets
 * `ceil(longest / maxPixelSize)` pixels instead, so a pixel on a long building
 * is not 1/1024 of its whole length (issue #12711). `maxPixels` bounds the
 * total pixels added by `maxPixelSize` (including slivers where the short axis
 * rounds to 1 pixel), while a caller-supplied `resolution` remains the
 * longest-axis floor and therefore overrides `maxPixels`.
 */
export interface DepthRasterSizing {
  resolution: number;
  maxPixelSize: number;
  maxPixels: number;
}

/** Width and height of a depth raster over a `boundsWidth` x `boundsHeight` extent. */
export function depthRasterSize(
  boundsWidth: number,
  boundsHeight: number,
  { resolution, maxPixelSize, maxPixels }: DepthRasterSizing,
): { width: number; height: number } {
  const aspect = boundsWidth / boundsHeight;
  const elongation = aspect > 1 ? aspect : 1 / aspect;
  let pixels = resolution;
  if (maxPixelSize > 0) pixels = Math.max(pixels, Math.ceil(Math.max(boundsWidth, boundsHeight) / maxPixelSize));
  // The short axis gets about pixels / elongation, so the total is about
  // pixels^2 / elongation.
  // A sliver whose short axis would round below one pixel still gets a one
  // pixel short axis, so there the total is `pixels` itself: bound that too.
  if (maxPixels > 0) {
    pixels = Math.max(resolution, Math.min(pixels, maxPixels, Math.floor(Math.sqrt(maxPixels * elongation))));
  }
  // Same split as the fixed-resolution raster had, so a compact drawing's
  // raster is unchanged.
  return aspect > 1
    ? { width: pixels, height: Math.max(1, Math.floor(pixels / aspect)) }
    : { width: Math.max(1, Math.floor(pixels * aspect)), height: pixels };
}

/**
 * An empty raster over `b`, or `null` when `b` is empty or degenerate.
 * Occluders are added with {@link rasterizeOccluders}, in any number of
 * batches: each pixel keeps the minimum, so the order of batches never matters.
 */
export function createDepthRaster(b: Bounds2D, size: DepthRasterSizing): DepthRaster | null {
  const boundsWidth = b.max.x - b.min.x;
  const boundsHeight = b.max.y - b.min.y;

  if (
    !Number.isFinite(boundsWidth) ||
    !Number.isFinite(boundsHeight) ||
    boundsWidth < EPSILON ||
    boundsHeight < EPSILON
  ) {
    return null;
  }

  const { width, height } = depthRasterSize(boundsWidth, boundsHeight, size);

  const buffer = new Float32Array(width * height);
  buffer.fill(Infinity);
  const owner = new Float64Array(width * height).fill(-1);
  const other = new Float32Array(width * height).fill(Infinity);
  const grad = () => new Float32Array(width * height);
  return { buffer, owner, other, gradX: grad(), gradY: grad(), otherGradX: grad(), otherGradY: grad(), width, height, bounds: b };
}

/** Rasterize one batch of occluders into `raster`. */
export function rasterizeOccluders(
  raster: DepthRaster,
  meshes: readonly MeshData[],
  plane: SectionPlaneConfig,
  occluderDepth: number,
  depthBias: number,
): void {
  for (const mesh of meshes) rasterizeMesh(raster, mesh, plane, occluderDepth, depthBias);
}

function rasterizeMesh(
  raster: DepthRaster,
  mesh: MeshData,
  plane: SectionPlaneConfig,
  occluderDepth: number,
  depthBias: number,
): void {
  // A translucent mesh (a glazing pane) does not hide what lies behind it:
  // its own edges are still drawn, but it writes no depth.
  if (mesh.color[3] < OPAQUE_ALPHA) return;
  const { positions, indices, origin } = mesh;
  const key = ownerKey(mesh.modelIndex, mesh.expressId);
  const triangleCount = indices.length / 3;

  const inWindow = (viewDepth: number) => viewDepth >= 0 && viewDepth <= occluderDepth;

  for (let t = 0; t < triangleCount; t++) {
    const v0 = getVertex(positions, indices[t * 3], origin);
    const v1 = getVertex(positions, indices[t * 3 + 1], origin);
    const v2 = getVertex(positions, indices[t * 3 + 2], origin);

    const depth0 = -signedDepth(v0, plane);
    const depth1 = -signedDepth(v1, plane);
    const depth2 = -signedDepth(v2, plane);

    // Skip triangles entirely outside the kept-half window.
    if (!inWindow(depth0) && !inWindow(depth1) && !inWindow(depth2)) {
      continue;
    }

    const uv0 = projectPointForPlane(v0, plane);
    const uv1 = projectPointForPlane(v1, plane);
    const uv2 = projectPointForPlane(v2, plane);

    rasterizeTriangle(
      raster,
      { x: uv0.x, y: uv0.y, depth: depth0 },
      { x: uv1.x, y: uv1.y, depth: depth1 },
      { x: uv2.x, y: uv2.y, depth: depth2 },
      depthBias,
      key,
    );
  }
}

function rasterizeTriangle(
  raster: DepthRaster,
  p0: RasterVertex,
  p1: RasterVertex,
  p2: RasterVertex,
  depthBias: number,
  key: number,
): void {
  const { buffer, owner, other, gradX, gradY, otherGradX, otherGradY, width, height, bounds } = raster;

  const toPixelX = (x: number) => ((x - bounds.min.x) / (bounds.max.x - bounds.min.x)) * (width - 1);
  const toPixelY = (y: number) =>
    ((y - bounds.min.y) / (bounds.max.y - bounds.min.y)) * (height - 1);

  const px0 = { x: toPixelX(p0.x), y: toPixelY(p0.y), depth: p0.depth };
  const px1 = { x: toPixelX(p1.x), y: toPixelY(p1.y), depth: p1.depth };
  const px2 = { x: toPixelX(p2.x), y: toPixelY(p2.y), depth: p2.depth };

  // A face seen edge-on has no area in the drawing and covers no pixel. The barycentric test of a zero-area triangle
  // is rounding noise at pixel coordinates in the hundreds, and wrote the depth of one of its corners into pixels along
  // it: the sill and head of a window opening hid the wall's own edge along them.
  const cross = pixelArea2(px0, px1, px2);
  if (!(Math.abs(cross) > MIN_PIXEL_AREA)) return;
  // The face's depth gradient over the pixel grid: depth = gx * x + gy * y + c.
  const e1 = px1.depth - px0.depth, e2 = px2.depth - px0.depth;
  const gx = (e1 * (px2.y - px0.y) - e2 * (px1.y - px0.y)) / cross;
  const gy = (e2 * (px1.x - px0.x) - e1 * (px2.x - px0.x)) / cross;

  const minX = Math.max(0, Math.floor(Math.min(px0.x, px1.x, px2.x)));
  const maxX = Math.min(width - 1, Math.ceil(Math.max(px0.x, px1.x, px2.x)));
  const minY = Math.max(0, Math.floor(Math.min(px0.y, px1.y, px2.y)));
  const maxY = Math.min(height - 1, Math.ceil(Math.max(px0.y, px1.y, px2.y)));

  for (let py = minY; py <= maxY; py++) {
    for (let px = minX; px <= maxX; px++) {
      const bary = barycentricCoords(px + 0.5, py + 0.5, px0, px1, px2);

      if (bary.u >= 0 && bary.v >= 0 && bary.w >= 0) {
        const depth = bary.u * px0.depth + bary.v * px1.depth + bary.w * px2.depth;

        // The above-cut portion of a straddling triangle is cut away by the
        // section and must not occlude anything in the kept half.
        if (depth < -depthBias) {
          continue;
        }

        const idx = py * width + px;
        if (depth < buffer[idx]) {
          // A new nearest from a different element demotes the old nearest to
          // the runner-up; from the same element the runner-up is unchanged.
          if (owner[idx] !== key) {
            other[idx] = buffer[idx];
            otherGradX[idx] = gradX[idx];
            otherGradY[idx] = gradY[idx];
          }
          buffer[idx] = depth;
          owner[idx] = key;
          gradX[idx] = gx;
          gradY[idx] = gy;
        } else if (owner[idx] !== key && depth < other[idx]) {
          other[idx] = depth;
          otherGradX[idx] = gx;
          otherGradY[idx] = gy;
        }
      }
    }
  }
}

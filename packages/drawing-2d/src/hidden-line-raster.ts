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

// Keep the three nearest faces at the centre, even when they share an owner.
// The final slot reserves the nearest face from a different element, so a
// nearest-extent line can still test an occluder after ignoring its own faces.
const NEAREST_FACES = 3;
const DEPTH_SLOTS = NEAREST_FACES + 1;

export interface DepthRaster {
  /** Centre depths and their per-pixel gradients, with four slots per pixel. */
  depths: Float32Array;
  gradX: Float32Array;
  gradY: Float32Array;
  /** Element identity for each face slot. */
  owners: Float64Array;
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

  const slots = width * height * DEPTH_SLOTS;
  return {
    depths: new Float32Array(slots).fill(Infinity),
    gradX: new Float32Array(slots),
    gradY: new Float32Array(slots),
    owners: new Float64Array(slots).fill(-1),
    width, height, bounds: b,
  };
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
  const { width, height, bounds } = raster;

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
  const gx = Math.fround((e1 * (px2.y - px0.y) - e2 * (px1.y - px0.y)) / cross);
  const gy = Math.fround((e2 * (px1.x - px0.x) - e1 * (px2.x - px0.x)) / cross);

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

        retainDepth(raster, py * width + px, Math.fround(depth), key, gx, gy);
      }
    }
  }
}

function retainDepth(raster: DepthRaster, pixel: number, depth: number, owner: number, gx: number, gy: number): void {
  const { depths, owners, gradX, gradY } = raster;
  const first = pixel * DEPTH_SLOTS;
  const other = first + NEAREST_FACES;
  if (owner !== owners[first]) {
    if (depth < depths[first]) {
      depths[other] = depths[first];
      owners[other] = owners[first];
      gradX[other] = gradX[first];
      gradY[other] = gradY[first];
    } else if (depth < depths[other]) {
      depths[other] = depth;
      owners[other] = owner;
      gradX[other] = gx;
      gradY[other] = gy;
    }
  }

  for (let slot = first; slot < other; slot++) {
    const previousDepth = depths[slot];
    const previousOwner = owners[slot];
    const previousX = gradX[slot], previousY = gradY[slot];
    // An equal sample plane from the same owner cannot add another occluder.
    if (depth === previousDepth && owner === previousOwner && gx === previousX && gy === previousY) return;
    if (depth >= previousDepth) continue;
    depths[slot] = depth;
    owners[slot] = owner;
    gradX[slot] = gx;
    gradY[slot] = gy;
    if (previousDepth === Infinity) return;
    depth = previousDepth;
    owner = previousOwner;
    gx = previousX;
    gy = previousY;
  }
}

/** Test retained faces at the line sample, skipping only the line's nearest-extent owner. */
export function isDepthSampleVisible(
  raster: DepthRaster, pixel: number, ox: number, oy: number, lineDepth: number, depthBias: number, owner: number | undefined,
): boolean {
  const { depths, owners, gradX, gradY } = raster;
  const start = pixel * DEPTH_SLOTS;
  for (let slot = start; slot < start + DEPTH_SLOTS; slot++) {
    const centre = depths[slot];
    if (owners[slot] === owner || lineDepth <= centre + depthBias) continue;
    // Carry a face away from the viewer at the sample. Carrying it nearer
    // would hide lines that were already visible at the centre depth.
    const sample = centre + Math.max(0, gradX[slot] * ox + gradY[slot] * oy);
    if (lineDepth > sample + depthBias) return false;
  }
  return true;
}

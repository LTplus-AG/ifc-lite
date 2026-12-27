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
 * The vertex fetch and the projected-extent walk are shared with the shaded
 * colour raster via `raster-core.ts`; the barycentric test is the one there,
 * written out in the loop. The per-pixel loop below is NOT shared: this one maps the extent onto `width - 1` (pixel
 * CENTRES sit on the bounds edges), which is right for sampling a buffer and
 * wrong for an image whose rectangle must cover the extent exactly, so
 * `color-raster.ts` maps edge-to-edge instead.
 *
 * Internal module: not exported from the package index.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { Bounds2D, SectionPlaneConfig } from './types.js';
import { EPSILON } from './math.js';
import { signedDepth, projectPointForPlane } from './projection-depth.js';
import { getVertex, computeProjectedBounds, MIN_PIXEL_AREA, OPAQUE_ALPHA } from './raster-core.js';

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
function depthRasterSize(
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
  raster: DepthRaster, meshes: readonly MeshData[], plane: SectionPlaneConfig, occluderDepth: number, depthBias: number,
): void {
  let pixels = new Float64Array(0); // one buffer for the whole batch, as large as its largest mesh needs
  for (const mesh of meshes) {
    // A translucent mesh (a glazing pane) does not hide what lies behind it:
    // its own edges are still drawn, but it writes no depth.
    if (mesh.color[3] < OPAQUE_ALPHA) continue;
    const { positions, indices } = mesh;
    // Each vertex is transformed once, not once per triangle corner. A mesh whose indices name only a few vertices of a
    // large shared array has its corners transformed instead, so the work and the memory never exceed one per corner.
    const vertexCount = Math.ceil(positions.length / 3);
    const perVertex = vertexCount <= indices.length;
    const count = perVertex ? vertexCount : indices.length;
    if (pixels.length < count * 3) pixels = new Float64Array(count * 3);
    if (toPixels(raster, mesh, plane, perVertex ? undefined : indices, count, occluderDepth, pixels)) {
      rasterizeMesh(raster, mesh, pixels, count, perVertex, occluderDepth, depthBias);
    }
  }
}

/**
 * Pixel x, pixel y and view depth of `count` vertices, or of the vertices `corners` names, into `out`. Returns false, with
 * only the depths written, when no vertex is in the kept-half window: no triangle of the mesh is drawn then.
 */
function toPixels(
  raster: DepthRaster, mesh: MeshData, plane: SectionPlaneConfig, corners: Uint32Array | undefined, count: number,
  occluderDepth: number, out: Float64Array,
): boolean {
  const { width, height, bounds } = raster;
  const { positions, origin } = mesh;
  const minX = bounds.min.x, minY = bounds.min.y;
  const boundsWidth = bounds.max.x - minX, boundsHeight = bounds.max.y - minY;
  let reached = false;
  for (let i = 0; i < count; i++) {
    const viewDepth = -signedDepth(getVertex(positions, corners ? corners[i] : i, origin), plane);
    out[i * 3 + 2] = viewDepth;
    if (viewDepth >= 0 && viewDepth <= occluderDepth) reached = true;
  }
  if (!reached) return false;
  for (let i = 0; i < count; i++) {
    const uv = projectPointForPlane(getVertex(positions, corners ? corners[i] : i, origin), plane);
    out[i * 3] = ((uv.x - minX) / boundsWidth) * (width - 1);
    out[i * 3 + 1] = ((uv.y - minY) / boundsHeight) * (height - 1);
  }
  return true;
}

function rasterizeMesh(
  raster: DepthRaster, mesh: MeshData, pixels: Float64Array, count: number, perVertex: boolean, occluderDepth: number, depthBias: number,
): void {
  const { indices } = mesh;
  const key = ownerKey(mesh.modelIndex, mesh.expressId);
  const inWindow = (viewDepth: number) => viewDepth >= 0 && viewDepth <= occluderDepth;

  for (let corner = 0; corner < indices.length; corner += 3) {
    const i0 = perVertex ? indices[corner] : corner;
    const i1 = perVertex ? indices[corner + 1] : corner + 1;
    const i2 = perVertex ? indices[corner + 2] : corner + 2;
    // A corner that names no vertex has no position, so its triangle covers nothing. Past `count` the buffer holds an
    // earlier mesh.
    if (!(i0 < count && i1 < count && i2 < count)) continue;

    const depth0 = pixels[i0 * 3 + 2], depth1 = pixels[i1 * 3 + 2], depth2 = pixels[i2 * 3 + 2];
    // Skip triangles entirely outside the kept-half window.
    if (!inWindow(depth0) && !inWindow(depth1) && !inWindow(depth2)) continue;

    rasterizeTriangle(
      raster,
      pixels[i0 * 3], pixels[i0 * 3 + 1], depth0,
      pixels[i1 * 3], pixels[i1 * 3 + 1], depth1,
      pixels[i2 * 3], pixels[i2 * 3 + 1], depth2,
      depthBias, key,
    );
  }
}

/** Largest pixel offset from a corner for which {@link rasterizeTriangle} narrows its rows. */
const MAX_NARROWED_SPAN = 2 ** 32;
/** Pixels each end of a narrowed row is widened by, against rounding in the column. */
const COLUMN_SLACK = 2 ** -10;

/**
 * Write one triangle, given in pixel coordinates. The weights are those of `barycentricCoords` (raster-core.ts), operation
 * for operation, with the terms that do not change along a row or a triangle taken out of the loop.
 *
 * Each row scans only the columns that can pass the test; the test itself still decides every scanned pixel. Why no
 * passing pixel is left out: let x, y be a pixel centre's offset from corner 0, m the largest edge component, S >= |x| + |y|
 * over the whole box, e = 2^-53 and K = m^3 * S * |invDenom|. In exact arithmetic on the rounded dot products, v and w are
 * linear in x along a row, and u = 1 - v - w. |dot00|, |dot01|, |dot11| <= 2m^2 and |dot02|, |dot12| <= m * S, so to first order:
 *  - the tested v and w are each within 20eK of their exact line, and the tested u within e(2 + 56K) of its own;
 *  - `slope * x + base` as computed below is within 24eK of the line for v and w, and within e(2 + 56K) for u.
 * A pixel that passes therefore has `slope * x + base >= -e(4 + 112K)`, and `slack` = 1e-14 * (1 + 8K) = e(90 + 720K) is
 * over six times that. What is left is rounding in the column itself (the division, and moving by x0): with every offset
 * at most 2^32 (so |x0| < 2^34) that is under 2^-15 pixel, and each end is widened by `COLUMN_SLACK`. Larger, infinite and
 * NaN offsets scan the full row. A thin triangle has a large K, so its rows are simply narrowed less.
 */
function rasterizeTriangle(
  raster: DepthRaster,
  x0: number, y0: number, depth0: number,
  x1: number, y1: number, depth1: number,
  x2: number, y2: number, depth2: number,
  depthBias: number, key: number,
): void {
  const { width, height, depths } = raster;
  const v0x = x1 - x0, v0y = y1 - y0, v1x = x2 - x0, v1y = y2 - y0;

  // A face seen edge-on has no area in the drawing and covers no pixel. The barycentric test of a zero-area triangle
  // is rounding noise at pixel coordinates in the hundreds, and wrote the depth of one of its corners into pixels along
  // it: the sill and head of a window opening hid the wall's own edge along them.
  const cross = v0x * v1y - v1x * v0y; // `pixelArea2`
  if (!(Math.abs(cross) > MIN_PIXEL_AREA)) return;

  const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
  const maxX = Math.min(width - 1, Math.ceil(Math.max(x0, x1, x2)));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
  const maxY = Math.min(height - 1, Math.ceil(Math.max(y0, y1, y2)));

  const dot00 = v0x * v0x + v0y * v0y;
  const dot01 = v0x * v1x + v0y * v1y;
  const dot11 = v1x * v1x + v1y * v1y;
  const denom = dot00 * dot11 - dot01 * dot01;
  if (Math.abs(denom) < 1e-10) return;
  const invDenom = 1 / denom;

  // The face's depth gradient over the pixel grid: depth = gx * x + gy * y + c.
  const e1 = depth1 - depth0, e2 = depth2 - depth0;
  const gx = Math.fround((e1 * v1y - e2 * v0y) / cross);
  const gy = Math.fround((e2 * v0x - e1 * v1x) / cross);

  const slopeV = (dot11 * v0x - dot01 * v1x) * invDenom;
  const slopeW = (dot00 * v1x - dot01 * v0x) * invDenom;
  const slopeU = -slopeV - slopeW;
  const span = Math.max(Math.abs(minX + 0.5 - x0), Math.abs(maxX + 0.5 - x0))
    + Math.max(Math.abs(minY + 0.5 - y0), Math.abs(maxY + 0.5 - y0));
  const edge = Math.max(Math.abs(v0x), Math.abs(v0y), Math.abs(v1x), Math.abs(v1y));
  const slack = 1e-14 * (1 + 8 * edge * edge * edge * span * Math.abs(invDenom));
  const narrow = span <= MAX_NARROWED_SPAN && edge <= MAX_NARROWED_SPAN;

  for (let py = minY; py <= maxY; py++) {
    const y = py + 0.5 - y0;
    const v0yy = v0y * y, v1yy = v1y * y;
    let from = minX, to = maxX;
    if (narrow) {
      const baseV = (dot11 * v0yy - dot01 * v1yy) * invDenom;
      const baseW = (dot00 * v1yy - dot01 * v0yy) * invDenom;
      const baseU = 1 - baseV - baseW;
      let lo = -Infinity, hi = Infinity;
      if (slopeV > 0) lo = (-slack - baseV) / slopeV;
      else if (slopeV < 0) hi = (-slack - baseV) / slopeV;
      if (slopeW > 0) lo = Math.max(lo, (-slack - baseW) / slopeW);
      else if (slopeW < 0) hi = Math.min(hi, (-slack - baseW) / slopeW);
      if (slopeU > 0) lo = Math.max(lo, (-slack - baseU) / slopeU);
      else if (slopeU < 0) hi = Math.min(hi, (-slack - baseU) / slopeU);
      from = Math.max(minX, Math.ceil(lo + x0 - 0.5 - COLUMN_SLACK));
      to = Math.min(maxX, Math.floor(hi + x0 - 0.5 + COLUMN_SLACK));
    }
    for (let px = from; px <= to; px++) {
      const x = px + 0.5 - x0;
      const dot02 = v0x * x + v0yy;
      const dot12 = v1x * x + v1yy;
      const v = (dot11 * dot02 - dot01 * dot12) * invDenom;
      const w = (dot00 * dot12 - dot01 * dot02) * invDenom;
      const u = 1 - v - w;
      if (!(u >= 0 && v >= 0 && w >= 0)) continue;

      const exact = u * depth0 + v * depth1 + w * depth2;
      // The above-cut portion of a straddling triangle is cut away by the
      // section and must not occlude anything in the kept half.
      if (exact < -depthBias) continue;

      const depth = Math.fround(exact);
      const pixel = py * width + px;
      const first = pixel * DEPTH_SLOTS;
      // Not nearer than any face held here: `retainDepth` would change nothing. A NaN on either side goes on to it.
      if (depth >= depths[first + 2] && depth >= depths[first + 3] && depth >= depths[first + 1] && depth >= depths[first]) continue;
      retainDepth(raster, pixel, depth, key, gx, gy);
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

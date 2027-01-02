/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Silhouettes of curved surfaces: a round column or a pipe seen side-on, a
 * curved wall, a helical stringer.
 *
 * A tessellated curved surface has no crease along its outline: the outline
 * runs along SMOOTH edges, whose faces meet under the crease angle, and the
 * mesh silhouette path dropped every smooth edge, so such a surface drew only
 * its end caps. A smooth edge is on the outline where the surface folds over
 * in the view: both of its faces lie on the same side of the edge as drawn.
 * That is decided from the faces' own corners, never from their winding.
 *
 * A face seen exactly edge-on (the top facet of a tube seen level, a level
 * strip of a terrain seen from the side) has no area in the view. The edge
 * between it and a face toward the viewer is on the outline only when the
 * surface beyond the edge-on faces turns back to the same side; when it runs
 * on to the other side, the edge is a line through the middle of the surface.
 *
 * Such a line lies on the rim of its own surface, and within a pixel of the
 * hidden-line raster that surface is nearer than the line, so the raster would
 * hide the line behind its own surface. The line is therefore tested against
 * the raster of every OTHER element only, and against its own element exactly:
 * it carries the triangles of its own mesh that lie in front of part of it
 * (`ownOccluders`, the front of a pipe in front of its bore), found in the
 * mesh's own coordinates, so a wall thinner than a raster pixel still hides
 * the bore behind it at any drawing size.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { DrawingLine, Point2D, SectionPlaneConfig, Vec3 } from './types.js';
import { vec3Dot } from './math.js';
import { projectPointForPlane, signedDepth } from './projection-depth.js';
import { getVertex, OPAQUE_ALPHA } from './raster-core.js';

/**
 * The least turn (radians, 1.5°) between the faces of a smooth edge for it to be an outline. A tessellated tube turns
 * by 360°/n at every edge, 1.5° only past 240 sides; a terrain with millimetres of noise over cells of decimetres
 * turns by under 1°, and every such fold seen level would draw a line across it.
 */
const SMOOTH_SILHOUETTE_MIN_ANGLE = (1.5 * Math.PI) / 180;

/**
 * Edge-on faces walked at most from one edge: a whole level strip of a tube or a terrain. Past it the edge is drawn
 * as no outline, as before curved outlines were drawn, rather than risk a line through the surface.
 */
const MAX_WALK = 256;

/** A mesh's welded faces and edges, as `EdgeExtractor.extractEdges` builds them, and the view. */
export interface SmoothFoldMesh {
  /** Unit view direction; a face is toward the viewer when its normal's dot product with it is under `-epsilon`, edge-on within `epsilon`. */
  view: Vec3;
  epsilon: number;
  /** Local positions of the mesh. */
  positions: Float32Array;
  /** The three welded vertex indices of each face. */
  faceVertices: readonly number[];
  /** Outward unit normal of each face. */
  normals: readonly Vec3[];
  /** Cosine of the crease angle: faces whose normals' dot product is at least this meet smoothly. */
  creaseCos: number;
  /** The faces on each edge, keyed `min * vertexCount + max` of its welded vertices. */
  edges: ReadonlyMap<number, { faceIndices: number[] }>;
  vertexCount: number;
}

/**
 * The far corner (a welded vertex) of a face of the smooth edge `edge`, turned by `dihedral` radians, when the edge is
 * on the outline of its surface; the surface lies on that corner's side of the edge in the view. -1 when it is not.
 */
export function smoothOutlineCorner(
  mesh: SmoothFoldMesh, edge: { v0Idx: number; v1Idx: number; faceIndices: number[] }, dihedral: number,
): number {
  const { v0Idx: a, v1Idx: b, faceIndices: f } = edge;
  if (f.length !== 2 || dihedral <= SMOOTH_SILHOUETTE_MIN_ANGLE) return -1;
  const face = smoothOutlineFace(mesh, a, b, f[0], f[1]);
  return face < 0 ? -1 : farCorner(mesh, face, a, b);
}

function facesOn(mesh: SmoothFoldMesh, a: number, b: number): readonly number[] {
  return mesh.edges.get(Math.min(a, b) * mesh.vertexCount + Math.max(a, b))?.faceIndices ?? [];
}

/** The face whose far corner marks the side of the surface, when the smooth edge `a`-`b` between `f0` and `f1` is on the outline; else -1. */
function smoothOutlineFace(mesh: SmoothFoldMesh, a: number, b: number, f0: number, f1: number): number {
  const { view, epsilon } = mesh;
  const d0 = vec3Dot(mesh.normals[f0], view), d1 = vec3Dot(mesh.normals[f1], view);
  const on0 = Math.abs(d0) <= epsilon, on1 = Math.abs(d1) <= epsilon;
  if (on0 && on1) return -1;
  const side = sideOfEdge(mesh, a, b, view);
  if (!on0 && !on1) return side(farCorner(mesh, f0, a, b)) * side(farCorner(mesh, f1, a, b)) > 0 ? f0 : -1;
  // Beside an edge-on face: drawn from the side of the face toward the viewer only, so a strip seen edge-on is drawn once.
  const front = on0 ? f1 : f0;
  if (vec3Dot(mesh.normals[front], view) >= -epsilon) return -1;
  const near = side(farCorner(mesh, front, a, b));
  return near !== 0 && foldsBeyond(mesh, front, on0 ? f0 : f1, near, side) ? front : -1;
}

/**
 * A fold requires a smooth continuation beyond the edge-on strip on the same projected side as `front`.
 * A continuation to the other side rules it out. An open strip with no return face, or a walk cut short by
 * `MAX_WALK`, does not establish a fold.
 */
function foldsBeyond(mesh: SmoothFoldMesh, front: number, edgeOn: number, near: number, side: (p: number) => number): boolean {
  const { view, epsilon } = mesh;
  const seen = new Set<number>([front, edgeOn]);
  const queue = [edgeOn];
  let foundReturn = false;
  for (let q = 0; q < queue.length; q++) {
    if (q >= MAX_WALK) return false;
    const g = queue[q];
    for (let k = 0; k < 3; k++) {
      const p = mesh.faceVertices[g * 3 + k], r = mesh.faceVertices[g * 3 + ((k + 1) % 3)];
      for (const h of facesOn(mesh, p, r)) {
        if (seen.has(h)) continue;
        seen.add(h);
        if (vec3Dot(mesh.normals[g], mesh.normals[h]) < mesh.creaseCos) continue; // a crease ends the surface
        if (Math.abs(vec3Dot(mesh.normals[h], view)) <= epsilon) { queue.push(h); continue; }
        const continuationSide = side(farCorner(mesh, h, p, r)) * near;
        if (continuationSide < 0) return false;
        if (continuationSide > 0) foundReturn = true;
      }
    }
  }
  return foundReturn;
}

/** The side of the edge `a`-`b` a welded vertex lies on seen along `view`: the sign of `view · ((b - a) × (p - a))`. */
function sideOfEdge(mesh: SmoothFoldMesh, a: number, b: number, view: Vec3): (p: number) => number {
  const P = mesh.positions;
  const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2];
  const ex = P[b * 3] - ax, ey = P[b * 3 + 1] - ay, ez = P[b * 3 + 2] - az;
  return (p) => {
    const px = P[p * 3] - ax, py = P[p * 3 + 1] - ay, pz = P[p * 3 + 2] - az;
    return Math.sign(view.x * (ey * pz - ez * py) + view.y * (ez * px - ex * pz) + view.z * (ex * py - ey * px));
  };
}

/** The welded vertex of face `f` that is neither `a` nor `b`. */
function farCorner(mesh: SmoothFoldMesh, f: number, a: number, b: number): number {
  for (let k = 0; k < 3; k++) {
    const i = mesh.faceVertices[f * 3 + k];
    if (i !== a && i !== b) return i;
  }
  return a;
}

/** Numbers per triangle in `DrawingLine.ownOccluders`: `x, y, view depth` of each corner. */
const OCCLUDER_STRIDE = 9;

/**
 * The triangles of `mesh` projected on `plane`, `x, y, view depth` of each corner, the frame the hidden-line raster
 * and the projection lines share. A triangle seen edge-on (no area in the view) is left out: it hides nothing.
 */
function projectedTriangles(mesh: MeshData, plane: SectionPlaneConfig): Float64Array {
  const { positions, indices, origin } = mesh;
  const out = new Float64Array(indices.length * 3);
  let n = 0;
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const start = n;
    for (let k = 0; k < 3; k++) {
      const v = getVertex(positions, indices[t + k], origin);
      const p = projectPointForPlane(v, plane);
      out[n++] = p.x; out[n++] = p.y; out[n++] = -signedDepth(v, plane);
    }
    const ax = out[start], ay = out[start + 1];
    const area2 = (out[start + 3] - ax) * (out[start + 7] - ay) - (out[start + 4] - ay) * (out[start + 6] - ax);
    const size2 = Math.max((out[start + 3] - ax) ** 2 + (out[start + 4] - ay) ** 2, (out[start + 6] - ax) ** 2 + (out[start + 7] - ay) ** 2);
    if (!(Math.abs(area2) > 1e-9 * size2)) n = start;
  }
  return out.subarray(0, n);
}

/**
 * Whether the triangle at `k` of `tris` lies in front of part of `line` (and not on the cut-away side): the parameter
 * interval where the line is inside the triangle in the view, the triangle is nearer than the line and its depth is
 * not negative, is not empty. Every condition is linear along the line, so the interval is exact.
 */
function hidesPart(tris: ArrayLike<number>, k: number, line: DrawingLine): boolean {
  const { start: s, end: e } = line.line;
  const ls = line.depth, le = line.depthEnd ?? line.depth;
  const ax = tris[k], ay = tris[k + 1], bx = tris[k + 3], by = tris[k + 4], cx = tris[k + 6], cy = tris[k + 7];
  // Reject disjoint bounds before clipping. Touching bounds can share a seam.
  if (Math.max(s.x, e.x) < Math.min(ax, bx, cx) || Math.min(s.x, e.x) > Math.max(ax, bx, cx)
    || Math.max(s.y, e.y) < Math.min(ay, by, cy) || Math.min(s.y, e.y) > Math.max(ay, by, cy)) return false;
  const sign = Math.sign((bx - ax) * (cy - ay) - (by - ay) * (cx - ax));
  let lo = 0, hi = 1;
  /** Keep the part of [lo, hi] where `g0 + g1 * t > 0`, or `>= 0` when `inclusive`. */
  const keep = (g0: number, g1: number, inclusive = false): void => {
    if (g1 === 0) { if (!(inclusive ? g0 >= 0 : g0 > 0)) hi = -1; return; }
    const root = -g0 / g1;
    if (g1 > 0) lo = Math.max(lo, root); else hi = Math.min(hi, root);
  };
  const side = (ux: number, uy: number, vx: number, vy: number): void => {
    const at = (px: number, py: number) => sign * ((vx - ux) * (py - uy) - (vy - uy) * (px - ux));
    const g0 = at(s.x, s.y);
    // Inclusive: a line along a triangle's side (a seam of a plate in front) is inside it, as `ownSurfaceHides` reads it.
    keep(g0, at(e.x, e.y) - g0, true);
  };
  side(ax, ay, bx, by);
  side(bx, by, cx, cy);
  side(cx, cy, ax, ay);
  if (hi <= lo) return false;
  const d0 = depthOnTriangle(tris, k, s.x, s.y), d1 = depthOnTriangle(tris, k, e.x, e.y);
  keep(ls - d0, (le - ls) - (d1 - d0)); // the triangle is nearer than the line
  keep(d0 + 0.01, d1 - d0); // and not well into the cut-away half (`ownSurfaceHides` applies the exact rule)
  return hi - lo > 1e-9;
}

/** The view depth of the triangle at `k` of `tris`, extended as a plane, at `(px, py)`. */
function depthOnTriangle(tris: ArrayLike<number>, k: number, px: number, py: number): number {
  const ax = tris[k], ay = tris[k + 1], bx = tris[k + 3], by = tris[k + 4], cx = tris[k + 6], cy = tris[k + 7];
  const det = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const u = ((px - ax) * (cy - ay) - (py - ay) * (cx - ax)) / det;
  const v = ((bx - ax) * (py - ay) - (by - ay) * (px - ax)) / det;
  return tris[k + 2] + u * (tris[k + 5] - tris[k + 2]) + v * (tris[k + 8] - tris[k + 2]);
}

const LEAF_STRIDE = 8 * OCCLUDER_STRIDE;
// Preorder node layout: minX, minY, maxX, maxY, leaf offset in tris (-1 for a branch), offset past subtree.
const NODE_STRIDE = 6;

/**
 * Group consecutive projected triangles so visiting leaves in order reproduces the scan,
 * including repeated faces. Halving the leaf range bounds build depth by 1 + ceil(log2(leaves)).
 * A full binary tree needs exactly two nodes per leaf minus one, each 48 bytes.
 */
function triangleBoxTree(tris: Float64Array): Float64Array {
  const leaves = Math.ceil(tris.length / LEAF_STRIDE);
  const nodes = new Float64Array((2 * leaves - 1) * NODE_STRIDE);
  let next = 0;
  function build(lo: number, hi: number): number {
    const node = next;
    next += NODE_STRIDE;
    if (hi - lo === 1) {
      const start = lo * LEAF_STRIDE, end = Math.min(start + LEAF_STRIDE, tris.length);
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (let k = start; k < end; k += 3) {
        minX = Math.min(minX, tris[k]);
        minY = Math.min(minY, tris[k + 1]);
        maxX = Math.max(maxX, tris[k]);
        maxY = Math.max(maxY, tris[k + 1]);
      }
      nodes[node] = minX;
      nodes[node + 1] = minY;
      nodes[node + 2] = maxX;
      nodes[node + 3] = maxY;
      nodes[node + 4] = start;
    } else {
      const mid = Math.floor((lo + hi) / 2);
      const left = build(lo, mid), right = build(mid, hi);
      nodes[node] = Math.min(nodes[left], nodes[right]);
      nodes[node + 1] = Math.min(nodes[left + 1], nodes[right + 1]);
      nodes[node + 2] = Math.max(nodes[left + 2], nodes[right + 2]);
      nodes[node + 3] = Math.max(nodes[left + 3], nodes[right + 3]);
      nodes[node + 4] = -1;
    }
    nodes[node + 5] = next;
    return node;
  }
  build(0, leaves);
  return nodes;
}

function scanOccluders(tris: Float64Array, start: number, end: number, line: DrawingLine, found: number[]): void {
  for (let k = start; k < end; k += OCCLUDER_STRIDE) {
    if (hidesPart(tris, k, line)) for (let i = 0; i < OCCLUDER_STRIDE; i++) found.push(tris[k + i]);
  }
}

function visitTriangleBoxes(nodes: Float64Array, tris: Float64Array, line: DrawingLine, found: number[]): void {
  const { start: a, end: b } = line.line;
  const minX = Math.min(a.x, b.x), minY = Math.min(a.y, b.y);
  const maxX = Math.max(a.x, b.x), maxY = Math.max(a.y, b.y);
  for (let node = 0; node < nodes.length;) {
    // As in hidesPart, equality can be a seam. Skip only strictly disjoint subtrees.
    if (maxX < nodes[node] || maxY < nodes[node + 1] || minX > nodes[node + 2] || minY > nodes[node + 3]) {
      node = nodes[node + 5];
      continue;
    }
    const start = nodes[node + 4];
    if (start >= 0) scanOccluders(tris, start, Math.min(start + LEAF_STRIDE, tris.length), line, found);
    node += NODE_STRIDE;
  }
}

/**
 * Fill each curved outline of `lines` (a line with `ownOccluders`) drawn from `mesh` with the triangles of `mesh` that
 * lie in front of part of it. The element's own surface is then tested exactly, at any raster resolution: a pipe's
 * bore stays hidden behind its front wall however thin the wall is next to a raster pixel.
 */
export function addOwnOccluders(lines: readonly DrawingLine[], mesh: MeshData, plane: SectionPlaneConfig): void {
  if (mesh.color[3] < OPAQUE_ALPHA) return;
  const rims = lines.filter((line) => line.ownOccluders);
  if (rims.length === 0) return;
  const tris = projectedTriangles(mesh, plane);
  const tree = rims.length >= 16 && tris.length >= 128 * OCCLUDER_STRIDE ? triangleBoxTree(tris) : null;
  for (const line of rims) {
    const found: number[] = [];
    if (tree) visitTriangleBoxes(tree, tris, line, found);
    else scanOccluders(tris, 0, tris.length, line, found);
    line.ownOccluders = found;
  }
}

/**
 * Whether a triangle of `ownOccluders` lies in front of the point `p` at view depth `depth` by more than `depthBias`,
 * and not on the cut-away side. A triangle that only touches `p` on its edge (the faces either side of the outline)
 * is at the line's own depth there, so it never hides it.
 */
export function ownSurfaceHides(ownOccluders: readonly number[], p: Point2D, depth: number, depthBias: number): boolean {
  for (let k = 0; k < ownOccluders.length; k += OCCLUDER_STRIDE) {
    const ax = ownOccluders[k], ay = ownOccluders[k + 1], bx = ownOccluders[k + 3], by = ownOccluders[k + 4];
    const cx = ownOccluders[k + 6], cy = ownOccluders[k + 7];
    const det = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const u = ((p.x - ax) * (cy - ay) - (p.y - ay) * (cx - ax)) / det;
    const v = ((bx - ax) * (p.y - ay) - (by - ay) * (p.x - ax)) / det;
    if (!(u >= 0 && v >= 0 && u + v <= 1)) continue;
    const d = ownOccluders[k + 2] + u * (ownOccluders[k + 5] - ownOccluders[k + 2]) + v * (ownOccluders[k + 8] - ownOccluders[k + 2]);
    if (d >= -depthBias && d < depth - depthBias) return true;
  }
  return false;
}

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
 * Such a line lies on the rim of its own surface, and within one pixel of the
 * hidden-line raster that surface is nearer than the line, so it would hide
 * its own outline. The line therefore carries the side its surface lies on,
 * and occlusion is sampled one and a half raster pixels the other way
 * (`rimSampleShift`), beyond the rim: what lies in front there (another
 * element, or the front of the same element, which hides the inner outline of
 * a ring or a pipe's bore) still hides it.
 */

import type { DrawingLine, Point2D, Vec3 } from './types.js';
import { vec3Dot } from './math.js';

/**
 * The least turn (radians, 1.5°) between the faces of a smooth edge for it to be an outline. A tessellated tube turns
 * by 360°/n at every edge, 1.5° only past 240 sides; a terrain with millimetres of noise over cells of decimetres
 * turns by under 1°, and every such fold seen level would draw a line across it.
 */
export const SMOOTH_SILHOUETTE_MIN_ANGLE = (1.5 * Math.PI) / 180;

/** Edge-on faces walked at most from one edge: a whole level strip of a tube or a terrain. */
const MAX_WALK = 256;

/** Raster pixels between a curved outline and where its occlusion is sampled, beyond its rim. */
const RIM_SAMPLE_PIXELS = 1.5;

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
 * Whether no face beyond the edge-on faces reached from `edgeOn` lies on the other side of the edge than `near`, the
 * side of the face `front`: the surface folds back rather than running on through the edge.
 */
function foldsBeyond(mesh: SmoothFoldMesh, front: number, edgeOn: number, near: number, side: (p: number) => number): boolean {
  const { view, epsilon } = mesh;
  const seen = new Set<number>([front, edgeOn]);
  const queue = [edgeOn];
  for (let q = 0; q < queue.length && q < MAX_WALK; q++) {
    const g = queue[q];
    for (let k = 0; k < 3; k++) {
      const p = mesh.faceVertices[g * 3 + k], r = mesh.faceVertices[g * 3 + ((k + 1) % 3)];
      for (const h of facesOn(mesh, p, r)) {
        if (seen.has(h)) continue;
        seen.add(h);
        if (vec3Dot(mesh.normals[g], mesh.normals[h]) < mesh.creaseCos) continue; // a crease ends the surface
        if (Math.abs(vec3Dot(mesh.normals[h], view)) <= epsilon) { queue.push(h); continue; }
        if (side(farCorner(mesh, h, p, r)) * near < 0) return false;
      }
    }
  }
  return true;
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

/** The unit normal of the drawn line `start`-`end` (not a point) pointing away from `surface`, the drawn position of its surface. */
export function rimOutward(start: Point2D, end: Point2D, surface: Point2D): Point2D {
  const dx = end.x - start.x, dy = end.y - start.y;
  const len = Math.hypot(dx, dy);
  const nx = -dy / len, ny = dx / len;
  return nx * (surface.x - start.x) + ny * (surface.y - start.y) > 0 ? { x: -nx, y: -ny } : { x: nx, y: ny };
}

/**
 * How far from a curved outline its occlusion is sampled: `RIM_SAMPLE_PIXELS` raster pixels along its `rimOutward`,
 * so its own surface within a pixel of the rim does not hide it. Undefined for any other line.
 */
export function rimSampleShift(
  line: DrawingLine, raster: { bounds: { min: Point2D; max: Point2D }; width: number; height: number } | null,
): Point2D | undefined {
  const out = line.rimOutward;
  if (!out || !raster) return undefined;
  const { bounds, width, height } = raster;
  const pixel = Math.max((bounds.max.x - bounds.min.x) / Math.max(1, width - 1), (bounds.max.y - bounds.min.y) / Math.max(1, height - 1));
  if (!Number.isFinite(pixel)) return undefined;
  return { x: out.x * pixel * RIM_SAMPLE_PIXELS, y: out.y * pixel * RIM_SAMPLE_PIXELS };
}

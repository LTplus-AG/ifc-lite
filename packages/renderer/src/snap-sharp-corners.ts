/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Sharp-corner classification and abort-error helper for `Renderer.pickCorner(x, y)` (#16138).
 *
 * `GeometryCacheBuild` keeps shallow creases down to 0.081 deg so magnetic edge
 * snapping can measure sloped decks and faceted arcs. `pickCorner` filters those
 * shortlisted candidates against the owning mesh's local triangles:
 * - edges flatter than 25 deg do not count;
 * - where smooth vertex normals along curved side faces agree across a rim
 *   vertex (such as a smooth-shaded cylinder rim), the rim vertex does not count;
 * - verdicts live in a per-picker cache that dies with its geometry cache.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { Vec3 } from './raycaster.js';
import type { PieceCandidates } from './snap-corner-candidates.js';
import type { SnapOccurrences } from './snap-corner-instances.js';
import { snapToleranceFor } from './snap-weld.js';

/** Dihedral angle below which a two-manifold facet seam counts as smooth (25 deg). */
const COS_SMOOTH_DIHEDRAL = Math.cos((25 * Math.PI) / 180);
/** Dihedral angle below which explicitly smooth vertex normals mark a curved seam (45 deg). */
const COS_SMOOTH_SHADED_DIHEDRAL = Math.cos((45 * Math.PI) / 180);
/** Vertex-normal agreement across a smooth-shaded seam or adjoining curved side faces (15 deg). */
const COS_SMOOTH_NORMAL = Math.cos((15 * Math.PI) / 180);
/** Minimum turn angle between two sharp edges to count as a sharp corner (25 deg). */
const COS_SHARP_TURN = Math.cos((25 * Math.PI) / 180);

/** Repo-standard `AbortError` (`DOMException` where available, named `Error` fallback). */
export function createPickCornerAbortError(message = 'Corner pick aborted because scene state changed.'): Error {
  if (typeof DOMException !== 'undefined') return new DOMException(message, 'AbortError');
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

/**
 * Per-picker cache of sharp-corner verdicts. Allocated lazily with the strict
 * corner picker and discarded whenever its geometry cache is cleared.
 */
export class SharpCornerCache {
  private readonly verdicts = new WeakMap<PieceCandidates, Map<number, boolean>>();
  private readonly templateByPositions = new WeakMap<Float32Array, PieceCandidates>();

  /** Resolve a candidate's local coordinates and sharp-corner verdict (refreshing newly built templates on miss). */
  check(
    piece: MeshData,
    worldPos: Vec3,
    cornerOrd: number,
    flatCandidates: WeakMap<MeshData, PieceCandidates>,
    templateCandidates: WeakMap<object, PieceCandidates>,
    snapOccurrences?: SnapOccurrences,
  ): { sharp: boolean; localPos: Vec3 } | null {
    const flat = flatCandidates.get(piece);
    let cand: PieceCandidates;
    let localPos: Vec3;
    if (flat) {
      cand = flat;
      const o = piece.origin;
      localPos = o ? { x: worldPos.x - o[0], y: worldPos.y - o[1], z: worldPos.z - o[2] } : worldPos;
    } else {
      let resolved = this.templateByPositions.get(piece.positions);
      if (!resolved && snapOccurrences) {
        for (const occ of snapOccurrences()) {
          if (!occ) continue;
          const tc = templateCandidates.get(occ.template);
          if (tc) this.templateByPositions.set(occ.template.positions, tc);
        }
        resolved = this.templateByPositions.get(piece.positions);
      }
      if (!resolved || cornerOrd * 3 + 2 >= resolved.corners.length) return null;
      cand = resolved;
      const o = cornerOrd * 3;
      localPos = { x: cand.corners[o], y: cand.corners[o + 1], z: cand.corners[o + 2] };
    }
    const cached = this.verdicts.get(cand)?.get(cornerOrd);
    if (cached !== undefined) return { sharp: cached, localPos };
    const sharp = isSharpCornerOnMesh(piece, localPos);
    let byOrd = this.verdicts.get(cand);
    if (!byOrd) {
      byOrd = new Map();
      this.verdicts.set(cand, byOrd);
    }
    byOrd.set(cornerOrd, sharp);
    return { sharp, localPos };
  }
}

interface IncidentTriangle {
  faceNormal: Vec3;
  uNormal: Vec3 | null;
  qNormal: Vec3 | null;
}

interface IncidentRay {
  dir: Vec3;
  minLen: number;
  tris: IncidentTriangle[];
}

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function crossLen(a: Vec3, b: Vec3): number {
  const cx = a.y * b.z - a.z * b.y;
  const cy = a.z * b.x - a.x * b.z;
  const cz = a.x * b.y - a.y * b.x;
  return Math.hypot(cx, cy, cz);
}

function faceNormal(positions: ArrayLike<number>, a: number, b: number, c: number): Vec3 | null {
  const ia = a * 3, ib = b * 3, ic = c * 3;
  const ux = positions[ib] - positions[ia], uy = positions[ib + 1] - positions[ia + 1], uz = positions[ib + 2] - positions[ia + 2];
  const vx = positions[ic] - positions[ia], vy = positions[ic + 1] - positions[ia + 1], vz = positions[ic + 2] - positions[ia + 2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz);
  return len > 0 && Number.isFinite(len) ? { x: nx / len, y: ny / len, z: nz / len } : null;
}

function unitNormal(normals: ArrayLike<number> | undefined, vIdx: number): Vec3 | null {
  if (!normals) return null;
  const o = vIdx * 3;
  const nx = normals[o], ny = normals[o + 1], nz = normals[o + 2];
  const len = Math.hypot(nx, ny, nz);
  return len > 1e-6 && Number.isFinite(len) ? { x: nx / len, y: ny / len, z: nz / len } : null;
}

function isSharpRay(ray: IncidentRay): boolean {
  const tris = ray.tris;
  if (tris.length === 1) return true;
  if (tris.length === 2) {
    const [t0, t1] = tris;
    const faceDot = Math.abs(dot(t0.faceNormal, t1.faceNormal));
    if (faceDot > COS_SMOOTH_DIHEDRAL) return false;
    if (
      faceDot > COS_SMOOTH_SHADED_DIHEDRAL
      && t0.uNormal && t1.uNormal && t0.qNormal && t1.qNormal
      && dot(t0.uNormal, t1.uNormal) > COS_SMOOTH_NORMAL
      && dot(t0.qNormal, t1.qNormal) > COS_SMOOTH_NORMAL
    ) {
      return false;
    }
    return true;
  }
  for (let i = 0; i < tris.length; i++) {
    for (let j = i + 1; j < tris.length; j++) {
      if (Math.abs(dot(tris[i].faceNormal, tris[j].faceNormal)) <= COS_SMOOTH_DIHEDRAL) return true;
    }
  }
  return false;
}

/** True when two faces across a rim vertex continue one flat or smooth-shaded surface. */
function sameSmoothSurface(a: IncidentTriangle, b: IncidentTriangle): boolean {
  const faceDot = Math.abs(dot(a.faceNormal, b.faceNormal));
  if (faceDot > COS_SMOOTH_NORMAL) return true;
  return faceDot > COS_SMOOTH_SHADED_DIHEDRAL
    && a.uNormal !== null && b.uNormal !== null
    && dot(a.uNormal, b.uNormal) > COS_SMOOTH_NORMAL;
}

/**
 * True when two rim edges meet at a sampled vertex along a smooth curved rim
 * (e.g. a cylinder cap meeting a smooth-shaded barrel, or an open smooth tube).
 */
function isSmoothCurvedRim(r0: IncidentRay, r1: IncidentRay): boolean {
  if (r0.tris.length === 1 && r1.tris.length === 1) {
    return Math.abs(dot(r0.tris[0].faceNormal, r1.tris[0].faceNormal)) <= COS_SMOOTH_DIHEDRAL
      && sameSmoothSurface(r0.tris[0], r1.tris[0]);
  }
  if (r0.tris.length !== 2 || r1.tris.length !== 2) return false;
  const [a0, a1] = r0.tris;
  const [b0, b1] = r1.tris;
  return (sameSmoothSurface(a0, b0) && sameSmoothSurface(a1, b1))
    || (sameSmoothSurface(a0, b1) && sameSmoothSurface(a1, b0));
}

/**
 * Inspect only the triangles touching `localPos` on `mesh`: collect outward
 * incident rays grouped by direction, keep sharp crease / boundary rays, and
 * return true iff at least two distinct sharp rays meet at a turn >= 25 deg
 * and do not merely form a smooth-shaded curved rim.
 */
export function isSharpCornerOnMesh(mesh: MeshData, localPos: Vec3): boolean {
  const { positions, indices } = mesh;
  if (!positions || !indices || indices.length < 3) return false;
  const normals = mesh.normals && mesh.normals.length === positions.length ? mesh.normals : undefined;
  const tol = snapToleranceFor(positions);
  const matchTol = tol * 2;
  const matchTol2 = matchTol * matchTol;
  const px = localPos.x, py = localPos.y, pz = localPos.z;
  const matches = (v: number): boolean => {
    const o = v * 3;
    const dx = positions[o] - px;
    if (Math.abs(dx) > matchTol) return false;
    const dy = positions[o + 1] - py;
    if (Math.abs(dy) > matchTol) return false;
    const dz = positions[o + 2] - pz;
    return dx * dx + dy * dy + dz * dz <= matchTol2;
  };

  const rays: IncidentRay[] = [];
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    const ma = matches(a), mb = matches(b), mc = matches(c);
    const hits = (ma ? 1 : 0) + (mb ? 1 : 0) + (mc ? 1 : 0);
    if (hits !== 1) continue;
    const fn = faceNormal(positions, a, b, c);
    if (!fn) continue;
    const u = ma ? a : mb ? b : c;
    const v = ma ? b : mb ? c : a;
    const w = ma ? c : mb ? a : b;
    const uNormal = unitNormal(normals, u);
    const ux = positions[u * 3], uy = positions[u * 3 + 1], uz = positions[u * 3 + 2];
    for (const q of [v, w]) {
      const dx = positions[q * 3] - ux, dy = positions[q * 3 + 1] - uy, dz = positions[q * 3 + 2] - uz;
      const len = Math.hypot(dx, dy, dz);
      if (len <= matchTol) continue;
      const dir = { x: dx / len, y: dy / len, z: dz / len };
      const qNormal = unitNormal(normals, q);
      let grouped = false;
      for (const ray of rays) {
        if (dot(ray.dir, dir) > 0 && crossLen(ray.dir, dir) * Math.min(ray.minLen, len) <= matchTol) {
          ray.tris.push({ faceNormal: fn, uNormal, qNormal });
          if (len < ray.minLen) ray.minLen = len;
          grouped = true;
          break;
        }
      }
      if (!grouped) rays.push({ dir, minLen: len, tris: [{ faceNormal: fn, uNormal, qNormal }] });
    }
  }

  const sharpRays: IncidentRay[] = [];
  for (const ray of rays) {
    if (isSharpRay(ray)) sharpRays.push(ray);
  }
  if (sharpRays.length < 2) return false;
  if (sharpRays.length === 2 && isSmoothCurvedRim(sharpRays[0], sharpRays[1])) return false;

  for (let i = 0; i < sharpRays.length; i++) {
    for (let j = i + 1; j < sharpRays.length; j++) {
      const d = dot(sharpRays[i].dir, sharpRays[j].dir);
      if (d > -COS_SHARP_TURN && d < 1 - 1e-4) return true;
    }
  }
  return false;
}

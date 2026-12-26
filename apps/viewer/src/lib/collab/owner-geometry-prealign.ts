/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Inverse-alignment baselines for remote meshes hydrated onto an already
 * federation-aligned owner model (#14903).
 *
 * Room mesh blobs are stored in the owner's aligned render frame. When the
 * owner's model carries a `preAlignment` snapshot (`restorePreAlignment`
 * restores vertices before each re-align), passing the inverse-aligned
 * baseline to `replaceEntityMeshes` ensures a subsequent re-align applies the
 * alignment transform once rather than compounding it (#4970).
 */

import type { EntityWorldAabb, MeshData } from '@ifc-lite/geometry';
import type { PreAlignmentMeshBaseline } from '@/store/slices/data-mesh-prealign';
import type { FederatedModel } from '@/store/types';

type PointMap = (x: number, y: number, z: number) => readonly [number, number, number] | null;

interface AffineInverse {
  origin: readonly [number, number, number];
  /** Forward linear 3x3 matrix M (row-major); its transpose M^T inverts `alignNormals`'s (M^-1)^T. */
  fwd: readonly [number, number, number, number, number, number, number, number, number];
  inv: readonly [number, number, number, number, number, number, number, number, number];
}

function invert3x3(
  a00: number, a01: number, a02: number,
  a10: number, a11: number, a12: number,
  a20: number, a21: number, a22: number,
): AffineInverse['inv'] | null {
  const c00 = a11 * a22 - a12 * a21;
  const c01 = a02 * a21 - a01 * a22;
  const c02 = a01 * a12 - a02 * a11;
  const c10 = a12 * a20 - a10 * a22;
  const c11 = a00 * a22 - a02 * a20;
  const c12 = a02 * a10 - a00 * a12;
  const c20 = a10 * a21 - a11 * a20;
  const c21 = a01 * a20 - a00 * a21;
  const c22 = a00 * a11 - a01 * a10;
  const det = a00 * c00 + a01 * c10 + a02 * c20;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const s = 1 / det;
  return [c00 * s, c01 * s, c02 * s, c10 * s, c11 * s, c12 * s, c20 * s, c21 * s, c22 * s];
}

function affineInverseOf(map: PointMap): AffineInverse | null {
  const o = map(0, 0, 0), ex = map(1, 0, 0), ey = map(0, 1, 0), ez = map(0, 0, 1);
  if (!o || !ex || !ey || !ez) return null;
  const fwd: AffineInverse['fwd'] = [
    ex[0] - o[0], ey[0] - o[0], ez[0] - o[0],
    ex[1] - o[1], ey[1] - o[1], ez[1] - o[1],
    ex[2] - o[2], ey[2] - o[2], ez[2] - o[2],
  ];
  const inv = invert3x3(fwd[0], fwd[1], fwd[2], fwd[3], fwd[4], fwd[5], fwd[6], fwd[7], fwd[8]);
  return inv ? { origin: o, fwd, inv } : null;
}

function unmapPoint(map: PointMap, affine: AffineInverse, x: number, y: number, z: number): [number, number, number] {
  const [ox, oy, oz] = affine.origin;
  const dx = x - ox, dy = y - oy, dz = z - oz;
  const m = affine.inv;
  let px = m[0] * dx + m[1] * dy + m[2] * dz;
  let py = m[3] * dx + m[4] * dy + m[5] * dz;
  let pz = m[6] * dx + m[7] * dy + m[8] * dz;
  // One Newton correction handles nonlinear reprojections cleanly too.
  const hit = map(px, py, pz);
  if (hit) {
    const rx = hit[0] - x, ry = hit[1] - y, rz = hit[2] - z;
    px -= m[0] * rx + m[1] * ry + m[2] * rz;
    py -= m[3] * rx + m[4] * ry + m[5] * rz;
    pz -= m[6] * rx + m[7] * ry + m[8] * rz;
  }
  return [px, py, pz];
}

function unmapNormal(fwd: AffineInverse['fwd'], nx: number, ny: number, nz: number): [number, number, number] {
  // Forward alignment (`alignNormals`) multiplies normals by (M^-1)^T; invert with M^T.
  const x = fwd[0] * nx + fwd[3] * ny + fwd[6] * nz;
  const y = fwd[1] * nx + fwd[4] * ny + fwd[7] * nz;
  const z = fwd[2] * nx + fwd[5] * ny + fwd[8] * nz;
  const len = Math.hypot(x, y, z);
  return len > 1e-12 ? [x / len, y / len, z / len] : [nx, ny, nz];
}

function boundsOf(positions: Float32Array, origin?: readonly [number, number, number]): EntityWorldAabb | undefined {
  if (positions.length < 3) return undefined;
  const ox = origin?.[0] ?? 0, oy = origin?.[1] ?? 0, oz = origin?.[2] ?? 0;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i] + ox, y = positions[i + 1] + oy, z = positions[i + 2] + oz;
    if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

/**
 * Compute pre-alignment baselines for hydrated aligned-frame `meshes` on
 * `model`, or `undefined` when `model` has no `preAlignment` snapshot.
 */
export function preAlignmentBaselinesForHydrated(
  model: FederatedModel | undefined,
  byGlobalId: ReadonlyMap<number, readonly MeshData[]>,
): Map<number, PreAlignmentMeshBaseline[]> | undefined {
  if (!model?.preAlignment) return undefined;
  const map = model.instanceAlignment?.frame.map;
  const affine = map ? affineInverseOf(map) : null;
  if (!map || !affine) return undefined;
  const out = new Map<number, PreAlignmentMeshBaseline[]>();
  for (const [globalId, meshes] of byGlobalId) {
    out.set(globalId, meshes.map((mesh) => {
      const hasOrigin = Boolean(mesh.origin);
      const ox = mesh.origin?.[0] ?? 0, oy = mesh.origin?.[1] ?? 0, oz = mesh.origin?.[2] ?? 0;
      const preOrigin: [number, number, number] | undefined = hasOrigin ? unmapPoint(map, affine, ox, oy, oz) : undefined;
      const pox = preOrigin?.[0] ?? 0, poy = preOrigin?.[1] ?? 0, poz = preOrigin?.[2] ?? 0;
      const positions = new Float32Array(mesh.positions.length);
      for (let i = 0; i + 2 < mesh.positions.length; i += 3) {
        const [px, py, pz] = unmapPoint(map, affine, mesh.positions[i] + ox, mesh.positions[i + 1] + oy, mesh.positions[i + 2] + oz);
        positions[i] = px - pox;
        positions[i + 1] = py - poy;
        positions[i + 2] = pz - poz;
      }
      let normals: Float32Array | undefined;
      if (mesh.normals && mesh.normals.length > 0) {
        normals = new Float32Array(mesh.normals.length);
        for (let i = 0; i + 2 < mesh.normals.length; i += 3) {
          const [nx, ny, nz] = unmapNormal(affine.fwd, mesh.normals[i], mesh.normals[i + 1], mesh.normals[i + 2]);
          normals[i] = nx;
          normals[i + 1] = ny;
          normals[i + 2] = nz;
        }
      }
      return { positions, normals, origin: preOrigin, geometryAabb: boundsOf(positions, preOrigin) };
    }));
  }
  return out;
}

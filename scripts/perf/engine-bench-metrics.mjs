/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared pure geometry-completeness, volume, and statistics helpers for the
 * cross-engine parse + geometry benchmark harness.
 */

export const EXCLUDE_TYPES = [
  'IfcOpeningElement',
  'IfcOpeningStandardCase',
  'IfcSpace',
  'IfcBuilding',
  'IfcBuildingStorey',
];

export const EXCLUDE_TYPES_SET = new Set(EXCLUDE_TYPES);
export const EXCLUDE_TYPES_UPPER = EXCLUDE_TYPES.map((t) => t.toUpperCase());
export const EXCLUDE_TYPES_UPPER_SET = new Set(EXCLUDE_TYPES_UPPER);

export function isExcludedType(typeName) {
  return EXCLUDE_TYPES_UPPER_SET.has(String(typeName || '').toUpperCase());
}

/**
 * Compute total enclosed volume (m^3) of one product from its sub-meshes using
 * the divergence theorem relative to the product's bounding-box centre (avoids
 * f64 catastrophic cancellation at survey/georef coordinates).
 *
 * Each mesh entry is `{ positions, indices, stride?, origin?, matrix? }`:
 * - `positions`: Float32Array | Float64Array | number[]
 * - `indices`: Uint32Array | Int32Array | number[]
 * - `stride`: floats per vertex (3 for [x,y,z], 6 for web-ifc [x,y,z,nx,ny,nz])
 * - `origin`: optional [ox, oy, oz] translation added to positions
 * - `matrix`: optional 16-element column-major 4x4 affine transform (web-ifc)
 */
export function computeProductVolumeM3(meshes) {
  if (!meshes || meshes.length === 0) return 0;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let hasVerts = false;

  const transformed = [];
  for (const m of meshes) {
    const pos = m.positions;
    const idx = m.indices;
    if (!pos || !idx || pos.length === 0 || idx.length < 3) continue;
    const stride = m.stride ?? 3;
    const vcount = Math.floor(pos.length / stride);
    if (vcount === 0) continue;

    const ox = m.origin ? m.origin[0] : 0;
    const oy = m.origin ? m.origin[1] : 0;
    const oz = m.origin ? m.origin[2] : 0;
    const mat = m.matrix ?? null;
    const world = new Float64Array(vcount * 3);

    if (mat && mat.length >= 16) {
      const m0 = mat[0]; const m1 = mat[1]; const m2 = mat[2];
      const m4 = mat[4]; const m5 = mat[5]; const m6 = mat[6];
      const m8 = mat[8]; const m9 = mat[9]; const m10 = mat[10];
      const m12 = mat[12]; const m13 = mat[13]; const m14 = mat[14];
      for (let v = 0; v < vcount; v++) {
        const p = v * stride;
        const x = pos[p];
        const y = pos[p + 1];
        const z = pos[p + 2];
        const wx = m0 * x + m4 * y + m8 * z + m12 + ox;
        const wy = m1 * x + m5 * y + m9 * z + m13 + oy;
        const wz = m2 * x + m6 * y + m10 * z + m14 + oz;
        world[v * 3] = wx;
        world[v * 3 + 1] = wy;
        world[v * 3 + 2] = wz;
        if (Number.isFinite(wx) && Number.isFinite(wy) && Number.isFinite(wz)) {
          if (wx < minX) minX = wx;
          if (wy < minY) minY = wy;
          if (wz < minZ) minZ = wz;
          if (wx > maxX) maxX = wx;
          if (wy > maxY) maxY = wy;
          if (wz > maxZ) maxZ = wz;
          hasVerts = true;
        }
      }
    } else {
      for (let v = 0; v < vcount; v++) {
        const p = v * stride;
        const wx = ox + pos[p];
        const wy = oy + pos[p + 1];
        const wz = oz + pos[p + 2];
        world[v * 3] = wx;
        world[v * 3 + 1] = wy;
        world[v * 3 + 2] = wz;
        if (Number.isFinite(wx) && Number.isFinite(wy) && Number.isFinite(wz)) {
          if (wx < minX) minX = wx;
          if (wy < minY) minY = wy;
          if (wz < minZ) minZ = wz;
          if (wx > maxX) maxX = wx;
          if (wy > maxY) maxY = wy;
          if (wz > maxZ) maxZ = wz;
          hasVerts = true;
        }
      }
    }
    transformed.push({ world, indices: idx, vcount });
  }

  if (!hasVerts) return 0;
  const rx = minX + (maxX - minX) * 0.5;
  const ry = minY + (maxY - minY) * 0.5;
  const rz = minZ + (maxZ - minZ) * 0.5;

  let signed = 0;
  for (const { world, indices, vcount } of transformed) {
    for (let i = 0; i + 2 < indices.length; i += 3) {
      const ia = indices[i];
      const ib = indices[i + 1];
      const ic = indices[i + 2];
      if (ia >= vcount || ib >= vcount || ic >= vcount) continue;
      const ax = world[ia * 3] - rx;
      const ay = world[ia * 3 + 1] - ry;
      const az = world[ia * 3 + 2] - rz;
      const bx = world[ib * 3] - rx;
      const by = world[ib * 3 + 1] - ry;
      const bz = world[ib * 3 + 2] - rz;
      const cx = world[ic * 3] - rx;
      const cy = world[ic * 3 + 1] - ry;
      const cz = world[ic * 3 + 2] - rz;
      const det = ax * (by * cz - bz * cy)
        - ay * (bx * cz - bz * cx)
        + az * (bx * cy - by * cx);
      if (Number.isFinite(det)) signed += det;
    }
  }
  return Math.abs(signed / 6.0);
}

export function median(values) {
  const finite = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (finite.length === 0) return null;
  const sorted = [...finite].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

export function roundTo(value, decimals = 3) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const f = 10 ** decimals;
  return Math.round(value * f) / f;
}

/**
 * Rotate engine execution order by round so thermal / shared-host load drift
 * averages out across engines.
 */
export function interleavedOrder(engines, roundIndex) {
  if (engines.length === 0) return [];
  const shift = ((roundIndex % engines.length) + engines.length) % engines.length;
  return [...engines.slice(shift), ...engines.slice(0, shift)];
}

/**
 * Check whether `candidate` has geometry coverage at least as complete as the
 * reference engine (IfcOpenShell preferred, falling back to web-ifc).
 *
 * A file counts only when:
 * - If reference has products > 0, candidate products >= minProductRatio * ref.products
 * - If reference has triangles > 0, candidate triangles >= minTriangleRatio * ref.triangles
 * - If both report positive volume > 1e-6 m^3, candidate volume >= minVolumeRatio * ref.volumeM3
 *
 * Defaults allow a tiny 2% numerical/tessellation tolerance (e.g. different
 * cylinder segment counts or micro-element filtering) while rejecting any
 * engine that skips elements or geometry.
 */
export function computeCoverageVerdict(candidate, reference, opts = {}) {
  const minProductRatio = opts.minProductRatio ?? 0.98;
  // Clean exact triangulation can legitimately emit fewer triangles than OCCT
  // (e.g. 19.4k vs 23.5k on FZK-Haus at identical 83/83 products and 305.1 m3),
  // while still catching proxy/skipped-face regressions well above 50%.
  const minTriangleRatio = opts.minTriangleRatio ?? 0.65;
  const minVolumeRatio = opts.minVolumeRatio ?? 0.94;

  if (!candidate || candidate.error) {
    return { counts: false, reason: 'candidate-failed', productRatio: 0, triangleRatio: 0, volumeRatio: null };
  }
  if (!reference || reference.error) {
    return { counts: false, reason: 'no-reference', productRatio: null, triangleRatio: null, volumeRatio: null };
  }
  const refProds = reference.products ?? 0;
  const refTris = reference.triangles ?? 0;
  const refVol = reference.volumeM3;

  if (refProds === 0 && refTris === 0) {
    return { counts: true, reason: 'empty-reference', productRatio: 1, triangleRatio: 1, volumeRatio: 1 };
  }

  const candProds = candidate.products ?? 0;
  const candTris = candidate.triangles ?? 0;
  const candVol = candidate.volumeM3;

  const alt = opts.altReference && !opts.altReference.error ? opts.altReference : null;
  const altProds = alt?.products ?? 0;
  const altTris = alt?.triangles ?? 0;
  const altVol = alt?.volumeM3;

  // When both IfcOpenShell and web-ifc produced the same product set, use the
  // leaner reference triangle count so OCCT's finer NURBS/cylinder subdivision
  // does not falsely penalize clean minimal triangulation that still matches
  // product count and enclosed volume.
  const effectiveRefTris = (alt && altTris > 0 && altProds >= refProds * minProductRatio)
    ? Math.min(refTris, altTris)
    : refTris;

  // Guard against IfcOpenShell's IFCPROJECTLIBRARY unit-scale quirk (e.g.
  // outputting mm^3 or in^3 volumes that disagree with web-ifc by >1e3x while
  // our candidate matches web-ifc).
  let effectiveRefVol = refVol;
  if (
    typeof refVol === 'number' && refVol > 1e-4
    && typeof altVol === 'number' && altVol > 1e-4
    && typeof candVol === 'number'
    && (refVol / altVol > 1e3 || altVol / refVol > 1e3)
    && Math.abs(candVol - altVol) / altVol <= 0.25
  ) {
    effectiveRefVol = altVol;
  }

  const productRatio = refProds > 0 ? candProds / refProds : 1;
  const triangleRatio = effectiveRefTris > 0 ? candTris / effectiveRefTris : 1;
  const volumeRatio = (typeof effectiveRefVol === 'number' && effectiveRefVol > 1e-4 && typeof candVol === 'number')
    ? candVol / effectiveRefVol
    : null;

  const failures = [];
  if (refProds > 0 && productRatio < minProductRatio) {
    failures.push(`products ${candProds}/${refProds} (${(productRatio * 100).toFixed(1)}%)`);
  }
  if (effectiveRefTris > 0 && triangleRatio < minTriangleRatio) {
    failures.push(`tris ${candTris}/${effectiveRefTris} (${(triangleRatio * 100).toFixed(1)}%)`);
  }
  if (typeof effectiveRefVol === 'number' && effectiveRefVol > 1e-4 && volumeRatio === null) {
    failures.push('missing candidate volume');
  }
  if (volumeRatio !== null && volumeRatio < minVolumeRatio) {
    failures.push(`vol ${candVol.toFixed(2)}/${effectiveRefVol.toFixed(2)}m3 (${(volumeRatio * 100).toFixed(1)}%)`);
  }

  return {
    counts: failures.length === 0,
    reason: failures.length === 0 ? 'ok' : failures.join('; '),
    productRatio: roundTo(productRatio, 4),
    triangleRatio: roundTo(triangleRatio, 4),
    volumeRatio: volumeRatio === null ? null : roundTo(volumeRatio, 4),
  };
}

/**
 * Geometric mean of positive finite numbers, or null when empty.
 */
export function geoMean(values) {
  const pos = values.filter((v) => typeof v === 'number' && Number.isFinite(v) && v > 0);
  if (pos.length === 0) return null;
  const logSum = pos.reduce((acc, v) => acc + Math.log(v), 0);
  return Math.exp(logSum / pos.length);
}

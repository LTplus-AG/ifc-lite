/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Restores the processing server's `site_local` site rotation into the
 * viewer's world-oriented Y-up render frame (#16113).
 *
 * When a model's `IfcSite` carries a non-zero translation, the server selects
 * `mesh_coordinate_space: 'site_local'` (`rust/processing/src/mesh_frame.rs`):
 * it subtracts the site translation (reported in `coordinate_info.origin_shift`)
 * and removes the site's 3x3 rotation `R` (`Rᵀ · (P − t)`), then swaps Z-up to
 * Y-up on the wire (`P · Rᵀ · (P_world − t)`).
 *
 * Every viewer consumer — renderer, picking, bounds queries, BCF, GLB/Parquet
 * writers, and federation alignment — expects meshes in world-oriented Y-up
 * axes with a pure translation shift (`world_yup = render_yup + totalYupOffset`).
 * Applying the Y-up-conjugated rotation `R_yup = P · R · Pᵀ` on ingest restores
 * `P · (P_world − t)` while keeping every vertex near the origin (orthogonal
 * rotation preserves vertex magnitude, so f32 precision is untouched).
 */

import type { MeshData, Vec3 } from '@ifc-lite/geometry';
import type { MeshCoordinateSpace, SharedShape, SharedShapeOccurrence } from '@ifc-lite/server-client';

/** Matches `PLACEMENT_IDENTITY_EPSILON` in `rust/processing/src/mesh_frame.rs`. */
const PLACEMENT_IDENTITY_EPSILON = 1e-6;

/** Row-major 3x3 rotation matrix in the viewer's Y-up axes. */
export type Rotation3Yup = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
];

function isFiniteRotationBlock(m: readonly number[]): boolean {
  return m.length >= 16
    && Number.isFinite(m[0]) && Number.isFinite(m[1]) && Number.isFinite(m[2])
    && Number.isFinite(m[4]) && Number.isFinite(m[5]) && Number.isFinite(m[6])
    && Number.isFinite(m[8]) && Number.isFinite(m[9]) && Number.isFinite(m[10]);
}

function isIdentityRotationBlock(m: readonly number[]): boolean {
  return Math.abs(m[0] - 1) < PLACEMENT_IDENTITY_EPSILON
    && Math.abs(m[1]) < PLACEMENT_IDENTITY_EPSILON
    && Math.abs(m[2]) < PLACEMENT_IDENTITY_EPSILON
    && Math.abs(m[4]) < PLACEMENT_IDENTITY_EPSILON
    && Math.abs(m[5] - 1) < PLACEMENT_IDENTITY_EPSILON
    && Math.abs(m[6]) < PLACEMENT_IDENTITY_EPSILON
    && Math.abs(m[8]) < PLACEMENT_IDENTITY_EPSILON
    && Math.abs(m[9]) < PLACEMENT_IDENTITY_EPSILON
    && Math.abs(m[10] - 1) < PLACEMENT_IDENTITY_EPSILON;
}

/**
 * Row-major Y-up rotation `P · R_zup · Pᵀ` to restore onto `site_local` meshes,
 * or `undefined` when the server did not remove a site rotation (`raw_ifc`,
 * `model_rtc`, absent tag, pure-translation site, or malformed matrix).
 *
 * `siteTransform` is a column-major 4x4 matrix in IFC Z-up metres, matching
 * `rust/processing/src/mesh_frame.rs` and `conjugate3_zup_to_yup` in
 * `rust/geometry/src/math/frame.rs`.
 */
export function siteRotationYup(
  space: MeshCoordinateSpace | undefined,
  siteTransform: readonly number[] | undefined,
): Rotation3Yup | undefined {
  if (space !== 'site_local' || !siteTransform || !isFiniteRotationBlock(siteTransform)) return undefined;
  if (isIdentityRotationBlock(siteTransform)) return undefined;
  // Column-major Z-up R has columns (m[0..2], m[4..6], m[8..10]).
  // Conjugating by Z-up -> Y-up swap S(x,y,z) = (x,z,-y) gives S * R * S^T:
  return [
    siteTransform[0] + 0, siteTransform[8] + 0, -siteTransform[4] + 0,
    siteTransform[2] + 0, siteTransform[10] + 0, -siteTransform[6] + 0,
    -siteTransform[1] + 0, -siteTransform[9] + 0, siteTransform[5] + 0,
  ];
}

/**
 * Building/site heading about IFC world +Z in radians, matching
 * `rotation_angle_about_z` in `rust/geometry/src/placement/heading.rs`.
 */
export function siteHeadingAboutZ(siteTransform: readonly number[] | undefined): number | undefined {
  if (!siteTransform || siteTransform.length < 16) return undefined;
  const x = siteTransform[0], y = siteTransform[1], z = siteTransform[2];
  if (!(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z))) return undefined;
  const largest = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
  if (largest === 0) return undefined;
  const planar = Math.hypot(x / largest, y / largest);
  if (planar === 0 || planar < 1e-5 * Math.hypot(planar, z / largest)) return undefined;
  return Math.atan2(y, x);
}

/** World translation of `IfcSite` in IFC Z-up metres from a column-major 4x4 `site_transform`. */
export function siteOriginFromTransform(siteTransform: readonly number[] | undefined): Vec3 | undefined {
  if (!siteTransform || siteTransform.length < 16) return undefined;
  const x = siteTransform[12], y = siteTransform[13], z = siteTransform[14];
  if (!(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z))) return undefined;
  return { x, y, z };
}

function rotateTripletsInPlace(buf: Float32Array, r: Rotation3Yup): void {
  for (let i = 0; i + 2 < buf.length; i += 3) {
    const x = buf[i], y = buf[i + 1], z = buf[i + 2];
    buf[i] = r[0] * x + r[1] * y + r[2] * z;
    buf[i + 1] = r[3] * x + r[4] * y + r[5] * z;
    buf[i + 2] = r[6] * x + r[7] * y + r[8] * z;
  }
}

function rotateOriginTuple(origin: readonly [number, number, number], r: Rotation3Yup): [number, number, number] {
  const [x, y, z] = origin;
  return [
    r[0] * x + r[1] * y + r[2] * z,
    r[3] * x + r[4] * y + r[5] * z,
    r[6] * x + r[7] * y + r[8] * z,
  ];
}

function mulMat3(a: Rotation3Yup, b: readonly number[]): number[] {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
    a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
    a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
    a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
    a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
    a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
    a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  ];
}

/**
 * Rotate one converted viewer flat mesh from `site_local` Y-up back into
 * world-oriented Y-up: positions, normals, and f64 `origin` together.
 */
export function restoreMeshSiteRotation(mesh: MeshData, r: Rotation3Yup): MeshData {
  rotateTripletsInPlace(mesh.positions, r);
  if (mesh.normals.length > 0) rotateTripletsInPlace(mesh.normals, r);
  if (!mesh.origin) return mesh;
  return { ...mesh, origin: rotateOriginTuple(mesh.origin, r) };
}

function rotateOccurrence(occ: SharedShapeOccurrence, r: Rotation3Yup): SharedShapeOccurrence {
  return {
    ...occ,
    origin: rotateOriginTuple(occ.origin, r),
    rotation: occ.rotation && occ.rotation.length >= 9 ? mulMat3(r, occ.rotation) : [...r],
  };
}

/**
 * Compose `r` into every shared-shape occurrence's `origin` and `rotation`
 * (`r * (o + R_occ * v) = (r * o) + (r * R_occ) * v`). Template buffers stay
 * untouched, and both GPU-instanced shards and flat fallback occurrences land
 * in the world-oriented Y-up frame.
 */
export function restoreSharedShapesSiteRotation(
  shapes: readonly SharedShape[] | undefined,
  r: Rotation3Yup,
): SharedShape[] | undefined {
  if (!shapes) return undefined;
  return shapes.map((shape) => ({
    ...shape,
    occurrences: shape.occurrences.map((occ) => rotateOccurrence(occ, r)),
  }));
}

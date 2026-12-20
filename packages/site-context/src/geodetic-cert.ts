/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Survey control-point residual certification and Rust/WASM `IFCG` geoid grid
 * evaluation bridges for deterministic geodetic placement receipts.
 */

import { certifyGeodeticControls, evaluateGeoidGridPoints } from '@ifc-lite/tiles3d';

export interface ControlPointInput {
  id: string;
  expected_xyz_m: readonly [number, number, number];
  observed_xyz_m: readonly [number, number, number];
}

export interface ControlCertificationRequest {
  horizontal_crs: string;
  vertical_crs?: string | null;
  horizontal_tolerance_m: number;
  vertical_tolerance_m: number;
  grid_digests: readonly string[];
  controls: readonly ControlPointInput[];
}

export interface ControlPointResidual {
  id: string;
  dx_m: number;
  dy_m: number;
  dz_m: number;
  horizontal_error_m: number;
  vertical_error_m: number;
  passed: boolean;
}

export interface GeodeticPlacementReceipt {
  receipt_sha256: string;
  horizontal_crs: string;
  vertical_crs: string | null;
  grid_digests: string[];
  control_count: number;
  horizontal_rmse_m: number;
  vertical_rmse_m: number;
  max_horizontal_error_m: number;
  max_vertical_error_m: number;
  passed: boolean;
  residuals: ControlPointResidual[];
}

export interface GeoidGridEvaluationResult {
  grid_id: string;
  sha256: string;
  source_vertical_crs: string;
  target_vertical_crs: string;
  accuracy_metres: number;
  shifts: (number | null)[];
}

/** Certify independent XY/Z survey control residuals and emit a deterministic SHA-256 placement receipt. */
export async function certifySiteControlPoints(
  request: ControlCertificationRequest,
): Promise<GeodeticPlacementReceipt> {
  const json = await certifyGeodeticControls(JSON.stringify(request));
  return JSON.parse(json) as GeodeticPlacementReceipt;
}

const MAX_GEOID_GRID_BYTES = 32 * 1024 * 1024;
const MAX_GEOID_POINTS_JSON_BYTES = 8 * 1024 * 1024;

/** Verify an `IFCG` binary shift grid and evaluate vertical shifts at WGS84 `[lon, lat]` points in Rust/WASM. */
export async function evaluateSiteGeoidGrid(
  gridBytes: Uint8Array,
  pointsLonLat: readonly (readonly [number, number])[],
  expectedSha256?: string,
): Promise<GeoidGridEvaluationResult> {
  if (gridBytes.byteLength > MAX_GEOID_GRID_BYTES) {
    throw new RangeError('geoid grid exceeds 32 MiB');
  }
  const pointsJson = JSON.stringify(pointsLonLat);
  if (pointsJson.length > MAX_GEOID_POINTS_JSON_BYTES) {
    throw new RangeError('geoid points request exceeds 8 MiB');
  }
  let payload = gridBytes;
  if (expectedSha256 !== undefined) {
    // Snapshot after the 32 MiB guard so the verified bytes and WASM input are identical.
    const snapshot = new Uint8Array(gridBytes.byteLength);
    snapshot.set(gridBytes);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', snapshot.buffer));
    const actual = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
    if (actual !== expectedSha256.toLowerCase()) {
      throw new Error(`IFCG geoid grid SHA-256 digest mismatch: expected ${expectedSha256}, got ${actual}`);
    }
    payload = snapshot;
  }
  const json = await evaluateGeoidGridPoints(payload, expectedSha256, pointsJson);
  return JSON.parse(json) as GeoidGridEvaluationResult;
}

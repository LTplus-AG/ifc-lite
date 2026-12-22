// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Compact, cryptographically pinned binary geoid & vertical datum shift grid (`IFCG` v1),
//! bilinear interpolation with strict nodata refusal, and survey control-point
//! residual certification with deterministic SHA-256 placement receipts.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const MAGIC: &[u8; 4] = b"IFCG";
const MAX_GRID_BYTES: usize = 32 * 1024 * 1024;
const MAX_DIM: usize = 8_192;
const MAX_CONTROLS: usize = 10_000;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GeoidGridHeader {
    pub grid_id: String,
    pub source_vertical_crs: String,
    pub target_vertical_crs: String,
    /// Geographic bounds [west, south, east, north] in WGS84 degrees.
    pub bounds: [f64; 4],
    pub cols: usize,
    pub rows: usize,
    pub nodata: f32,
    pub accuracy_metres: f64,
    pub attribution: String,
}

#[derive(Clone, Debug)]
pub struct GeoidShiftGrid {
    pub header: GeoidGridHeader,
    pub sha256: String,
    /// Row-major (north-to-south or south-to-north: row 0 = south, row rows-1 = north) shift in metres.
    pub values: Vec<f32>,
}

fn validate_header(header: &GeoidGridHeader) -> Result<usize, String> {
    if header.cols < 2 || header.rows < 2 || header.cols > MAX_DIM || header.rows > MAX_DIM {
        return Err("geoid grid dimensions must be in 2..=8192".into());
    }
    let count = header.cols.checked_mul(header.rows).ok_or("geoid dimension overflow")?;
    if !header.bounds.iter().all(|v| v.is_finite())
        || header.bounds[0] >= header.bounds[2]
        || header.bounds[1] >= header.bounds[3]
    {
        return Err("geoid bounds must be finite ordered [west, south, east, north]".into());
    }
    if !header.accuracy_metres.is_finite() || header.accuracy_metres < 0.0 {
        return Err("invalid geoid accuracy_metres".into());
    }
    Ok(count)
}

/// Encode a `GeoidGridHeader` + float32 shift lattice into compact binary `IFCG` v1 format.
pub fn encode_geoid_grid(header: &GeoidGridHeader, values: &[f32]) -> Result<(Vec<u8>, String), String> {
    let expected = validate_header(header)?;
    if values.len() != expected {
        return Err("geoid value count does not match cols * rows".into());
    }
    let json = serde_json::to_vec(header).map_err(|e| e.to_string())?;
    let total = 12usize.checked_add(json.len()).and_then(|n| n.checked_add(values.len() * 4)).ok_or("geoid byte overflow")?;
    if total > MAX_GRID_BYTES { return Err("geoid grid exceeds 32 MiB cap".into()); }
    let mut out = Vec::with_capacity(total);
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&1u32.to_le_bytes());
    out.extend_from_slice(&(json.len() as u32).to_le_bytes());
    out.extend_from_slice(&json);
    for &v in values { out.extend_from_slice(&v.to_le_bytes()); }
    let digest = hex::encode(Sha256::digest(&out));
    Ok((out, digest))
}

/// Decode and optionally verify the exact SHA-256 pin of an `IFCG` v1 binary grid.
pub fn decode_geoid_grid(bytes: &[u8], expected_sha256: Option<&str>) -> Result<GeoidShiftGrid, String> {
    if bytes.len() < 12 || bytes.len() > MAX_GRID_BYTES || &bytes[..4] != MAGIC {
        return Err("invalid IFCG geoid grid header or size".into());
    }
    let actual_sha = hex::encode(Sha256::digest(bytes));
    if let Some(expected) = expected_sha256 {
        if !actual_sha.eq_ignore_ascii_case(expected) {
            return Err("geoid grid SHA-256 digest mismatch".into());
        }
    }
    let version = u32::from_le_bytes(bytes[4..8].try_into().unwrap());
    if version != 1 { return Err(format!("unsupported IFCG geoid version {version}")); }
    let json_len = u32::from_le_bytes(bytes[8..12].try_into().unwrap()) as usize;
    let data_start = 12usize.checked_add(json_len).ok_or("geoid header overflow")?;
    if data_start > bytes.len() { return Err("truncated IFCG header".into()); }
    let header: GeoidGridHeader = serde_json::from_slice(&bytes[12..data_start]).map_err(|e| e.to_string())?;
    let count = validate_header(&header)?;
    if bytes.len() - data_start != count * 4 {
        return Err("geoid grid payload length mismatch".into());
    }
    let mut values = Vec::with_capacity(count);
    for chunk in bytes[data_start..].chunks_exact(4) {
        values.push(f32::from_le_bytes(chunk.try_into().unwrap()));
    }
    Ok(GeoidShiftGrid { header, sha256: actual_sha, values })
}

impl GeoidShiftGrid {
    /// Bilinear interpolation of vertical shift (metres) at `(lon, lat)`.
    /// Returns `None` outside bounds or if any of the 4 surrounding grid corners is nodata/nonfinite.
    pub fn evaluate(&self, lon: f64, lat: f64) -> Option<f64> {
        let [w, s, e, n] = self.header.bounds;
        if !lon.is_finite() || !lat.is_finite() || lon < w || lon > e || lat < s || lat > n {
            return None;
        }
        let fx = ((lon - w) / (e - w)) * (self.header.cols - 1) as f64;
        let fy = ((lat - s) / (n - s)) * (self.header.rows - 1) as f64;
        let c0 = (fx.floor() as usize).min(self.header.cols - 2);
        let r0 = (fy.floor() as usize).min(self.header.rows - 2);
        let tx = (fx - c0 as f64).clamp(0.0, 1.0);
        let ty = (fy - r0 as f64).clamp(0.0, 1.0);
        let cols = self.header.cols;
        let sample = |r: usize, c: usize| -> Option<f64> {
            let v = self.values[r * cols + c];
            if !v.is_finite() || v == self.header.nodata { None } else { Some(f64::from(v)) }
        };
        let v00 = sample(r0, c0)?;
        let v10 = sample(r0, c0 + 1)?;
        let v01 = sample(r0 + 1, c0)?;
        let v11 = sample(r0 + 1, c0 + 1)?;
        let bottom = v00 + (v10 - v00) * tx;
        let top = v01 + (v11 - v01) * tx;
        Some(bottom + (top - bottom) * ty)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ControlPointInput {
    pub id: String,
    pub expected_xyz_m: [f64; 3],
    pub observed_xyz_m: [f64; 3],
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ControlCertificationRequest {
    pub horizontal_crs: String,
    pub vertical_crs: Option<String>,
    pub horizontal_tolerance_m: f64,
    pub vertical_tolerance_m: f64,
    pub grid_digests: Vec<String>,
    pub controls: Vec<ControlPointInput>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ControlPointResidual {
    pub id: String,
    pub dx_m: f64,
    pub dy_m: f64,
    pub dz_m: f64,
    pub horizontal_error_m: f64,
    pub vertical_error_m: f64,
    pub passed: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GeodeticPlacementReceipt {
    pub receipt_sha256: String,
    pub horizontal_crs: String,
    pub vertical_crs: Option<String>,
    pub grid_digests: Vec<String>,
    pub control_count: usize,
    pub horizontal_rmse_m: f64,
    pub vertical_rmse_m: f64,
    pub max_horizontal_error_m: f64,
    pub max_vertical_error_m: f64,
    pub passed: bool,
    pub residuals: Vec<ControlPointResidual>,
}

/// Compute independent XY/Z residuals and emit a deterministic SHA-256 placement certificate.
pub fn certify_control_points(req: &ControlCertificationRequest) -> Result<GeodeticPlacementReceipt, String> {
    if req.controls.is_empty() || req.controls.len() > MAX_CONTROLS {
        return Err("certification requires 1..10000 control points".into());
    }
    if !req.horizontal_tolerance_m.is_finite() || req.horizontal_tolerance_m < 0.0
        || !req.vertical_tolerance_m.is_finite() || req.vertical_tolerance_m < 0.0 {
        return Err("invalid certification tolerances".into());
    }
    let mut residuals = Vec::with_capacity(req.controls.len());
    let (mut sum_h2, mut sum_v2, mut max_h, mut max_v) = (0.0, 0.0, 0.0f64, 0.0f64);
    let mut all_passed = true;
    for cp in &req.controls {
        if !cp.expected_xyz_m.iter().all(|v| v.is_finite()) || !cp.observed_xyz_m.iter().all(|v| v.is_finite()) {
            return Err("nonfinite control point coordinate".into());
        }
        let dx = cp.observed_xyz_m[0] - cp.expected_xyz_m[0];
        let dy = cp.observed_xyz_m[1] - cp.expected_xyz_m[1];
        let dz = cp.observed_xyz_m[2] - cp.expected_xyz_m[2];
        let herr = dx.hypot(dy);
        let verr = dz.abs();
        sum_h2 += herr * herr;
        sum_v2 += verr * verr;
        max_h = max_h.max(herr);
        max_v = max_v.max(verr);
        let passed = herr <= req.horizontal_tolerance_m && verr <= req.vertical_tolerance_m;
        all_passed &= passed;
        residuals.push(ControlPointResidual { id: cp.id.clone(), dx_m: dx, dy_m: dy, dz_m: dz, horizontal_error_m: herr, vertical_error_m: verr, passed });
    }
    let n = req.controls.len() as f64;
    let h_rmse = (sum_h2 / n).sqrt();
    let v_rmse = (sum_v2 / n).sqrt();
    let payload = serde_json::to_vec(&(
        &req.horizontal_crs,
        &req.vertical_crs,
        req.horizontal_tolerance_m,
        req.vertical_tolerance_m,
        &req.grid_digests,
        &residuals,
    ))
    .map_err(|e| e.to_string())?;
    let receipt_sha256 = hex::encode(Sha256::digest(payload));
    Ok(GeodeticPlacementReceipt {
        receipt_sha256,
        horizontal_crs: req.horizontal_crs.clone(),
        vertical_crs: req.vertical_crs.clone(),
        grid_digests: req.grid_digests.clone(),
        control_count: req.controls.len(),
        horizontal_rmse_m: h_rmse,
        vertical_rmse_m: v_rmse,
        max_horizontal_error_m: max_h,
        max_vertical_error_m: max_v,
        passed: all_passed,
        residuals,
    })
}

/// Decode a binary `IFCG` grid, evaluate shifts at WGS84 `[lon, lat]` points,
/// and serialize flat top-level fields matching `GeoidGridEvaluationResult`.
pub fn evaluate_geoid_grid_points_json(
    grid_bytes: &[u8],
    expected_sha256: Option<&str>,
    points_json: &str,
) -> Result<String, String> {
    let grid = decode_geoid_grid(grid_bytes, expected_sha256)?;
    let pts: Vec<[f64; 2]> = serde_json::from_str(points_json).map_err(|e| e.to_string())?;
    if pts.len() > 100_000 {
        return Err("geoid evaluation point limit exceeded".into());
    }
    let shifts: Vec<Option<f64>> = pts.into_iter().map(|[lon, lat]| grid.evaluate(lon, lat)).collect();
    serde_json::to_string(&serde_json::json!({
        "grid_id": grid.header.grid_id,
        "source_vertical_crs": grid.header.source_vertical_crs,
        "target_vertical_crs": grid.header.target_vertical_crs,
        "accuracy_metres": grid.header.accuracy_metres,
        "sha256": grid.sha256,
        "shifts": shifts,
    }))
    .map_err(|e| e.to_string())
}

#[cfg(test)]
#[path = "geoid_tests.rs"]
mod tests;

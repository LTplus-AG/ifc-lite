/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

//! Conservative finite terrain replacement from certified received coverage.
//! This is rectangle partitioning, not polygon clipping or a projection engine.
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub type Bounds = [f64; 4];
const MAX_CANDIDATES: usize = 64;
const MAX_REGIONS: usize = 256;
const MAX_PATCHES: usize = 4096;
const MAX_WORK: usize = 1_048_576;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CoverageRequest {
    pub bounds: Bounds,
    /// Identity of the admitted terrain surface/frame/vertical transformation.
    /// Equality must be established by admission; a CRS label alone is insufficient.
    pub compatibility_key: String,
    /// In preference order. Catalogue bounds must never populate `regions`.
    pub candidates: Vec<ReceivedCoverage>,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReceivedCoverage {
    pub source_id: String,
    pub compatibility_key: String,
    pub state: CoverageState,
    /// Fully decoded usable terrain surface coverage. Empty query results provide no coverage.
    /// A geometry bounding box, requested extent, or partial response is not proof.
    /// Holes must be omitted by representing only certified complete rectangles.
    pub regions: Vec<Bounds>,
}
#[derive(Debug, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum CoverageState { Complete, Partial, Unknown }
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoveragePatch {
    pub bounds: Bounds,
    /// None retains the existing baseline without masking any of it.
    pub source_id: Option<String>,
}
#[derive(Debug, Serialize)]
pub struct CoverageResult {
    pub patches: Vec<CoveragePatch>,
    /// True only when every patch has certified compatible received coverage.
    pub complete: bool,
}
fn validate_bounds(b: Bounds) -> Result<(), String> {
    if b.iter().any(|v| !v.is_finite()) || b[0] < -180.0 || b[2] > 180.0
        || b[1] < -90.0 || b[3] > 90.0 || b[0] >= b[2] || b[1] >= b[3] {
        return Err("expected finite non-crossing WGS84 bounds; split antimeridian regions before planning".into());
    }
    Ok(())
}
fn bounded_id(id: &str) -> bool { !id.is_empty() && id.len() <= 512 }
fn intersection(a: Bounds, b: Bounds) -> Option<Bounds> {
    let out = [a[0].max(b[0]), a[1].max(b[1]), a[2].min(b[2]), a[3].min(b[3])];
    (out[0] < out[2] && out[1] < out[3]).then_some(out)
}
fn contains(a: Bounds, b: Bounds) -> bool {
    a[0] <= b[0] && a[1] <= b[1] && a[2] >= b[2] && a[3] >= b[3]
}
fn normalize(edges: &mut Vec<f64>) {
    // All values passed validation: total_cmp is deterministic, NaN impossible.
    edges.sort_by(f64::total_cmp);
    edges.dedup_by(|a, b| *a == *b);
}

/// Partition one finite, non-crossing AOI into disjoint received-source or
/// retain-baseline patches. No input is interpreted as a catalogue footprint.
/// Budgets refuse the whole plan rather than returning truncated replacement.
/// No recursive work, clipping tolerance, coordinate conversion, or extrapolation.
pub fn plan_coverage(request: &CoverageRequest) -> Result<CoverageResult, String> {
    validate_bounds(request.bounds)?;
    if !bounded_id(&request.compatibility_key) || request.candidates.len() > MAX_CANDIDATES {
        return Err("coverage identity/candidate budget exceeded".into());
    }
    let mut source_ids = HashSet::new();
    let mut region_count = 0usize;
    let mut regions = Vec::new();
    let mut xs = vec![request.bounds[0], request.bounds[2]];
    let mut ys = vec![request.bounds[1], request.bounds[3]];
    for candidate in &request.candidates {
        if !bounded_id(&candidate.source_id) || !bounded_id(&candidate.compatibility_key)
            || !source_ids.insert(&candidate.source_id) {
            return Err("coverage sources require unique bounded identities".into());
        }
        region_count = region_count.checked_add(candidate.regions.len()).ok_or("coverage region count overflow")?;
        if region_count > MAX_REGIONS { return Err("received coverage region budget exceeded (256)".into()); }
        for &bounds in &candidate.regions {
            validate_bounds(bounds)?;
            if candidate.state != CoverageState::Complete || candidate.compatibility_key != request.compatibility_key { continue; }
            if let Some(bounds) = intersection(bounds, request.bounds) {
                xs.extend([bounds[0], bounds[2]]);
                ys.extend([bounds[1], bounds[3]]);
                regions.push((bounds, &candidate.source_id));
            }
        }
    }
    normalize(&mut xs);
    normalize(&mut ys);
    let count = (xs.len() - 1).checked_mul(ys.len() - 1).ok_or("coverage partition overflow")?;
    if count > MAX_PATCHES { return Err("coverage partition budget exceeded (4096)".into()); }
    if count.checked_mul(regions.len()).is_none_or(|n| n > MAX_WORK) {
        return Err("coverage selection work budget exceeded".into());
    }
    let mut patches = Vec::with_capacity(count);
    let mut complete = true;
    for y in ys.windows(2) {
        for x in xs.windows(2) {
            let bounds = [x[0], y[0], x[1], y[1]];
            let source_id = regions.iter().find(|(region, _)| contains(*region, bounds)).map(|(_, id)| (*id).clone());
            complete &= source_id.is_some();
            patches.push(CoveragePatch { bounds, source_id });
        }
    }
    Ok(CoverageResult { patches, complete })
}

/// Shared bounded JSON boundary for native tooling and WASM consumers.
pub fn plan_coverage_json(request_json: &str) -> Result<String, String> {
    if request_json.len() > 128 * 1024 { return Err("coverage request exceeds 128 KiB".into()); }
    let request: CoverageRequest = serde_json::from_str(request_json).map_err(|e| format!("coverage request: {e}"))?;
    serde_json::to_string(&plan_coverage(&request)?).map_err(|e| e.to_string())
}
#[cfg(feature = "wasm")]
#[wasm_bindgen::prelude::wasm_bindgen]
pub fn plan_context_coverage(request_json: &str) -> Result<String, wasm_bindgen::JsValue> {
    plan_coverage_json(request_json).map_err(|e| wasm_bindgen::JsValue::from_str(&e))
}

#[cfg(test)]
#[path = "coverage_tests.rs"]
mod tests;

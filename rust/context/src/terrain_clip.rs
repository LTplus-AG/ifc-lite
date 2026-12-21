/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

//! Bounded subtraction of received terrain triangle footprints. All coordinates
//! must already share one admitted render frame. No CRS/datum inference occurs.
use crate::geom2d::cross_2d;
use serde::{Deserialize, Serialize};

const MAX_VERTICES: usize = 100_000;
const MAX_WORK: usize = 4_000_000;
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TerrainClipRequest {
    /// Interleaved arbitrary vertex channels; first three are XYZ positions.
    pub vertices: Vec<Vec<f64>>,
    pub indices: Vec<usize>,
    /// Received triangles in the horizontal render XZ plane.
    pub coverage: Vec<[[f64; 2]; 3]>,
}
#[derive(Serialize)]
pub struct TerrainClipResult {
    pub vertices: Vec<Vec<f64>>,
    pub indices: Vec<usize>,
}
fn side(a: [f64; 2], b: [f64; 2], p: &[f64]) -> f64 {
    cross_2d(a, b, [p[0], p[2]])
}
fn split(polygon: &[Vec<f64>], a: [f64; 2], b: [f64; 2], orientation: f64) -> (Vec<Vec<f64>>, Vec<Vec<f64>>) {
    let mut inside = Vec::new();
    let mut outside = Vec::new();
    for i in 0..polygon.len() {
        let p = &polygon[i];
        let q = &polygon[(i + 1) % polygon.len()];
        let dp = side(a, b, p) * orientation;
        let dq = side(a, b, q) * orientation;
        if dp >= 0.0 { inside.push(p.clone()); }
        if dp <= 0.0 { outside.push(p.clone()); }
        if (dp < 0.0 && dq > 0.0) || (dp > 0.0 && dq < 0.0) {
            let t = dp / (dp - dq);
            let cut: Vec<f64> = p.iter().zip(q).map(|(p, q)| p + (q - p) * t).collect();
            inside.push(cut.clone()); outside.push(cut);
        }
    }
    (inside, outside)
}
fn area(p: &[Vec<f64>]) -> f64 {
    if p.len() < 3 { return 0.0; }
    let origin = [p[0][0], p[0][2]];
    (1..p.len() - 1)
        .map(|i| cross_2d(origin, [p[i][0], p[i][2]], [p[i + 1][0], p[i + 1][2]]))
        .sum::<f64>()
        .abs()
}
/// Subtract the union of decoded triangle footprints, interpolating vertex
/// attributes at cuts. Refusal is atomic; no partial/truncated mesh is returned.
pub fn clip_terrain(request: TerrainClipRequest) -> Result<TerrainClipResult, String> {
    let channels = request.vertices.first().map_or(3, Vec::len);
    if !(3..=16).contains(&channels) || request.vertices.len() > MAX_VERTICES
        || request.indices.len() > MAX_VERTICES * 3 || !request.indices.len().is_multiple_of(3)
        || request.coverage.len() > 100_000
        || request.vertices.iter().any(|p| p.len() != channels || p.iter().any(|v| !v.is_finite() || v.abs() > 1e12))
        || request.indices.iter().any(|&i| i >= request.vertices.len())
        || request.coverage.iter().flatten().flatten().any(|v| !v.is_finite() || v.abs() > 1e12) {
        return Err("invalid terrain clipping geometry or input budget exceeded".into());
    }
    let mut output = TerrainClipResult { vertices: Vec::new(), indices: Vec::new() };
    let mut work = 0usize;
    for triangle in request.indices.chunks_exact(3) {
        let mut remaining = vec![triangle.iter().map(|&i| request.vertices[i].clone()).collect::<Vec<_>>()];
        for mask in &request.coverage {
            work += 1;
            if work > MAX_WORK { return Err("terrain clipping work budget exceeded".into()); }
            if remaining.iter().all(|polygon| area(polygon) == 0.0) { break; }
            let orientation = cross_2d(mask[0], mask[1], mask[2]);
            // Vertical skirts have no horizontal footprint.
            if orientation == 0.0 { continue; }
            let mut next = Vec::new();
            let mut next_vertices = 0usize;
            for polygon in remaining {
                work = work.checked_add(polygon.len()).ok_or("terrain work overflow")?;
                if work > MAX_WORK { return Err("terrain clipping work budget exceeded".into()); }
                // Most terrain triangles are spatially disjoint. Avoid numerical
                // churn when their bounding boxes do not overlap.
                let disjoint = [0, 1].iter().any(|&axis| {
                    let channel = if axis == 0 { 0 } else { 2 };
                    let lo = mask.iter().map(|p| p[axis]).fold(f64::INFINITY, f64::min);
                    let hi = mask.iter().map(|p| p[axis]).fold(f64::NEG_INFINITY, f64::max);
                    polygon.iter().all(|p| p[channel] <= lo) || polygon.iter().all(|p| p[channel] >= hi)
                });
                if disjoint {
                    next_vertices += polygon.len();
                    if next_vertices > MAX_VERTICES { return Err("terrain intermediate budget exceeded".into()); }
                    next.push(polygon); continue;
                }
                let mut inside = polygon;
                for edge in 0..3 {
                    let (part, outside) = split(&inside, mask[edge], mask[(edge + 1) % 3], orientation.signum());
                    if area(&outside) > 0.0 {
                        next_vertices += outside.len();
                        if next_vertices > MAX_VERTICES { return Err("terrain intermediate budget exceeded".into()); }
                        next.push(outside);
                    }
                    inside = part;
                    if inside.len() < 3 { break; }
                }
            }
            remaining = next;
            if remaining.is_empty() { break; }
        }
        for polygon in remaining {
            if output.vertices.len() + polygon.len() > MAX_VERTICES { return Err("terrain clipping output budget exceeded".into()); }
            let base = output.vertices.len();
            for i in 1..polygon.len() - 1 { output.indices.extend([base, base + i, base + i + 1]); }
            output.vertices.extend(polygon);
        }
    }
    Ok(output)
}

pub fn clip_terrain_json(json: &str) -> Result<String, String> {
    if json.len() > 64 * 1024 * 1024 { return Err("terrain clipping JSON budget exceeded".into()); }
    let request = serde_json::from_str(json).map_err(|e| format!("terrain clipping: {e}"))?;
    serde_json::to_string(&clip_terrain(request)?).map_err(|e| e.to_string())
}
#[cfg(feature = "wasm")]
#[wasm_bindgen::prelude::wasm_bindgen]
pub fn clip_context_terrain(json: &str) -> Result<String, wasm_bindgen::JsValue> {
    clip_terrain_json(json).map_err(|e| wasm_bindgen::JsValue::from_str(&e))
}

#[cfg(test)]
#[path = "terrain_clip_tests.rs"]
mod tests;

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Piecewise-linear metric polyline corridor axis and JSON planner bridge.

use super::{plan_corridor, CorridorAxis, CorridorPlan, CorridorPoint, CorridorRequest};
use serde::Deserialize;

const MAX_POLYLINE_POINTS: usize = 50_000;

pub struct PolylineCorridorAxis {
    points: Vec<[f64; 2]>,
    cum_dist: Vec<f64>,
    length: f64,
}

impl PolylineCorridorAxis {
    pub fn new(points: Vec<[f64; 2]>) -> Result<Self, String> {
        if points.len() < 2 || points.len() > MAX_POLYLINE_POINTS {
            return Err("corridor polyline requires 2..50000 vertices".into());
        }
        if points.iter().flatten().any(|v| !v.is_finite() || v.abs() > 1.0e9) {
            return Err("corridor polyline coordinates must be finite metric XY".into());
        }
        let mut cum_dist = Vec::with_capacity(points.len());
        cum_dist.push(0.0);
        let mut total = 0.0;
        for seg in points.windows(2) {
            let d = (seg[1][0] - seg[0][0]).hypot(seg[1][1] - seg[0][1]);
            if !d.is_finite() || d <= 0.0 {
                return Err("corridor polyline contains zero-length segment".into());
            }
            total += d;
            cum_dist.push(total);
        }
        Ok(Self { points, cum_dist, length: total })
    }
}

impl CorridorAxis for PolylineCorridorAxis {
    fn length_m(&self) -> f64 { self.length }

    fn boundaries_m(&self) -> Result<Vec<f64>, String> { Ok(self.cum_dist.clone()) }

    fn evaluate(&self, distance_m: f64) -> Result<CorridorPoint, String> {
        if !distance_m.is_finite() || distance_m < 0.0 || distance_m > self.length {
            return Err("corridor evaluation distance out of range".into());
        }
        let idx = match self.cum_dist.binary_search_by(|d| d.total_cmp(&distance_m)) {
            Ok(i) => return Ok(CorridorPoint { distance_m, xy_m: self.points[i], station_m: None }),
            Err(i) => i.saturating_sub(1).min(self.points.len() - 2),
        };
        let d0 = self.cum_dist[idx];
        let d1 = self.cum_dist[idx + 1];
        let t = ((distance_m - d0) / (d1 - d0)).clamp(0.0, 1.0);
        let a = self.points[idx];
        let b = self.points[idx + 1];
        Ok(CorridorPoint {
            distance_m,
            xy_m: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t],
            station_m: None,
        })
    }
}

#[derive(Deserialize)]
struct PolylineCorridorInput {
    points: Vec<[f64; 2]>,
    request: CorridorRequest,
}

/// Plan a bounded polyline corridor from JSON (shared across native CLI and WASM).
pub fn plan_polyline_corridor_json(input_json: &str) -> Result<CorridorPlan, String> {
    if input_json.len() > 4 * 1024 * 1024 {
        return Err("corridor request JSON exceeds 4 MiB".into());
    }
    let input: PolylineCorridorInput = serde_json::from_str(input_json).map_err(|e| e.to_string())?;
    let axis = PolylineCorridorAxis::new(input.points)?;
    plan_corridor(&axis, &input.request, || false)
}

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Finite planar corridor requests. Distances are physical metres, never station labels.
//! A host must qualify the frame and source intervals before admission. No implicit
//! projection, source discovery, southern/polar or antimeridian policy is inferred.
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
mod polyline;
mod receipt;
pub use polyline::{plan_polyline_corridor_json, PolylineCorridorAxis};
pub use receipt::{CorridorChainageCoverage, CorridorCoverageState, CorridorReceipt};

#[cfg(feature = "corridor-adapters")]
pub mod adapters;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CorridorFrame {
    pub id: String,
    /// Retained reference to source/frame control evidence; the host owns verification.
    pub qualification: String,
    /// Geographic applicability controls supplied by the frame authority [W,S,E,N].
    pub geographic_bounds: [f64; 4],
    /// Planar metre applicability [minX,minY,maxX,maxY], including buffer.
    pub metric_bounds: [f64; 4],
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CorridorPartition {
    pub source: String,
    pub frame_id: String,
    pub distance_range_m: [f64; 2],
    /// Optional tighter applicability for this partition, in the request's own frame.
    /// One axis has coordinates in one frame only, so any other frame is refused:
    /// plan one request per CRS, each with an axis already expressed in it.
    #[serde(default)]
    pub frame: Option<CorridorFrame>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CorridorRequest {
    pub frame: CorridorFrame,
    pub distance_range_m: [f64; 2],
    pub half_width_m: f64,
    pub chord_error_m: f64,
    pub max_step_m: f64,
    pub max_evaluations: usize,
    pub max_work_units: usize,
    pub max_windows: usize,
    pub partitions: Vec<CorridorPartition>,
}
#[derive(Clone, Debug, Serialize)]
pub struct CorridorPoint {
    pub distance_m: f64,
    pub xy_m: [f64; 2],
    /// Authored back/ahead station labels, in metres; None for unqualified IFC stationing.
    pub station_m: Option<[f64; 2]>,
}
/// Existing numeric engines implement this interface; geometry is never reconstructed here.
pub trait CorridorAxis {
    fn length_m(&self) -> f64;
    /// Cost of canonical validation/evaluation, charged across every partition.
    fn evaluation_work(&self) -> usize { 1 }
    fn evaluate(&self, distance_m: f64) -> Result<CorridorPoint, String>;
    /// All primitive/equation boundaries; must include 0 and length. The adapter
    /// refuses discontinuities rather than connecting them by an invented chord.
    fn boundaries_m(&self) -> Result<Vec<f64>, String>;
}
#[derive(Clone, Debug, Serialize)]
pub struct CorridorWindow {
    pub source: String,
    pub frame_id: String,
    pub start: CorridorPoint,
    pub end: CorridorPoint,
    pub bounds_m: [f64; 4],
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CorridorStop { Complete, Cancelled, EvaluationLimit, WindowLimit }
#[derive(Debug, Serialize)]
pub struct CorridorPlan {
    pub frame: CorridorFrame,
    pub windows: Vec<CorridorWindow>,
    pub evaluations: usize,
    pub work_units: usize,
    pub stop: CorridorStop,
    /// Planning coverage only. A provider must separately report received data.
    pub planned_distance_end_m: f64,
    pub omitted_distance_range_m: Option<[f64; 2]>,
    pub half_width_m: f64,
    pub chord_error_m: f64,
}
fn valid_box(b: [f64; 4]) -> bool {
    b.iter().all(|v| v.is_finite()) && b[0] < b[2] && b[1] < b[3]
}
fn validate_frame(f: &CorridorFrame) -> Result<(), String> {
    let g = f.geographic_bounds;
    if f.id.is_empty() || f.id.len() > 256 || f.qualification.trim().is_empty() || f.qualification.len() > 2048
        || !valid_box(f.metric_bounds) || f.metric_bounds.iter().any(|v| v.abs() > 1.0e9) || !valid_box(g)
        || g[0] < -180.0 || g[2] > 180.0 || g[1] < -80.0 || g[3] > 84.0 {
        return Err("corridor requires qualified nonpolar frame (-80..84 lat), split across antimeridian".into());
    }
    Ok(())
}
fn validate(request: &CorridorRequest, length: f64) -> Result<(), String> {
    let r = request.distance_range_m;
    let f = &request.frame;
    validate_frame(f)?;
    if !length.is_finite() || !r.iter().all(|v| v.is_finite()) || r[0] < 0.0
        || r[0] >= r[1] || r[1] > length
        || ![request.half_width_m, request.chord_error_m, request.max_step_m].iter().all(|v| v.is_finite() && *v > 0.0)
        || request.max_evaluations < 5 || request.max_evaluations > 1_000_000
        || request.max_work_units == 0 || request.max_work_units > 10_000_000
        || request.max_windows == 0 || request.max_windows > 100_000
        || request.partitions.is_empty() || request.partitions.len() > 4096 {
        return Err("invalid corridor range, tolerance or aggregate budget".into());
    }
    let mut cursor = r[0];
    for p in &request.partitions {
        if p.source.is_empty() || p.source.len() > 256
            || p.distance_range_m[0] != cursor
            || !p.distance_range_m[1].is_finite() || p.distance_range_m[1] <= cursor || p.distance_range_m[1] > r[1] {
            return Err("source partitions must cover range in order in the qualified frame; transform boundary unsupported".into());
        }
        if p.frame_id != f.id || p.frame.as_ref().is_some_and(|pf| pf.id != f.id) {
            return Err("partition is in another frame than the axis; transform boundary unsupported, plan one request per frame".into());
        }
        if let Some(pf) = &p.frame { validate_frame(pf)?; }
        cursor = p.distance_range_m[1];
    }
    if cursor != r[1] { return Err("source partitions leave unqualified chainage".into()); }
    Ok(())
}
fn point_segment_distance(p: [f64; 2], a: [f64; 2], b: [f64; 2]) -> f64 {
    let d = [b[0] - a[0], b[1] - a[1]];
    let n = d[0] * d[0] + d[1] * d[1];
    let t = if n == 0.0 { 0.0 } else { (((p[0]-a[0])*d[0] + (p[1]-a[1])*d[1]) / n).clamp(0.0, 1.0) };
    (p[0] - a[0] - t*d[0]).hypot(p[1] - a[1] - t*d[1])
}
/// Bounded adaptive sampling at quarter controls and primitive boundaries.
/// chord_error is the tested quarter-control tolerance, not a proof for arbitrary
/// opaque evaluators; max_step also caps each physical distance interval.
pub fn plan_corridor(axis: &impl CorridorAxis, request: &CorridorRequest, cancelled: impl Fn() -> bool) -> Result<CorridorPlan, String> {
    validate(request, axis.length_m())?;
    let mut boundaries = axis.boundaries_m()?;
    if boundaries.len() > 100_000 || boundaries.iter().any(|v| !v.is_finite() || *v < 0.0 || *v > axis.length_m()) {
        return Err("invalid or excessive axis boundaries".into());
    }
    boundaries.extend(request.partitions.iter().flat_map(|p| p.distance_range_m));
    boundaries.retain(|v| *v >= request.distance_range_m[0] && *v <= request.distance_range_m[1]);
    boundaries.sort_by(f64::total_cmp);
    boundaries.dedup();
    let mut plan = CorridorPlan { frame: request.frame.clone(), windows: Vec::new(), evaluations: 0, work_units: 0, stop: CorridorStop::Complete,
        planned_distance_end_m: request.distance_range_m[0], omitted_distance_range_m: None,
        half_width_m: request.half_width_m, chord_error_m: request.chord_error_m };
    let margin = request.half_width_m + request.chord_error_m;
    let work = axis.evaluation_work();
    let mut partition_index = 0usize;
    if work == 0 || work > 10_000_000 { return Err("invalid axis evaluation cost".into()); }
    'intervals: for range in boundaries.windows(2) {
        let mut stack = vec![(range[0], range[1])];
        while let Some((start, end)) = stack.pop() {
            if cancelled() { plan.stop = CorridorStop::Cancelled; break 'intervals; }
            if plan.evaluations + 5 > request.max_evaluations || work.saturating_mul(5) > request.max_work_units - plan.work_units { plan.stop = CorridorStop::EvaluationLimit; break 'intervals; }
            if plan.windows.len() == request.max_windows { plan.stop = CorridorStop::WindowLimit; break 'intervals; }
            let mut points = Vec::with_capacity(5);
            for t in [0.0, 0.25, 0.5, 0.75, 1.0] {
                if cancelled() { plan.stop = CorridorStop::Cancelled; break 'intervals; }
                // The end is used as given: start + (end-start) can round past it.
                let distance = if t == 1.0 { end } else { start + (end-start)*t };
                let p = axis.evaluate(distance)?;
                plan.evaluations += 1;
                plan.work_units += work;
                if p.distance_m != distance || p.xy_m.iter().any(|v| !v.is_finite() || v.abs() > 1.0e9)
                    || p.station_m.is_some_and(|v| v.iter().any(|s| !s.is_finite())) {
                    return Err("axis returned invalid metric frame/station".into());
                }
                points.push(p);
            }
            let a = &points[0];
            let b = &points[4];
            let error = points[1..4].iter().map(|p| point_segment_distance(p.xy_m, a.xy_m, b.xy_m)).fold(0.0, f64::max);
            if end-start > request.max_step_m || error > request.chord_error_m {
                let middle = start + (end-start)*0.5;
                if middle <= start || middle >= end { return Err("corridor tolerance cannot be resolved at floating precision".into()); }
                stack.push((middle, end)); stack.push((start, middle));
                continue;
            }
            let bounds = [a.xy_m[0].min(b.xy_m[0])-margin, a.xy_m[1].min(b.xy_m[1])-margin,
                a.xy_m[0].max(b.xy_m[0])+margin, a.xy_m[1].max(b.xy_m[1])+margin];
            while request.partitions[partition_index].distance_range_m[1] <= start {
                partition_index += 1;
            }
            let partition = &request.partitions[partition_index];
            if start < partition.distance_range_m[0] || end > partition.distance_range_m[1] {
                return Err("unqualified source partition".into());
            }
            let outside = |frame: &CorridorFrame| {
                let f = frame.metric_bounds;
                bounds[0] < f[0] || bounds[1] < f[1] || bounds[2] > f[2] || bounds[3] > f[3]
            };
            if outside(&request.frame) || partition.frame.as_ref().is_some_and(outside) {
                return Err("buffer leaves qualified metric frame applicability".into());
            }
            plan.windows.push(CorridorWindow { source: partition.source.clone(), frame_id: partition.frame_id.clone(),
                start: a.clone(), end: b.clone(), bounds_m: bounds });
            plan.planned_distance_end_m = end;
        }
    }
    if plan.stop != CorridorStop::Complete { plan.omitted_distance_range_m = Some([plan.planned_distance_end_m, request.distance_range_m[1]]); }
    Ok(plan)
}

#[derive(Debug, PartialEq, Eq)]
pub enum CorridorFilterResult { Included, Outside, Duplicate, Limit, Cancelled }
/// One session spans every source/window. Repeated overlaps consume work budget
/// but never repeat an admitted source identity. Polygon rings are metric XY.
pub struct CorridorFilter {
    seen: HashSet<(String, String)>,
    pub candidates: usize,
    pub vertices: usize,
    max_candidates: usize,
    max_vertices: usize,
}
impl CorridorFilter {
    pub fn new(max_candidates: usize, max_vertices: usize) -> Result<Self, String> {
        if max_candidates == 0 || max_candidates > 1_000_000 || max_vertices == 0 || max_vertices > 10_000_000 {
            return Err("invalid aggregate corridor filter budget".into());
        }
        Ok(Self { seen: HashSet::new(), candidates: 0, vertices: 0, max_candidates, max_vertices })
    }
    pub fn filter(&mut self, plan: &CorridorPlan, window_index: usize, feature_id: &str, ring: &[[f64; 2]], cancelled: impl Fn() -> bool) -> Result<CorridorFilterResult, String> {
        if cancelled() { return Ok(CorridorFilterResult::Cancelled); }
        let window = plan.windows.get(window_index).ok_or("corridor window missing")?;
        if self.candidates >= self.max_candidates || ring.len() > self.max_vertices - self.vertices { return Ok(CorridorFilterResult::Limit); }
        self.candidates += 1; self.vertices += ring.len();
        if ring.len() < 4 || ring.first() != ring.last() || ring.iter().flatten().any(|v| !v.is_finite() || v.abs() > 1.0e9) || feature_id.is_empty() || feature_id.len() > 256 {
            return Err("expected closed finite metric footprint and bounded identity".into());
        }
        let key = (window.source.clone(), feature_id.to_owned());
        if self.seen.contains(&key) { return Ok(CorridorFilterResult::Duplicate); }
        let a = window.start.xy_m; let b = window.end.xy_m;
        let width = plan.half_width_m + plan.chord_error_m;
        let mut inside = false;
        let mut intersects = false;
        for edge in ring.windows(2) {
            if cancelled() { return Ok(CorridorFilterResult::Cancelled); }
            let c = edge[0]; let d = edge[1];
            if (c[1] > a[1]) != (d[1] > a[1]) && a[0] < (d[0]-c[0])*(a[1]-c[1])/(d[1]-c[1])+c[0] { inside = !inside; }
            intersects |= segments_cross(a,b,c,d) || point_segment_distance(c,a,b) <= width
                || point_segment_distance(d,a,b) <= width || point_segment_distance(a,c,d) <= width
                || point_segment_distance(b,c,d) <= width;
        }
        if intersects || inside { self.seen.insert(key); Ok(CorridorFilterResult::Included) }
        else { Ok(CorridorFilterResult::Outside) }
    }
}
fn segments_cross(a: [f64; 2], b: [f64; 2], c: [f64; 2], d: [f64; 2]) -> bool {
    fn cross(a: [f64;2], b: [f64;2], c: [f64;2]) -> f64 { (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]) }
    let x = cross(a,b,c); let y = cross(a,b,d); let z = cross(c,d,a); let w = cross(c,d,b);
    ((x > 0.0 && y < 0.0) || (x < 0.0 && y > 0.0)) && ((z > 0.0 && w < 0.0) || (z < 0.0 && w > 0.0))
}

#[cfg(test)]
#[path = "corridor_tests.rs"]
mod tests;

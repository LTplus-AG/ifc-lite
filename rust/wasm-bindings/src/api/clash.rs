// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! WASM surface for the clash kernel.
//!
//! Thin wrapper over `ifc_lite_clash::ClashSession`. The JS<->WASM contract is
//! deliberately pure numeric arrays: selection, exclusions, severity and
//! identity all live in the TypeScript orchestrator.

use ifc_lite_clash::{BoundedRuleResult, ClashSession as CoreSession};
use wasm_bindgen::prelude::*;

/// A clash session: ingest element geometry once, then run rules repeatedly.
#[wasm_bindgen]
pub struct ClashSession {
    inner: CoreSession,
}

#[wasm_bindgen]
impl ClashSession {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self {
            inner: CoreSession::new(),
        }
    }

    /// Ingest N elements from flat `f32` arenas (legacy ABI).
    #[wasm_bindgen]
    pub fn ingest(
        &mut self,
        positions: &[f32],
        pos_ranges: &[u32],
        indices: &[u32],
        idx_ranges: &[u32],
        aabbs: &[f32],
    ) {
        self.inner
            .ingest(positions, pos_ranges, indices, idx_ranges, aabbs);
    }

    /// Zero-clone ingest with full-precision `f64` AABBs and optional dense
    /// `object_ids` matching TS `sameClashObject` across split sub-prims.
    #[wasm_bindgen(js_name = ingestF64)]
    pub fn ingest_f64(
        &mut self,
        positions: Vec<f32>,
        pos_ranges: &[u32],
        indices: Vec<u32>,
        idx_ranges: &[u32],
        aabbs: &[f64],
        object_ids: Option<Box<[u32]>>,
    ) {
        self.inner.ingest_owned(
            positions,
            pos_ranges,
            indices,
            idx_ranges,
            aabbs,
            object_ids.as_deref(),
        );
    }

    /// Set the hard per-session BVH LRU cache cap in bytes.
    #[wasm_bindgen(js_name = setMaxBvhBytes)]
    pub fn set_max_bvh_bytes(&self, max_bvh_bytes: u32) {
        self.inner.set_max_bvh_bytes(max_bvh_bytes as usize);
    }

    /// Run one rule unbounded (existing ABI).
    #[wasm_bindgen(js_name = runRule)]
    pub fn run_rule(
        &self,
        group_a: &[u32],
        group_b: Option<Box<[u32]>>,
        mode: u8,
        tolerance: f64,
        clearance: f64,
        report_touch: bool,
    ) -> ClashRunResult {
        let bounded = self.inner.run_rule_bounded(
            group_a,
            group_b.as_deref(),
            mode,
            tolerance,
            clearance,
            report_touch,
            usize::MAX,
        );
        pack_run_result(bounded)
    }

    /// Run one rule honoring `max_pairs` (`u32::MAX` means unbounded) and
    /// reporting exact `candidatesProcessed` / `candidatesDropped`.
    #[wasm_bindgen(js_name = runRuleBounded)]
    #[allow(clippy::too_many_arguments)]
    pub fn run_rule_bounded(
        &self,
        group_a: &[u32],
        group_b: Option<Box<[u32]>>,
        mode: u8,
        tolerance: f64,
        clearance: f64,
        report_touch: bool,
        max_pairs: u32,
    ) -> ClashRunResult {
        let limit = if max_pairs == u32::MAX { usize::MAX } else { max_pairs as usize };
        let bounded = self.inner.run_rule_bounded(
            group_a,
            group_b.as_deref(),
            mode,
            tolerance,
            clearance,
            report_touch,
            limit,
        );
        pack_run_result(bounded)
    }
}

fn pack_run_result(bounded: BoundedRuleResult) -> ClashRunResult {
    let n = bounded.records.len();
    let mut a = Vec::with_capacity(n);
    let mut b = Vec::with_capacity(n);
    let mut status = Vec::with_capacity(n);
    let mut distance = Vec::with_capacity(n);
    let mut distance_kind = Vec::with_capacity(n);
    let mut points = Vec::with_capacity(n * 3);
    let mut bounds = Vec::with_capacity(n * 6);

    for record in &bounded.records {
        a.push(record.a);
        b.push(record.b);
        status.push(record.status as u8);
        distance.push(record.distance);
        distance_kind.push(record.distance_kind as u8);
        points.extend_from_slice(&record.point);
        bounds.extend_from_slice(&record.bounds);
    }

    ClashRunResult {
        a,
        b,
        status,
        distance,
        distance_kind,
        depth_floor: bounded.depth_floors.iter().map(|f| f.unwrap_or(f64::NAN)).collect(),
        points,
        bounds,
        candidates_processed: bounded.candidates_processed,
        candidates_dropped: bounded.candidates_dropped,
    }
}

impl Default for ClashSession {
    fn default() -> Self {
        Self::new()
    }
}

/// Packed result of one rule run. Parallel arrays, one entry per clash record;
/// `points` has 3 per record and `bounds` has 6 per record.
#[wasm_bindgen]
pub struct ClashRunResult {
    a: Vec<u32>,
    b: Vec<u32>,
    status: Vec<u8>,
    distance: Vec<f64>,
    distance_kind: Vec<u8>,
    depth_floor: Vec<f64>,
    points: Vec<f64>,
    bounds: Vec<f64>,
    candidates_processed: u32,
    candidates_dropped: u32,
}

#[wasm_bindgen]
impl ClashRunResult {
    #[wasm_bindgen(getter)]
    pub fn a(&self) -> Vec<u32> { self.a.clone() }

    #[wasm_bindgen(getter)]
    pub fn b(&self) -> Vec<u32> { self.b.clone() }

    #[wasm_bindgen(getter)]
    pub fn status(&self) -> Vec<u8> { self.status.clone() }

    #[wasm_bindgen(getter)]
    pub fn distance(&self) -> Vec<f64> { self.distance.clone() }

    #[wasm_bindgen(getter, js_name = distanceKind)]
    pub fn distance_kind(&self) -> Vec<u8> { self.distance_kind.clone() }

    #[wasm_bindgen(getter, js_name = depthFloor)]
    pub fn depth_floor(&self) -> Vec<f64> { self.depth_floor.clone() }

    #[wasm_bindgen(getter)]
    pub fn points(&self) -> Vec<f64> { self.points.clone() }

    #[wasm_bindgen(getter)]
    pub fn bounds(&self) -> Vec<f64> { self.bounds.clone() }

    #[wasm_bindgen(getter, js_name = candidatesProcessed)]
    pub fn candidates_processed(&self) -> u32 { self.candidates_processed }

    #[wasm_bindgen(getter, js_name = candidatesDropped)]
    pub fn candidates_dropped(&self) -> u32 { self.candidates_dropped }
}

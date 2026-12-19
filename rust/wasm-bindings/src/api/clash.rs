// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! WASM surface for the clash kernel.
//!
//! Thin wrapper over `ifc_lite_clash::ClashSession`. The JS<->WASM contract is
//! deliberately pure numeric arrays: selection, exclusions, severity and
//! identity all live in the TypeScript orchestrator, so this layer only ingests
//! geometry and runs one rule's broad + narrow phase at a time.

use ifc_lite_clash::ClashSession as CoreSession;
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

    /// Ingest N elements from flat arenas.
    ///
    /// - `positions`: concatenated per-element vertex coords (x,y,z,...)
    /// - `pos_ranges`: 2 per element = [float_offset, float_len]
    /// - `indices`: concatenated per-element LOCAL (0-based) triangle indices
    /// - `idx_ranges`: 2 per element = [idx_offset, idx_len]
    /// - `aabbs`: 6 per element = [minx,miny,minz,maxx,maxy,maxz]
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

    /// Run one rule. `group_a`/`group_b` are GLOBAL element indices.
    /// OMIT `group_b` (pass `undefined`/`null`) for a self-clash within
    /// `group_a`; pass an array -- INCLUDING an empty one -- for a two-sided
    /// rule. An empty array is a B side that matched nothing and yields no
    /// clashes, which is why this is nullable rather than "empty means
    /// self" (#5354). `mode`: 0 = hard, 1 = clearance. Records carry GLOBAL
    /// element indices.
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
        let (result, depth_floors) = self.inner.run_rule_with_depth_floors(
            group_a,
            group_b.as_deref(),
            mode,
            tolerance,
            clearance,
            report_touch,
        );

        let n = result.records.len();
        let mut a = Vec::with_capacity(n);
        let mut b = Vec::with_capacity(n);
        let mut status = Vec::with_capacity(n);
        let mut distance = Vec::with_capacity(n);
        let mut distance_kind = Vec::with_capacity(n);
        let mut points = Vec::with_capacity(n * 3);
        let mut bounds = Vec::with_capacity(n * 6);

        for record in &result.records {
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
            // NaN marks "no floor" (every non-`Hard` record) across the FFI.
            depth_floor: depth_floors.iter().map(|f| f.unwrap_or(f64::NAN)).collect(),
            points,
            bounds,
        }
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
    /// Provenance of `distance`, one per record: `0` = measured on the meshes,
    /// `1` = estimated from the element AABBs. Mirrors `DistanceKind`.
    distance_kind: Vec<u8>,
    /// Per record: for a `hard` record, the f32 noise floor of `distance`
    /// along the direction it was measured (the classification floor);
    /// `NaN` for every other status (#5639).
    depth_floor: Vec<f64>,
    points: Vec<f64>,
    bounds: Vec<f64>,
}

// Getters copy each column straight from wasm memory into a fresh JS typed
// array (the same JS type a `Vec` return declares). Returning `self.x.clone()`
// copied it twice: once on the Rust heap, then again into JS (#14048).
#[wasm_bindgen]
impl ClashRunResult {
    #[wasm_bindgen(getter)]
    pub fn a(&self) -> js_sys::Uint32Array {
        js_sys::Uint32Array::from(self.a.as_slice())
    }

    #[wasm_bindgen(getter)]
    pub fn b(&self) -> js_sys::Uint32Array {
        js_sys::Uint32Array::from(self.b.as_slice())
    }

    #[wasm_bindgen(getter)]
    pub fn status(&self) -> js_sys::Uint8Array {
        js_sys::Uint8Array::from(self.status.as_slice())
    }

    #[wasm_bindgen(getter)]
    pub fn distance(&self) -> js_sys::Float64Array {
        js_sys::Float64Array::from(self.distance.as_slice())
    }

    #[wasm_bindgen(getter, js_name = distanceKind)]
    pub fn distance_kind(&self) -> js_sys::Uint8Array {
        js_sys::Uint8Array::from(self.distance_kind.as_slice())
    }

    #[wasm_bindgen(getter, js_name = depthFloor)]
    pub fn depth_floor(&self) -> js_sys::Float64Array {
        js_sys::Float64Array::from(self.depth_floor.as_slice())
    }

    #[wasm_bindgen(getter)]
    pub fn points(&self) -> js_sys::Float64Array {
        js_sys::Float64Array::from(self.points.as_slice())
    }

    #[wasm_bindgen(getter)]
    pub fn bounds(&self) -> js_sys::Float64Array {
        js_sys::Float64Array::from(self.bounds.as_slice())
    }
}

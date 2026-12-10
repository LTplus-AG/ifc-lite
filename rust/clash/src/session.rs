// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Public clash session: ingest element geometry, then run rules.
//!
//! The broad phase mirrors `packages/clash/src/engine-ts/broad.ts` (BVH over
//! group_a element AABBs, query each group_b element inflated by `margin`); the
//! narrow phase delegates to [`crate::narrow::test_pair`]. Records carry GLOBAL
//! element indices.

use std::cell::RefCell;
use std::rc::Rc;

use crate::aabb::Aabb;
use crate::bvh::Bvh;
use crate::narrow::{test_pair, ClashStatus, DistanceKind};
use crate::tri_mesh::{TriMesh, TriMeshScratch};

/// Tiny open-addressed `u64` pair dedup set (avoids `HashSet<(u32, u32)>` WASM bloat).
struct PairSet {
    slots: Vec<u64>,
    len: usize,
}

impl PairSet {
    fn new() -> Self {
        Self { slots: Vec::new(), len: 0 }
    }

    fn insert(&mut self, a: u32, b: u32) -> bool {
        let key = ((a as u64) << 32) | (b as u64);
        if self.len * 2 >= self.slots.len() {
            let new_cap = (self.slots.len() * 2).max(64);
            let mut next = vec![u64::MAX; new_cap];
            let mask = new_cap - 1;
            for &old in &self.slots {
                if old == u64::MAX { continue; }
                let mut idx = (old.wrapping_mul(0x9E37_79B9_7F4A_7C15) >> 32) as usize & mask;
                while next[idx] != u64::MAX { idx = (idx + 1) & mask; }
                next[idx] = old;
            }
            self.slots = next;
        }
        let mask = self.slots.len() - 1;
        let mut idx = (key.wrapping_mul(0x9E37_79B9_7F4A_7C15) >> 32) as usize & mask;
        loop {
            let cur = self.slots[idx];
            if cur == key { return false; }
            if cur == u64::MAX {
                self.slots[idx] = key;
                self.len += 1;
                return true;
            }
            idx = (idx + 1) & mask;
        }
    }
}

/// One classified clash between two elements (GLOBAL element indices).
pub struct ClashRecord {
    pub a: u32,
    pub b: u32,
    pub status: ClashStatus,
    pub distance: f64,
    /// Whether `distance` was measured on the meshes or estimated from the AABBs.
    pub distance_kind: DistanceKind,
    pub point: [f64; 3],
    /// `[minx, miny, minz, maxx, maxy, maxz]`.
    pub bounds: [f64; 6],
}

/// The records produced by a single rule run.
pub struct RuleResult {
    pub records: Vec<ClashRecord>,
}

/// Per-element arena slice.
struct Element {
    aabb: Aabb,
    pos_off: usize,
    pos_len: usize,
    idx_off: usize,
    idx_len: usize,
}

/// A clash session: stores flat `f32` arenas, element AABBs, and caches the
/// per-element triangle BVHs that the narrow phase needs.
pub struct ClashSession {
    positions: Rc<Vec<f32>>,
    indices: Rc<Vec<u32>>,
    elements: Vec<Element>,
    meshes: RefCell<Vec<Option<TriMesh>>>,
}

impl Default for ClashSession {
    fn default() -> Self {
        Self::new()
    }
}

impl ClashSession {
    pub fn new() -> Self {
        Self {
            positions: Rc::new(Vec::new()),
            indices: Rc::new(Vec::new()),
            elements: Vec::new(),
            meshes: RefCell::new(Vec::new()),
        }
    }

    /// Ingest `N` elements from flat arenas.
    ///
    /// - `positions`: concatenated per-element vertex coords (`x, y, z, ...`).
    /// - `pos_ranges`: 2 per element = `[float_offset, float_len]`.
    /// - `indices`: concatenated per-element LOCAL (0-based within that
    ///   element's vertices) triangle indices.
    /// - `idx_ranges`: 2 per element = `[idx_offset, idx_len]`.
    /// - `aabbs`: 6 per element = `[minx, miny, minz, maxx, maxy, maxz]`.
    ///
    /// Vertex/AABB coords are `f32`-sourced; they are stored and computed in
    /// `f64`.
    pub fn ingest(
        &mut self,
        positions: &[f32],
        pos_ranges: &[u32],
        indices: &[u32],
        idx_ranges: &[u32],
        aabbs: &[f32],
    ) {
        // Reset first, so a reused session does not accumulate stale elements.
        self.elements.clear();
        self.meshes.borrow_mut().clear();
        self.positions = Rc::new(positions.to_vec());
        self.indices = Rc::new(indices.to_vec());
        let n = pos_ranges.len() / 2;
        self.elements.reserve(n);
        for e in 0..n {
            let mut pos_off = 0usize;
            let mut pos_len = 0usize;
            let mut idx_off = 0usize;
            let mut idx_len = 0usize;
            let mut aabb = Aabb::new([0.0; 3], [0.0; 3]);

            let ranges_ok = e * 2 + 1 < idx_ranges.len() && e * 6 + 5 < aabbs.len();
            if ranges_ok {
                let po = pos_ranges[e * 2] as usize;
                let pl = pos_ranges[e * 2 + 1] as usize;
                let io = idx_ranges[e * 2] as usize;
                let il = idx_ranges[e * 2 + 1] as usize;
                if po.checked_add(pl).is_some_and(|end| end <= positions.len())
                    && io.checked_add(il).is_some_and(|end| end <= indices.len())
                {
                    pos_off = po;
                    pos_len = pl;
                    idx_off = io;
                    idx_len = il;
                    let ab = e * 6;
                    aabb = Aabb::new(
                        [aabbs[ab] as f64, aabbs[ab + 1] as f64, aabbs[ab + 2] as f64],
                        [aabbs[ab + 3] as f64, aabbs[ab + 4] as f64, aabbs[ab + 5] as f64],
                    );
                }
            }

            self.elements.push(Element { aabb, pos_off, pos_len, idx_off, idx_len });
        }
        self.meshes.borrow_mut().resize_with(n, || None);
    }

    /// Build (or reuse) the cached triangle mesh for global element `idx`.
    fn ensure_mesh(&self, meshes: &mut [Option<TriMesh>], idx: usize, scratch: &mut TriMeshScratch) {
        if meshes[idx].is_none() {
            let e = &self.elements[idx];
            meshes[idx] = Some(TriMesh::from_flat_f32(
                Rc::clone(&self.positions),
                e.pos_off,
                e.pos_len,
                Rc::clone(&self.indices),
                e.idx_off,
                e.idx_len,
                scratch,
            ));
        }
    }

    /// Run one rule.
    ///
    /// `group_a` / `group_b` are GLOBAL element indices. `group_b` is
    /// `None` for a self-clash within `group_a` (pairs with `i < j` by
    /// position in `group_a`), and `Some` for a two-sided rule. `Some(&[])`
    /// is a two-sided rule whose B side matched nothing, and yields no
    /// pairs -- it is NOT a self-clash (#5354).
    ///
    /// The distinction has to be carried in the type: encoding self-clash as
    /// an empty `group_b` made "the caller named a B side that matched
    /// nothing" and "the caller named no B side" the same call, so a rule
    /// filtered down to an empty B silently ran as A-vs-A.
    ///
    /// `mode`: `0` = hard, `1` = clearance. Records carry GLOBAL element
    /// indices.
    #[allow(clippy::too_many_arguments)]
    pub fn run_rule(
        &self,
        group_a: &[u32],
        group_b: Option<&[u32]>,
        mode: u8,
        tolerance: f64,
        clearance: f64,
        report_touch: bool,
    ) -> RuleResult {
        self.run_rule_with_depth_floors(group_a, group_b, mode, tolerance, clearance, report_touch)
            .0
    }

    /// [`Self::run_rule`], plus one entry per record: for a `Hard` record, the
    /// f32 noise floor of its `distance` along the direction that depth was
    /// measured — the depth at or below which the pair would have been
    /// `Touch` (the classification floor, #5405). `None` for every other
    /// status. A consumer deciding whether a reported clash is "really a
    /// contact" (#5639) applies this same floor instead of re-deriving a band
    /// from the record's coordinates. A separate method, not a
    /// `ClashRecord` field, so the public record type does not change shape.
    #[allow(clippy::too_many_arguments)]
    pub fn run_rule_with_depth_floors(
        &self,
        group_a: &[u32],
        group_b: Option<&[u32]>,
        mode: u8,
        tolerance: f64,
        clearance: f64,
        report_touch: bool,
    ) -> (RuleResult, Vec<Option<f64>>) {
        let is_clearance = mode == 1;
        let margin = tolerance.max(if is_clearance { clearance } else { 0.0 });

        let pairs = self.candidate_pairs(group_a, group_b, margin);

        let mut records = Vec::new();
        let mut depth_floors = Vec::new();
        let mut scratch = TriMeshScratch::default();
        let mut meshes = self.meshes.borrow_mut();
        for pair in pairs.chunks_exact(2) {
            let a_global = pair[0];
            let b_global = pair[1];
            let ai = a_global as usize;
            let bi = b_global as usize;
            self.ensure_mesh(&mut meshes, ai, &mut scratch);
            self.ensure_mesh(&mut meshes, bi, &mut scratch);
            let (Some(mesh_a), Some(mesh_b)) = (meshes[ai].as_ref(), meshes[bi].as_ref()) else {
                continue;
            };
            let result = test_pair(
                &self.elements[ai].aabb,
                mesh_a,
                &self.elements[bi].aabb,
                mesh_b,
                mode,
                tolerance,
                clearance,
                report_touch,
            );
            if let Some(r) = result {
                depth_floors.push(r.depth_floor);
                records.push(ClashRecord {
                    a: a_global,
                    b: b_global,
                    status: r.status,
                    distance: r.distance,
                    distance_kind: r.distance_kind,
                    point: r.point,
                    bounds: [
                        r.bounds.min[0],
                        r.bounds.min[1],
                        r.bounds.min[2],
                        r.bounds.max[0],
                        r.bounds.max[1],
                        r.bounds.max[2],
                    ],
                });
            }
        }

        (RuleResult { records }, depth_floors)
    }

    /// Broad-phase candidate global-index pairs.
    ///
    /// Builds a BVH over `group_a`'s element AABBs. For a two-sided rule
    /// (`Some`), each `group_b` element queries inflated by `margin`;
    /// duplicates are removed and identical element indices are skipped. For
    /// a self-clash (`None`) each `group_a` element queries the BVH, keeping
    /// pairs whose position in `group_a` satisfies `i < j`.
    fn candidate_pairs(
        &self,
        group_a_in: &[u32],
        group_b_in: Option<&[u32]>,
        margin: f64,
    ) -> Vec<u32> {
        // Defensively drop any out-of-range global indices at the public boundary.
        // The filter runs INSIDE the `Some` arm on purpose: filtering first and
        // then branching on emptiness would turn a two-sided rule whose B
        // indices are all out of range back into a self-clash, which is the
        // same conflation as #5354 by another route.
        let n = self.elements.len() as u32;
        let group_a: Vec<u32> = group_a_in.iter().copied().filter(|&g| g < n).collect();
        let group_b: Option<Vec<u32>> =
            group_b_in.map(|b| b.iter().copied().filter(|&g| g < n).collect());
        if group_a.is_empty() {
            return Vec::new();
        }

        // BVH item id is the POSITION in group_a, so query hits map back to the
        // group_a slot (and thus the global element index).
        let items: Vec<(u32, Aabb)> = group_a
            .iter()
            .enumerate()
            .map(|(i, &g)| (i as u32, self.elements[g as usize].aabb))
            .collect();
        let bvh = Bvh::build(&items);

        let mut pairs: Vec<u32> = Vec::new();
        let mut hits: Vec<u32> = Vec::new();

        if let Some(group_b) = group_b {
            let mut seen = PairSet::new();
            for &b_global in &group_b {
                let b_aabb = self.elements[b_global as usize].aabb;
                hits.clear();
                bvh.query_aabb_into(&b_aabb.inflate(margin), &mut hits);
                for &i in &hits {
                    let a_global = group_a[i as usize];
                    // Skip identical element index (same entity).
                    if a_global == b_global {
                        continue;
                    }
                    let (lo, hi) = if a_global < b_global { (a_global, b_global) } else { (b_global, a_global) };
                    if !seen.insert(lo, hi) {
                        continue;
                    }
                    pairs.push(a_global);
                    pairs.push(b_global);
                }
            }
        } else {
            for (i, &a_global) in group_a.iter().enumerate() {
                let a_aabb = self.elements[a_global as usize].aabb;
                hits.clear();
                bvh.query_aabb_into(&a_aabb.inflate(margin), &mut hits);
                for &j in &hits {
                    let j = j as usize;
                    if j <= i {
                        continue;
                    }
                    let b_global = group_a[j];
                    // Skip identical element index (same entity).
                    if a_global == b_global {
                        continue;
                    }
                    pairs.push(a_global);
                    pairs.push(b_global);
                }
            }
        }

        pairs
    }
}

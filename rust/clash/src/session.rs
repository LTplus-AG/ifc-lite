// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Public clash session: ingest element geometry into zero-clone `f32` arenas,
//! then run rules via [`BroadPhaseCursor`] and [`BvhLruCache`].

use std::cell::RefCell;
use std::rc::Rc;

use crate::broad_cursor::{read_aabb, BroadPhaseCursor};
use crate::bvh_cache::BvhLruCache;
use crate::narrow::{test_pair_with_scratch, ClashStatus, DistanceKind};
use crate::narrow_scan::PairScratch;
use crate::tri_mesh::{TriMesh, TriMeshScratch};

const DEFAULT_SESSION_BVH_CAP_BYTES: usize = 48 * 1024 * 1024;
const BROAD_PAGE_PAIRS: usize = 32_768;

/// One classified clash between two elements (GLOBAL element indices).
pub struct ClashRecord {
    pub a: u32,
    pub b: u32,
    pub status: ClashStatus,
    pub distance: f64,
    pub distance_kind: DistanceKind,
    pub point: [f64; 3],
    pub bounds: [f64; 6],
}

/// The records produced by a single rule run.
pub struct RuleResult {
    pub records: Vec<ClashRecord>,
}

struct SessionState {
    cache: BvhLruCache,
    scratch: TriMeshScratch,
}

/// A clash session: stores flat `f32` arenas + element AABBs and runs rules
/// with bounded BVH memory.
pub struct ClashSession {
    positions: Rc<Vec<f32>>,
    indices: Rc<Vec<u32>>,
    pos_ranges: Vec<u32>,
    idx_ranges: Vec<u32>,
    aabbs_flat: Vec<f64>,
    state: RefCell<SessionState>,
}

impl Default for ClashSession {
    fn default() -> Self { Self::new() }
}

impl ClashSession {
    pub fn new() -> Self {
        Self {
            positions: Rc::new(Vec::new()), indices: Rc::new(Vec::new()),
            pos_ranges: Vec::new(), idx_ranges: Vec::new(), aabbs_flat: Vec::new(),
            state: RefCell::new(SessionState {
                cache: BvhLruCache::new(DEFAULT_SESSION_BVH_CAP_BYTES),
                scratch: TriMeshScratch::default(),
            }),
        }
    }

    pub fn ingest(
        &mut self, positions: &[f32], pos_ranges: &[u32], indices: &[u32], idx_ranges: &[u32], aabbs: &[f32],
    ) {
        {
            let mut st = self.state.borrow_mut();
            st.cache = BvhLruCache::new(DEFAULT_SESSION_BVH_CAP_BYTES);
            st.scratch = TriMeshScratch::default();
        }
        let n = pos_ranges.len() / 2;
        self.positions = Rc::new(positions.to_vec());
        self.indices = Rc::new(indices.to_vec());
        self.pos_ranges = Vec::with_capacity(n * 2);
        self.idx_ranges = Vec::with_capacity(n * 2);
        self.aabbs_flat = Vec::with_capacity(n * 6);
        for (e, pr) in pos_ranges.chunks_exact(2).enumerate() {
            let (mut po, mut pl, mut io, mut il) = (0u32, 0u32, 0u32, 0u32);
            let mut ab = [0.0f64; 6];
            let idx_pair = e.checked_mul(2).and_then(|o| o.checked_add(2).and_then(|end| idx_ranges.get(o..end)));
            let ab_slice = e.checked_mul(6).and_then(|o| o.checked_add(6).and_then(|end| aabbs.get(o..end)));
            if let (Some(&[i0, i1]), Some(ab_s)) = (idx_pair, ab_slice) {
                let (p0, p1, i0u, i1u) = (pr[0] as usize, pr[1] as usize, i0 as usize, i1 as usize);
                if p0.checked_add(p1).is_some_and(|end| end <= positions.len())
                    && i0u.checked_add(i1u).is_some_and(|end| end <= indices.len())
                {
                    (po, pl, io, il) = (pr[0], pr[1], i0, i1);
                    for (dst, &src) in ab.iter_mut().zip(ab_s) { *dst = src as f64; }
                }
            }
            self.pos_ranges.extend_from_slice(&[po, pl]);
            self.idx_ranges.extend_from_slice(&[io, il]);
            self.aabbs_flat.extend_from_slice(&ab);
        }
    }

    fn ensure_cached(&self, state: &mut SessionState, id: u32, pin: u32) {
        if state.cache.touch(id) { return; }
        let s = (id as usize) * 2;
        let mesh = TriMesh::from_flat_f32(
            Rc::clone(&self.positions), self.pos_ranges[s] as usize, self.pos_ranges[s + 1] as usize,
            Rc::clone(&self.indices), self.idx_ranges[s] as usize, self.idx_ranges[s + 1] as usize,
            &mut state.scratch,
        );
        state.cache.insert(id, mesh, pin);
    }

    #[allow(clippy::too_many_arguments)]
    pub fn run_rule(
        &self, group_a: &[u32], group_b: Option<&[u32]>, mode: u8,
        tolerance: f64, clearance: f64, report_touch: bool,
    ) -> RuleResult {
        self.run_rule_with_depth_floors(group_a, group_b, mode, tolerance, clearance, report_touch).0
    }

    #[allow(clippy::too_many_arguments)]
    pub fn run_rule_with_depth_floors(
        &self, group_a: &[u32], group_b: Option<&[u32]>, mode: u8,
        tolerance: f64, clearance: f64, report_touch: bool,
    ) -> (RuleResult, Vec<Option<f64>>) {
        let margin = tolerance.max(if mode == 1 { clearance } else { 0.0 });
        let mut cursor = BroadPhaseCursor::new(&self.aabbs_flat, None, group_a, group_b, margin, usize::MAX);
        let mut records = Vec::new();
        let mut depth_floors = Vec::new();
        let mut scratch = PairScratch::default();
        let mut st = self.state.borrow_mut();
        while !cursor.is_done() {
            let page = cursor.next_page_packed(BROAD_PAGE_PAIRS);
            let state = &mut *st;
            for pair in page[4..].chunks_exact(2) {
                let (a_global, b_global) = (pair[0], pair[1]);
                self.ensure_cached(state, a_global, b_global);
                self.ensure_cached(state, b_global, a_global);
                let (mesh_a, mesh_b) = state.cache.get_pair(a_global, b_global);
                let aabb_a = read_aabb(&self.aabbs_flat, a_global as usize);
                let aabb_b = read_aabb(&self.aabbs_flat, b_global as usize);
                if let Some(r) = test_pair_with_scratch(
                    &aabb_a, mesh_a, &aabb_b, mesh_b, mode, tolerance, clearance, report_touch, &mut scratch,
                ) {
                    depth_floors.push(r.depth_floor);
                    records.push(ClashRecord {
                        a: a_global, b: b_global, status: r.status, distance: r.distance,
                        distance_kind: r.distance_kind, point: r.point,
                        bounds: [r.bounds.min[0], r.bounds.min[1], r.bounds.min[2], r.bounds.max[0], r.bounds.max[1], r.bounds.max[2]],
                    });
                }
                state.cache.count_shells(a_global, b_global);
            }
        }
        if st.scratch.tri_boxes.capacity() > 65_536 {
            st.scratch = TriMeshScratch::default();
        }
        (RuleResult { records }, depth_floors)
    }

    #[cfg(test)]
    pub(crate) fn retained_capacities(&self) -> (usize, usize, usize, usize, usize) {
        let st = self.state.borrow();
        (
            self.pos_ranges.capacity(),
            self.idx_ranges.capacity(),
            self.aabbs_flat.capacity(),
            st.scratch.tri_boxes.capacity(),
            st.scratch.bvh_indices.capacity(),
        )
    }
}

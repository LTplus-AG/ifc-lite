// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Public clash session: ingest element geometry into zero-clone `f32` arenas,
//! then run rules with paged broad phase (matching TS `broad.ts`), Belady
//! ref-counted BVH eviction, and a hard LRU BVH cache ceiling.

use std::cell::RefCell;
use std::rc::Rc;

use crate::aabb::Aabb;
use crate::broad_cursor::BroadPhaseCursor;
use crate::bvh_cache::BvhLruCache;
use crate::narrow::{test_pair, ClashStatus, DistanceKind};
use crate::tri_mesh::{TriMesh, TriMeshScratch};

const DEFAULT_SESSION_BVH_CAP_BYTES: usize = 48 * 1024 * 1024;
const BROAD_PAGE_PAIRS: usize = 32_768;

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

/// Full bounded rule outcome with exact candidate accounting.
pub struct BoundedRuleResult {
    pub records: Vec<ClashRecord>,
    pub depth_floors: Vec<Option<f64>>,
    pub candidates_processed: u32,
    pub candidates_dropped: u32,
}

#[derive(Clone, Copy)]
struct ElementMeta {
    aabb: Aabb,
    pos_off: usize,
    pos_len: usize,
    idx_off: usize,
    idx_len: usize,
    object_id: u32,
}

struct SessionState {
    cache: BvhLruCache,
    scratch: TriMeshScratch,
}

/// A clash session: stores flat `f32` arenas + element AABBs and runs rules
/// with bounded BVH memory and TS-identical broad/narrow semantics.
pub struct ClashSession {
    positions: Rc<Vec<f32>>,
    indices: Rc<Vec<u32>>,
    elements: Vec<ElementMeta>,
    aabbs_flat: Vec<f64>,
    object_ids: Vec<u32>,
    state: RefCell<SessionState>,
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
            aabbs_flat: Vec::new(),
            object_ids: Vec::new(),
            state: RefCell::new(SessionState {
                cache: BvhLruCache::new(DEFAULT_SESSION_BVH_CAP_BYTES),
                scratch: TriMeshScratch::default(),
            }),
        }
    }

    pub fn set_max_bvh_bytes(&self, max_bytes: usize) {
        self.state.borrow_mut().cache.set_max_bytes(max_bytes);
    }

    /// Ingest `N` elements from flat `f32` arenas (existing public ABI).
    pub fn ingest(
        &mut self,
        positions: &[f32],
        pos_ranges: &[u32],
        indices: &[u32],
        idx_ranges: &[u32],
        aabbs: &[f32],
    ) {
        let aabbs_f64: Vec<f64> = aabbs.iter().map(|&v| v as f64).collect();
        self.ingest_owned(positions.to_vec(), pos_ranges, indices.to_vec(), idx_ranges, &aabbs_f64, None);
    }

    /// Ingest `N` elements with full-precision `f64` AABBs and optional dense
    /// `object_ids` (matching TS `sameClashObject` across split sub-prims).
    pub fn ingest_owned(
        &mut self,
        positions: Vec<f32>,
        pos_ranges: &[u32],
        indices: Vec<u32>,
        idx_ranges: &[u32],
        aabbs_f64: &[f64],
        object_ids: Option<&[u32]>,
    ) {
        self.state.borrow_mut().cache.clear();
        self.elements.clear();
        self.aabbs_flat.clear();
        self.object_ids.clear();

        let pos_len_total = positions.len();
        let idx_len_total = indices.len();
        self.positions = Rc::new(positions);
        self.indices = Rc::new(indices);

        let n = pos_ranges.len() / 2;
        self.elements.reserve(n);
        self.aabbs_flat.reserve(n * 6);
        self.object_ids.reserve(n);

        for e in 0..n {
            let mut meta = ElementMeta {
                aabb: Aabb::new([0.0; 3], [0.0; 3]),
                pos_off: 0,
                pos_len: 0,
                idx_off: 0,
                idx_len: 0,
                object_id: match object_ids {
                    Some(ids) if e < ids.len() => ids[e],
                    _ => e as u32,
                },
            };
            if e * 2 + 1 < idx_ranges.len() && e * 6 + 5 < aabbs_f64.len() {
                let po = pos_ranges[e * 2] as usize;
                let pl = pos_ranges[e * 2 + 1] as usize;
                let io = idx_ranges[e * 2] as usize;
                let il = idx_ranges[e * 2 + 1] as usize;
                if po.checked_add(pl).is_some_and(|end| end <= pos_len_total)
                    && io.checked_add(il).is_some_and(|end| end <= idx_len_total)
                {
                    let ab = e * 6;
                    meta.pos_off = po;
                    meta.pos_len = pl;
                    meta.idx_off = io;
                    meta.idx_len = il;
                    meta.aabb = Aabb::new(
                        [aabbs_f64[ab], aabbs_f64[ab + 1], aabbs_f64[ab + 2]],
                        [aabbs_f64[ab + 3], aabbs_f64[ab + 4], aabbs_f64[ab + 5]],
                    );
                }
            }
            self.aabbs_flat.extend_from_slice(&meta.aabb.min);
            self.aabbs_flat.extend_from_slice(&meta.aabb.max);
            self.object_ids.push(meta.object_id);
            self.elements.push(meta);
        }
    }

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
        let bounded = self.run_rule_internal(
            group_a,
            group_b,
            mode,
            tolerance,
            clearance,
            report_touch,
            usize::MAX,
            true,
        );
        (RuleResult { records: bounded.records }, bounded.depth_floors)
    }

    /// Run one rule with paged broad phase, exact TS candidate stream ordering,
    /// `max_pairs` cap, exact `candidates_processed`/`candidates_dropped`, and
    /// bounded LRU BVH caching.
    #[allow(clippy::too_many_arguments)]
    pub fn run_rule_bounded(
        &self,
        group_a: &[u32],
        group_b: Option<&[u32]>,
        mode: u8,
        tolerance: f64,
        clearance: f64,
        report_touch: bool,
        max_pairs: usize,
    ) -> BoundedRuleResult {
        self.run_rule_internal(
            group_a,
            group_b,
            mode,
            tolerance,
            clearance,
            report_touch,
            max_pairs,
            false,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn run_rule_internal(
        &self,
        group_a: &[u32],
        group_b: Option<&[u32]>,
        mode: u8,
        tolerance: f64,
        clearance: f64,
        report_touch: bool,
        max_pairs: usize,
        dedup_cross: bool,
    ) -> BoundedRuleResult {
        let is_clearance = mode == 1;
        let margin = tolerance.max(if is_clearance { clearance } else { 0.0 });

        let mut cursor = BroadPhaseCursor::new(
            &self.aabbs_flat,
            Some(&self.object_ids),
            group_a,
            group_b,
            margin,
            max_pairs,
            dedup_cross,
        );

        let mut records = Vec::new();
        let mut depth_floors = Vec::new();
        let mut candidates_processed: u32 = 0;
        let mut candidates_dropped: u32 = 0;

        let mut st = self.state.borrow_mut();
        while !cursor.is_done() {
            let page = cursor.next_page(BROAD_PAGE_PAIRS);
            candidates_processed = candidates_processed.saturating_add(page.accepted);
            candidates_dropped = candidates_dropped.saturating_add(page.dropped);

            let pair_n = page.pairs.len() / 2;
            let state = &mut *st;
            for k in 0..pair_n {
                let a_global = page.pairs[k * 2];
                let b_global = page.pairs[k * 2 + 1];
                let aabb_a = self.elements[a_global as usize].aabb;
                let aabb_b = self.elements[b_global as usize].aabb;
                let positions = &self.positions;
                let indices = &self.indices;
                let elements = &self.elements;
                if !state.cache.touch(a_global) {
                    let meta = elements[a_global as usize];
                    let mesh = TriMesh::from_flat_f32(
                        Rc::clone(positions), meta.pos_off, meta.pos_len,
                        Rc::clone(indices), meta.idx_off, meta.idx_len,
                        &mut state.scratch,
                    );
                    state.cache.insert(a_global, mesh, Some(b_global));
                }
                if !state.cache.touch(b_global) {
                    let meta = elements[b_global as usize];
                    let mesh = TriMesh::from_flat_f32(
                        Rc::clone(positions), meta.pos_off, meta.pos_len,
                        Rc::clone(indices), meta.idx_off, meta.idx_len,
                        &mut state.scratch,
                    );
                    state.cache.insert(b_global, mesh, Some(a_global));
                }
                let (mesh_a, mesh_b) = state.cache.get_pair(a_global, b_global);
                let result = test_pair(&aabb_a, mesh_a, &aabb_b, mesh_b, mode, tolerance, clearance, report_touch);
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
                            r.bounds.min[0], r.bounds.min[1], r.bounds.min[2],
                            r.bounds.max[0], r.bounds.max[1], r.bounds.max[2],
                        ],
                    });
                }
            }
        }

        BoundedRuleResult {
            records,
            depth_floors,
            candidates_processed,
            candidates_dropped,
        }
    }
}

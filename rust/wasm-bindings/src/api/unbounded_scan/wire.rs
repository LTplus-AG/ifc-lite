// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Columnar chunk output buffer and shared non-inlined collection helpers
//! for [`super::UnboundedStreamScanner`].

use rustc_hash::FxHashMap;

#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn map_get(m: &FxHashMap<u32, u32>, k: u32) -> Option<u32> { m.get(&k).copied() }

#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn map_put(m: &mut FxHashMap<u32, u32>, k: u32, v: u32) { m.insert(k, v); }

#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn map_clear(m: &mut FxHashMap<u32, u32>) { m.clear(); }

#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn map_keys_ge(m: &FxHashMap<u32, u32>, min_val: u32, out: &mut Vec<u32>) {
    for (&k, &v) in m {
        if v >= min_val { push_u32(out, k); }
    }
}

#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn push_u32(v: &mut Vec<u32>, x: u32) { v.push(x); }

#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn extend_u32(v: &mut Vec<u32>, s: &[u32]) { v.extend_from_slice(s); }

#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn extend_f64(v: &mut Vec<f64>, s: &[f64]) { v.extend_from_slice(s); }

#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn empty_vecs(n: usize) -> Vec<Vec<u32>> {
    let mut out = Vec::with_capacity(n);
    for _ in 0..n { out.push(Vec::new()); }
    out
}

#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn sort_u32(v: &mut [u32]) { v.sort_unstable(); }

pub const M_SHARED_PLACE: usize = 0;
pub const M_POINT_SPANS: usize = 1;
pub const M_DIR_SPANS: usize = 2;
pub const M_AXES: usize = 3;
pub const M_PLACEMENTS: usize = 4;
pub const M_PROD_SHAPES: usize = 5;
pub const M_SHAPE_REPS: usize = 6;
pub const M_DRAWABLE_ITEMS: usize = 7;
pub const M_CONTAIN: usize = 8;
pub const M_OMITTED_SHARED: usize = 9;
pub const M_PENDING_PLACE: usize = 10;
pub const M_NON_DRAWABLE: usize = 11;
// Values in M_NON_DRAWABLE, separate from the full u32 map ID space.
pub const UNSUPPORTED_ITEM: u32 = 1;
pub const MEMBER_FACE: u32 = 2;
pub const M_EVICTED_NON_DRAWABLE: usize = 12;
// The previous generation of M_NON_DRAWABLE, then both generations of the
// skipped-body topology (faces, loops, bounds, shells, point lists). A B-rep
// writes millions of those, so they get their own budget and cannot evict a
// body's own direct items. Each value is MEMBER_FACE or UNSUPPORTED_ITEM.
pub const M_NON_DRAWABLE_OLD: usize = 13;
pub const M_SKIPPED_ITEMS: usize = 14;
pub const M_SKIPPED_ITEMS_OLD: usize = 15;
// Previous generation of M_DRAWABLE_ITEMS so bodies just before a chunk
// boundary survive past 16,384 entries (#15083).
pub const M_DRAWABLE_ITEMS_OLD: usize = 16;
// Face set -> its point list, and point list -> its row in `PointLists`, each
// with the generation before.
pub const M_FACE_SETS: usize = 17;
pub const M_FACE_SETS_OLD: usize = 18;
pub const M_POINT_LISTS: usize = 19;
pub const M_POINT_LISTS_OLD: usize = 20;
pub const MAP_COUNT: usize = 21;

pub const V_SHARED_PARENTS: usize = 0;
pub const V_POINT_PAIRS: usize = 1;
pub const V_DIR_PAIRS: usize = 2;
pub const V_AXIS_QUADS: usize = 3;
pub const V_PLACE_PAIRS: usize = 4;
pub const V_PROD_SHAPE_REPS: usize = 5;
pub const V_PROD_SHAPE_PAIRS: usize = 6;
pub const V_SHAPE_REP_ITEMS: usize = 7;
pub const V_SHAPE_REP_PAIRS: usize = 8;
pub const V_PRODUCTS: usize = 9;
// Flags in the final word of each pending product, never exported.
pub const PRODUCT_MEMBER: u32 = 2;
pub const V_SCRATCH_REFS: usize = 10;
pub const V_REL_TARGETS: usize = 11;
pub const V_REL_RELATING: usize = 12;
pub const V_CONTAIN_IDS: usize = 13;
pub const V_CLIPPED_STRINGS: usize = 14;
pub const VEC_COUNT: usize = 15;

pub const COL_BLOCK_MIN_IDS: usize = 0;
#[cfg(test)]
pub const COL_BLOCK_MAX_IDS: usize = 1;
#[cfg(test)]
pub const COL_BLOCK_START_LO: usize = 2;
#[cfg(test)]
pub const COL_BLOCK_START_HI: usize = 3;
#[cfg(test)]
pub const COL_BLOCK_LENS: usize = 4;
pub const COL_GUID_HASH_LO: usize = 5;
#[cfg(test)]
pub const COL_GUID_IDS: usize = 7;
pub const COL_PROP_KEYS: usize = 8;
#[cfg(test)]
pub const COL_PROP_VALS: usize = 9;
pub const COL_TYPE_KEYS: usize = 10;
pub const COL_VOID_KEYS: usize = 12;
#[cfg(test)]
pub const COL_VOID_VALS: usize = 13;
pub const COL_STYLE_KEYS: usize = 14;
#[cfg(test)]
pub const COL_STYLE_VALS: usize = 15;
pub const COL_MAT_KEYS: usize = 16;
pub const COL_REP_MAP_IDS: usize = 18;
pub const COL_PROJECT_IDS: usize = 19;
pub const COL_UNIT_ASSIGN_IDS: usize = 20;
pub const COL_PROD_IDS: usize = 21;
#[cfg(test)]
pub const COL_PROD_UNRESOLVED_PARENT: usize = 23;
#[cfg(test)]
pub const COL_PROD_REP_MAP_IDS: usize = 24;
pub const COL_SHARED_PLACE_IDS: usize = 28;
pub const COL_SPATIAL_NODE_IDS: usize = 30;
pub const COL_AGG_PARENTS: usize = 31;
#[cfg(test)]
pub const COL_AGG_CHILDREN: usize = 32;
pub const COL_SPATIAL_CONTAIN_IDS: usize = 33;
#[cfg(test)]
pub const COL_SPATIAL_CONTAIN_COUNTS: usize = 34;
pub const U32_COL_COUNT: usize = 35;

pub const U32_KEYS_PIPE: &str = "blockMinIds|blockMaxIds|blockStartLo|blockStartHi|blockLens|guidHashLo|guidHashHi|guidIds|propKeys|propVals|typeKeys|typeVals|voidKeys|voidVals|styleKeys|styleVals|matKeys|matVals|repMapIds|projectIds|unitAssignIds|prodIds|prodRgba8|prodUnresolvedParent|prodRepMapIds|prodStartLo|prodStartHi|prodLens|sharedPlaceIds|sharedPlaceParents|spatialNodeIds|aggParents|aggChildren|spatialContainIds|spatialContainCounts";

pub struct ChunkOutput {
    pub entity_count: u32,
    pub oversized_id_count: u32,
    pub truncated_record_count: u32,
    pub truncated_eof: bool,
    pub u32s: Vec<Vec<u32>>,
    pub prod_world_xyz: Vec<f32>,
    pub prod_points: Vec<f32>,
    pub pending_points: Vec<f64>,
    pub shared_place_mats: Vec<f64>,
    pub spatial_node_kinds: Vec<u8>,
    pub spatial_node_elevations: Vec<f64>,
    pub spatial_node_names: Vec<String>,
}

impl Default for ChunkOutput {
    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    fn default() -> Self {
        Self {
            entity_count: 0,
            oversized_id_count: 0,
            truncated_record_count: 0,
            truncated_eof: false,
            u32s: empty_vecs(U32_COL_COUNT),
            prod_world_xyz: Vec::new(),
            prod_points: Vec::new(),
            pending_points: Vec::new(),
            shared_place_mats: Vec::new(),
            spatial_node_kinds: Vec::new(),
            spatial_node_elevations: Vec::new(),
            spatial_node_names: Vec::new(),
        }
    }
}

impl ChunkOutput {
    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn push(&mut self, col: usize, val: u32) {
        if let Some(c) = self.u32s.get_mut(col) { push_u32(c, val); }
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn push_cols(&mut self, start_col: usize, vals: &[u32]) {
        for (i, &val) in vals.iter().enumerate() {
            self.push(start_col + i, val);
        }
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn push_bounded_pair(&mut self, col: usize, cap: usize, a: u32, b: u32) -> bool {
        if self.u32s.get(col).map_or(0, Vec::len) >= cap { return false; }
        self.push_cols(col, &[a, b]);
        true
    }

    /// Preserve type and material edges even if inverse style records have exhausted their own budget.
    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn push_association_edges(
        &mut self, column: usize, targets: &[u32], relating: u32, relation: u32, cap: usize,
    ) -> bool {
        let mut complete = true;
        for &id in targets {
            if !self.push_bounded_pair(column, cap, id, relating) { return false; }
            complete &= self.push_bounded_pair(COL_STYLE_KEYS, cap, id, relation);
        }
        complete
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn push_product(&mut self, xyz: [f32; 3], points: [f32; 9], cols: [u32; 7]) {
        self.prod_world_xyz.extend_from_slice(&xyz);
        self.prod_points.extend_from_slice(&points);
        self.push_cols(COL_PROD_IDS, &cols);
    }

    #[cfg(test)]
    pub fn col(&self, col: usize) -> &[u32] {
        &self.u32s[col]
    }
}

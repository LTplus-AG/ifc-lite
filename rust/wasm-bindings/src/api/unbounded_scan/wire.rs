// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Columnar chunk output buffer for [`super::UnboundedStreamScanner`].

pub const COL_BLOCK_MIN_IDS: usize = 0;
pub const COL_BLOCK_MAX_IDS: usize = 1;
pub const COL_BLOCK_START_LO: usize = 2;
pub const COL_BLOCK_START_HI: usize = 3;
pub const COL_BLOCK_LENS: usize = 4;
pub const COL_GUID_HASH_LO: usize = 5;
pub const COL_GUID_HASH_HI: usize = 6;
pub const COL_GUID_IDS: usize = 7;
pub const COL_PROP_KEYS: usize = 8;
pub const COL_PROP_VALS: usize = 9;
pub const COL_TYPE_KEYS: usize = 10;
pub const COL_TYPE_VALS: usize = 11;
pub const COL_VOID_KEYS: usize = 12;
pub const COL_VOID_VALS: usize = 13;
pub const COL_STYLE_KEYS: usize = 14;
pub const COL_STYLE_VALS: usize = 15;
pub const COL_MAT_KEYS: usize = 16;
pub const COL_MAT_VALS: usize = 17;
pub const COL_REP_MAP_IDS: usize = 18;
pub const COL_PROJECT_IDS: usize = 19;
pub const COL_UNIT_ASSIGN_IDS: usize = 20;
pub const COL_PROD_IDS: usize = 21;
pub const COL_PROD_RGBA8: usize = 22;
pub const COL_PROD_UNRESOLVED_PARENT: usize = 23;
pub const COL_PROD_REP_MAP_IDS: usize = 24;
pub const COL_PROD_START_LO: usize = 25;
pub const COL_PROD_START_HI: usize = 26;
pub const COL_PROD_LENS: usize = 27;
pub const COL_SHARED_PLACE_IDS: usize = 28;
pub const COL_SHARED_PLACE_PARENTS: usize = 29;
pub const COL_SPATIAL_NODE_IDS: usize = 30;
pub const COL_AGG_PARENTS: usize = 31;
pub const COL_AGG_CHILDREN: usize = 32;
pub const COL_SPATIAL_CONTAIN_IDS: usize = 33;
pub const COL_SPATIAL_CONTAIN_COUNTS: usize = 34;
pub const U32_COL_COUNT: usize = 35;

pub const U32_KEYS: [&str; U32_COL_COUNT] = [
    "blockMinIds", "blockMaxIds", "blockStartLo", "blockStartHi", "blockLens",
    "guidHashLo", "guidHashHi", "guidIds",
    "propKeys", "propVals", "typeKeys", "typeVals", "voidKeys", "voidVals",
    "styleKeys", "styleVals", "matKeys", "matVals",
    "repMapIds", "projectIds", "unitAssignIds",
    "prodIds", "prodRgba8", "prodUnresolvedParent", "prodRepMapIds",
    "prodStartLo", "prodStartHi", "prodLens",
    "sharedPlaceIds", "sharedPlaceParents",
    "spatialNodeIds", "aggParents", "aggChildren",
    "spatialContainIds", "spatialContainCounts",
];

pub struct ChunkOutput {
    pub entity_count: u32,
    pub oversized_id_count: u32,
    pub truncated_record_count: u32,
    pub truncated_eof: bool,
    pub u32s: [Vec<u32>; U32_COL_COUNT],
    pub prod_world_xyz: Vec<f32>,
    pub shared_place_mats: Vec<f64>,
    pub spatial_node_kinds: Vec<u8>,
    pub spatial_node_elevations: Vec<f64>,
    pub spatial_node_names: Vec<String>,
}

impl Default for ChunkOutput {
    fn default() -> Self {
        Self {
            entity_count: 0,
            oversized_id_count: 0,
            truncated_record_count: 0,
            truncated_eof: false,
            u32s: [const { Vec::new() }; U32_COL_COUNT],
            prod_world_xyz: Vec::new(),
            shared_place_mats: Vec::new(),
            spatial_node_kinds: Vec::new(),
            spatial_node_elevations: Vec::new(),
            spatial_node_names: Vec::new(),
        }
    }
}

impl Drop for ChunkOutput {
        #[inline(never)]
    fn drop(&mut self) {}
}

impl ChunkOutput {
        #[inline(never)]
    pub(super) fn push(&mut self, col: usize, val: u32) {
        self.u32s[col].push(val);
    }

    #[cfg(test)]
    pub fn col(&self, col: usize) -> &[u32] {
        &self.u32s[col]
    }
}

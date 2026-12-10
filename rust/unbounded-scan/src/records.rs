// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Record dispatch, relationship edge extraction, and chunk-local placement
//! resolution for [`super::unbounded_scan::UnboundedStreamScanner`].

use crate::{
    UnboundedStreamScannerCore, BLOCK_TARGET_BYTES, MAX_PLACEMENT_HOPS, MAX_REL_TARGETS,
    MAX_SHARED_PLACEMENTS, MAX_SPATIAL_NAME_BYTES, MAX_SPATIAL_NODES, M_AXES, M_DIR_SPANS,
    M_MAPPED_ITEMS, M_PLACEMENTS, M_POINT_SPANS, M_PROD_SHAPES, M_SHAPE_REPS, M_SHARED_PLACE,
    PROD_STRIDE, V_AXIS_TRIPLES, V_CONTAIN_COUNTS, V_CONTAIN_IDS, V_DIR_PAIRS, V_PLACE_PAIRS,
    V_POINT_PAIRS, V_PRODUCTS, V_PROD_SHAPE_PAIRS, V_PROD_SHAPE_REPS, V_REL_TARGETS,
    V_SCRATCH_REFS, V_SHAPE_REP_ITEMS, V_SHAPE_REP_PAIRS, V_SHARED_PARENTS, V_SPATIAL_PLACE_IDS,
};
use crate::parse::{
    build_axis2_affine, compose_affine, default_rgba8_for_type, extract_guid_hash64,
    is_ifc_root_type, parse_f64_at, parse_ref_at, parse_ref_list_at, parse_step_string_at,
    parse_vec3_body, rel_kind, spatial_node_kind, IDENTITY_AFFINE, REL_AGGREGATES, REL_CONTAINED,
    REL_INDEXED_MAP, REL_MATERIALS, REL_PROPS, REL_STYLED_ITEM, REL_TYPES, REL_VOIDS,
    SPATIAL_PROJECT, SPATIAL_STOREY,
};
use crate::wire::*;
use ifc_lite_core::is_geometry_job;
use rustc_hash::FxHashMap;

impl UnboundedStreamScannerCore {
    #[inline(never)]
    fn put_pair(&mut self, map: usize, vec: usize, id: u32, a: u32, b: u32) {
        let slot = (self.vecs[vec].len() / 2) as u32;
        self.vecs[vec].push(a);
        self.vecs[vec].push(b);
        self.maps[map].insert(id, slot);
    }

    #[inline(never)]
    fn get_pair(&self, map: usize, vec: usize, id: u32) -> Option<(u32, u32)> {
        let slot = (*self.maps[map].get(&id)? as usize) * 2;
        Some((self.vecs[vec][slot], self.vecs[vec][slot + 1]))
    }

    #[inline(never)]
    pub(super) fn insert_shared_placement(&mut self, id: u32, parent: u32, mat: &[f64]) -> bool {
        if let Some(&slot) = self.maps[M_SHARED_PLACE].get(&id) {
            let idx = slot as usize;
            self.vecs[V_SHARED_PARENTS][idx] = parent;
            self.shared_place_mats[idx * 12..idx * 12 + 12].copy_from_slice(mat);
            return false;
        }
        let slot = self.vecs[V_SHARED_PARENTS].len() as u32;
        self.vecs[V_SHARED_PARENTS].push(parent);
        self.shared_place_mats.extend_from_slice(mat);
        self.maps[M_SHARED_PLACE].insert(id, slot);
        true
    }

    #[inline(never)]
    fn get_shared_placement(&self, id: u32) -> Option<(u32, [f64; 12])> {
        let slot = *self.maps[M_SHARED_PLACE].get(&id)? as usize;
        let mut m = [0.0f64; 12];
        m.copy_from_slice(&self.shared_place_mats[slot * 12..slot * 12 + 12]);
        Some((self.vecs[V_SHARED_PARENTS][slot], m))
    }

    #[inline(never)]
    pub(super) fn reset_rel_stream(&mut self) {
        self.rel_depth = 1; self.rel_slot = 0; self.rel_in_ref = false;
        self.rel_cur_id = 0; self.rel_cur_digits = 0; self.rel_elem_count = 0;
        self.rel_single_id = 0; self.rel_truncated = false;
        self.vecs[V_REL_TARGETS].clear();
    }

    #[inline(never)]
    pub(super) fn feed_rel_stream_slice(&mut self, s: &[u8], out: &mut ChunkOutput) {
        for &b in s {
            if self.rel_in_ref {
                if b.is_ascii_digit() {
                    if self.rel_cur_digits < 12 {
                        self.rel_cur_id = self.rel_cur_id.saturating_mul(10).saturating_add(u64::from(b - b'0'));
                    }
                    self.rel_cur_digits = self.rel_cur_digits.saturating_add(1);
                    continue;
                }
                self.flush_rel_ref(out);
            }
            if b == b'(' { self.rel_depth = self.rel_depth.saturating_add(1); }
            else if b == b')' { self.rel_depth = self.rel_depth.saturating_sub(1); }
            else if b == b',' && self.rel_depth == 1 { self.rel_slot = self.rel_slot.saturating_add(1); }
            else if b == b'#' { self.rel_in_ref = true; self.rel_cur_id = 0; self.rel_cur_digits = 0; }
        }
    }

    #[inline(never)]
    pub(super) fn flush_rel_ref(&mut self, out: &mut ChunkOutput) {
        if !self.rel_in_ref { return; }
        self.rel_in_ref = false;
        if self.rel_cur_digits == 0 || self.rel_cur_digits > 10 { return; }
        let Ok(ref_id) = u32::try_from(self.rel_cur_id) else { return; };
        if ref_id == 0 { return; }
        match (self.rec_stream_rel, self.rel_slot) {
            (REL_CONTAINED, 4) => { self.rel_elem_count = self.rel_elem_count.saturating_add(1); }
            (REL_CONTAINED, 5) if self.rel_depth == 1 => { self.rel_single_id = ref_id; }
            (REL_AGGREGATES, 4) if self.rel_depth == 1 => { self.rel_single_id = ref_id; }
            (REL_AGGREGATES, 5) => {
                if self.rel_single_id != 0 {
                    out.push(COL_AGG_PARENTS, self.rel_single_id);
                    out.push(COL_AGG_CHILDREN, ref_id);
                }
            }
            (REL_PROPS | REL_TYPES | REL_MATERIALS, 4) => {
                if self.vecs[V_REL_TARGETS].len() < MAX_REL_TARGETS { self.vecs[V_REL_TARGETS].push(ref_id); }
                else { self.rel_truncated = true; }
            }
            (REL_PROPS | REL_TYPES | REL_MATERIALS, 5) if self.rel_depth == 1 => { self.rel_single_id = ref_id; }
            _ => {}
        }
    }

    #[inline(never)]
    pub(super) fn flush_cur_block(&mut self, out: &mut ChunkOutput) {
        if !self.cur_block_active { return; }
        out.push(COL_BLOCK_MIN_IDS, self.cur_block_min_id);
        out.push(COL_BLOCK_MAX_IDS, self.cur_block_max_id);
        out.push(COL_BLOCK_START_LO, self.cur_block_start as u32);
        out.push(COL_BLOCK_START_HI, (self.cur_block_start >> 32) as u32);
        let blen = (self.cur_block_end.saturating_sub(self.cur_block_start)).min(u64::from(u32::MAX)) as u32;
        out.push(COL_BLOCK_LENS, blen);
        self.cur_block_active = false;
    }

    #[inline(never)]
    pub(super) fn finish_record(&mut self, end_abs: u64, out: &mut ChunkOutput) {
        self.rec_active = false;
        let rec_bytes = end_abs.saturating_sub(self.rec_start);
        let rec_len = rec_bytes.min(u64::from(u32::MAX)) as u32;
        out.entity_count += 1;
        if self.rec_id_overflow || self.rec_id == 0 || self.rec_id > u64::from(u32::MAX) {
            out.oversized_id_count += 1; return;
        }
        if self.rec_body_truncated || self.rel_truncated || rec_bytes > u64::from(u32::MAX) {
            out.truncated_record_count += 1;
        }
        let id = self.rec_id as u32;

        // Monotonic-run block splitting: flush cleanly on any ID decrease, when
        // an oversized (>256 KiB) record needs its own block, or at >= 256 KiB span.
        if self.cur_block_active && (id <= self.cur_block_max_id || rec_bytes > BLOCK_TARGET_BYTES) {
            self.flush_cur_block(out);
        }
        if !self.cur_block_active {
            self.cur_block_active = true; self.cur_block_min_id = id;
            self.cur_block_max_id = id; self.cur_block_start = self.rec_start;
            self.cur_block_end = end_abs;
        } else {
            self.cur_block_max_id = id; self.cur_block_end = end_abs;
        }
        if self.cur_block_end.saturating_sub(self.cur_block_start) >= BLOCK_TARGET_BYTES {
            self.flush_cur_block(out);
        }
        if self.rec_body.is_empty() && self.rec_stream_rel == 0 { return; }

        let upper = std::str::from_utf8(&self.rec_type.0[..self.rec_type_len]).unwrap_or("");
        let body = self.rec_body.as_slice();
        if is_ifc_root_type(upper) {
            if let Some(h) = extract_guid_hash64(body) {
                out.push(COL_GUID_HASH_LO, h as u32);
                out.push(COL_GUID_HASH_HI, (h >> 32) as u32);
                out.push(COL_GUID_IDS, id);
            }
        }
        if self.rec_stream_rel != 0 { self.emit_streamed_rel(out); return; }
        match upper {
            "IFCCARTESIANPOINT" => {
                let s = self.point_slab.len() as u32;
                self.point_slab.extend_from_slice(body);
                let e = self.point_slab.len() as u32;
                self.put_pair(M_POINT_SPANS, V_POINT_PAIRS, id, s, e);
                return;
            }
            "IFCDIRECTION" => {
                let s = self.dir_slab.len() as u32;
                self.dir_slab.extend_from_slice(body);
                let e = self.dir_slab.len() as u32;
                self.put_pair(M_DIR_SPANS, V_DIR_PAIRS, id, s, e);
                return;
            }
            "IFCAXIS2PLACEMENT3D" => {
                let slot = (self.vecs[V_AXIS_TRIPLES].len() / 3) as u32;
                let a = parse_ref_at(body, 0).unwrap_or(0);
                let b = parse_ref_at(body, 1).unwrap_or(0);
                let c = parse_ref_at(body, 2).unwrap_or(0);
                self.vecs[V_AXIS_TRIPLES].extend_from_slice(&[a, b, c]);
                self.maps[M_AXES].insert(id, slot);
                return;
            }
            "IFCLOCALPLACEMENT" => {
                let parent = parse_ref_at(body, 0).unwrap_or(0);
                let rel = parse_ref_at(body, 1).unwrap_or(0);
                self.put_pair(M_PLACEMENTS, V_PLACE_PAIRS, id, parent, rel);
                if parent == 0 { self.vecs[V_SPATIAL_PLACE_IDS].push(id); }
                return;
            }
            "IFCREPRESENTATIONMAP" => { out.push(COL_REP_MAP_IDS, id); return; }
            "IFCMAPPEDITEM" => { if let Some(rm) = parse_ref_at(body, 0) { self.maps[M_MAPPED_ITEMS].insert(id, rm); } return; }
            "IFCSHAPEREPRESENTATION" => { self.capture_ref_list(id, 3, 64, M_SHAPE_REPS, V_SHAPE_REP_PAIRS, V_SHAPE_REP_ITEMS); return; }
            "IFCPRODUCTDEFINITIONSHAPE" => { self.capture_ref_list(id, 2, 32, M_PROD_SHAPES, V_PROD_SHAPE_PAIRS, V_PROD_SHAPE_REPS); return; }
            "IFCUNITASSIGNMENT" => { out.push(COL_UNIT_ASSIGN_IDS, id); return; }
            _ => {}
        }
        let rk = rel_kind(upper);
        if rk != 0 { extract_small_rel_edges(rk, id, body, out); return; }
        let sk = spatial_node_kind(upper);
        if sk != 0 {
            if sk == SPATIAL_PROJECT { out.push(COL_PROJECT_IDS, id); }
            else if let Some(place_id) = parse_ref_at(body, 5) { self.vecs[V_SPATIAL_PLACE_IDS].push(place_id); }
            if self.spatial_nodes_emitted < MAX_SPATIAL_NODES {
                self.spatial_nodes_emitted += 1;
                let long_slot = if sk == SPATIAL_PROJECT { 5 } else { 7 };
                let mut name = parse_step_string_at(body, 2)
                    .filter(|s| !s.is_empty())
                    .or_else(|| parse_step_string_at(body, long_slot))
                    .unwrap_or_default();
                if self.spatial_name_bytes_emitted.saturating_add(name.len()) > MAX_SPATIAL_NAME_BYTES {
                    name.clear();
                } else {
                    self.spatial_name_bytes_emitted += name.len();
                }
                let elevation = if sk == SPATIAL_STOREY { parse_f64_at(body, 9).unwrap_or(f64::NAN) } else { f64::NAN };
                out.push(COL_SPATIAL_NODE_IDS, id);
                out.spatial_node_kinds.push(sk);
                out.spatial_node_elevations.push(elevation);
                out.spatial_node_names.push(name);
            }
            if sk == SPATIAL_PROJECT { return; }
        }
        if upper != "IFCOPENINGELEMENT" && is_geometry_job(upper, body) {
            if let Some(rep_id) = parse_ref_at(body, 6) {
                let place_id = parse_ref_at(body, 5).unwrap_or(0);
                self.vecs[V_PRODUCTS].extend_from_slice(&[
                    id, default_rgba8_for_type(upper), place_id,
                    rep_id, self.rec_start as u32, (self.rec_start >> 32) as u32, rec_len,
                ]);
            }
        }
    }

    #[inline(never)]
    fn capture_ref_list(&mut self, id: u32, slot: usize, limit: usize, map: usize, pairs: usize, items: usize) {
        let mut refs = std::mem::take(&mut self.vecs[V_SCRATCH_REFS]);
        parse_ref_list_at(&self.rec_body, slot, &mut refs);
        let take = refs.len().min(limit);
        if take > 0 {
            let s = self.vecs[items].len() as u32;
            self.vecs[items].extend_from_slice(&refs[..take]);
            let e = self.vecs[items].len() as u32;
            self.put_pair(map, pairs, id, s, e);
        }
        self.vecs[V_SCRATCH_REFS] = refs;
    }

    #[inline(never)]
    fn emit_streamed_rel(&mut self, out: &mut ChunkOutput) {
        let single = self.rel_single_id;
        match self.rec_stream_rel {
            REL_CONTAINED if self.rel_elem_count > 0 && single > 0 => {
                match self.vecs[V_CONTAIN_IDS].binary_search(&single) {
                    Ok(i) => { self.vecs[V_CONTAIN_COUNTS][i] = self.vecs[V_CONTAIN_COUNTS][i].saturating_add(self.rel_elem_count); }
                    Err(i) => {
                        self.vecs[V_CONTAIN_IDS].insert(i, single);
                        self.vecs[V_CONTAIN_COUNTS].insert(i, self.rel_elem_count);
                    }
                }
            }
            REL_PROPS | REL_TYPES | REL_MATERIALS if single > 0 => {
                let (kc, vc) = match self.rec_stream_rel {
                    REL_PROPS => (COL_PROP_KEYS, COL_PROP_VALS),
                    REL_TYPES => (COL_TYPE_KEYS, COL_TYPE_VALS),
                    _ => (COL_MAT_KEYS, COL_MAT_VALS),
                };
                for &t in &self.vecs[V_REL_TARGETS] { out.push(kc, t); out.push(vc, single); }
            }
            _ => {}
        }
        self.vecs[V_REL_TARGETS].clear();
        if self.vecs[V_REL_TARGETS].capacity() > 16_384 { self.vecs[V_REL_TARGETS].shrink_to(4096); }
    }

    #[inline(never)]
    fn parse_slab_vec3(&self, map: usize, pairs: usize, slab: &[u8], id: u32) -> Option<[f64; 3]> {
        let (s, e) = self.get_pair(map, pairs, id)?;
        parse_vec3_body(&slab[s as usize..e as usize])
    }

    #[inline(never)]
    fn local_affine_for_axis(&self, axis_id: u32) -> Option<[f64; 12]> {
        if axis_id == 0 { return None; }
        let slot = (*self.maps[M_AXES].get(&axis_id)? as usize) * 3;
        let (pt_id, ax_id, rd_id) = (
            self.vecs[V_AXIS_TRIPLES][slot],
            self.vecs[V_AXIS_TRIPLES][slot + 1],
            self.vecs[V_AXIS_TRIPLES][slot + 2],
        );
        if pt_id == 0 { return None; }
        let origin = self.parse_slab_vec3(M_POINT_SPANS, V_POINT_PAIRS, &self.point_slab, pt_id)?;
        let axis = if ax_id == 0 { None } else { Some(self.parse_slab_vec3(M_DIR_SPANS, V_DIR_PAIRS, &self.dir_slab, ax_id)?) };
        let ref_dir = if rd_id == 0 { None } else { Some(self.parse_slab_vec3(M_DIR_SPANS, V_DIR_PAIRS, &self.dir_slab, rd_id)?) };
        Some(build_axis2_affine(origin, axis, ref_dir))
    }

    #[inline(never)]
    fn resolve_rep_map_id(&self, prod_rep_id: u32) -> u32 {
        let Some((rs, re)) = self.get_pair(M_PROD_SHAPES, V_PROD_SHAPE_PAIRS, prod_rep_id) else { return 0; };
        for &sr in &self.vecs[V_PROD_SHAPE_REPS][rs as usize..re as usize] {
            if let Some((is, ie)) = self.get_pair(M_SHAPE_REPS, V_SHAPE_REP_PAIRS, sr) {
                for &item in &self.vecs[V_SHAPE_REP_ITEMS][is as usize..ie as usize] {
                    if let Some(&rm) = self.maps[M_MAPPED_ITEMS].get(&item) { return rm; }
                }
            }
        }
        0
    }

    #[inline(never)]
    fn step_placement(&self, cur: u32) -> Option<(u32, [f64; 12])> {
        if let Some((parent, axis_id)) = self.get_pair(M_PLACEMENTS, V_PLACE_PAIRS, cur) {
            if parent != cur {
                if let Some(m) = self.local_affine_for_axis(axis_id) { return Some((parent, m)); }
            }
        }
        self.get_shared_placement(cur).filter(|&(p, _)| p != cur)
    }

    #[inline(never)]
    pub(super) fn resolve_chunk_products(&mut self, out: &mut ChunkOutput) {
        let mut parent_counts: FxHashMap<u32, u32> = FxHashMap::default();
        for &slot in self.maps[M_PLACEMENTS].values() {
            let parent = self.vecs[V_PLACE_PAIRS][(slot as usize) * 2];
            if parent != 0 { *parent_counts.entry(parent).or_insert(0) += 1; }
        }
        let mut promote: Vec<u32> = self.vecs[V_SPATIAL_PLACE_IDS].clone();
        for (&pid, &cnt) in &parent_counts {
            if cnt >= 2 && self.maps[M_PLACEMENTS].contains_key(&pid) { promote.push(pid); }
        }
        for pid in promote {
            if self.maps[M_SHARED_PLACE].len() >= MAX_SHARED_PLACEMENTS { break; }
            if let Some((parent, axis_id)) = self.get_pair(M_PLACEMENTS, V_PLACE_PAIRS, pid) {
                if let Some(mat) = self.local_affine_for_axis(axis_id) {
                    if self.insert_shared_placement(pid, parent, &mat) {
                        out.push(COL_SHARED_PLACE_IDS, pid);
                        out.push(COL_SHARED_PLACE_PARENTS, parent);
                        out.shared_place_mats.extend_from_slice(&mat);
                    }
                }
            }
        }
        for p in self.vecs[V_PRODUCTS].chunks_exact(PROD_STRIDE) {
            let (mut cur, mut acc, mut unresolved) = (p[2], IDENTITY_AFFINE, 0u32);
            for _ in 0..MAX_PLACEMENT_HOPS {
                if cur == 0 { break; }
                let Some((parent, mat)) = self.step_placement(cur) else { unresolved = cur; break; };
                acc = compose_affine(&mat, &acc);
                cur = parent;
            }
            if unresolved == 0 && cur != 0 { unresolved = cur; }
            let rep_map_id = self.resolve_rep_map_id(p[3]);
            out.prod_world_xyz.extend_from_slice(&[acc[3] as f32, acc[7] as f32, acc[11] as f32]);
            for (c, v) in [
                (COL_PROD_IDS, p[0]), (COL_PROD_RGBA8, p[1]),
                (COL_PROD_UNRESOLVED_PARENT, unresolved), (COL_PROD_REP_MAP_IDS, rep_map_id),
                (COL_PROD_START_LO, p[4]), (COL_PROD_START_HI, p[5]), (COL_PROD_LENS, p[6]),
            ] { out.push(c, v); }
        }
    }

    #[inline(never)]
    pub(super) fn flush_spatial_contains(&mut self, out: &mut ChunkOutput) {
        out.u32s[COL_SPATIAL_CONTAIN_IDS].extend_from_slice(&self.vecs[V_CONTAIN_IDS]);
        out.u32s[COL_SPATIAL_CONTAIN_COUNTS].extend_from_slice(&self.vecs[V_CONTAIN_COUNTS]);
    }
}

#[inline(never)]
fn extract_small_rel_edges(rk: u8, id: u32, body: &[u8], out: &mut ChunkOutput) {
    match rk {
        REL_VOIDS => if let (Some(h), Some(o)) = (parse_ref_at(body, 4), parse_ref_at(body, 5)) {
            out.push(COL_VOID_KEYS, h); out.push(COL_VOID_VALS, o);
        },
        REL_STYLED_ITEM | REL_INDEXED_MAP => if let Some(t) = parse_ref_at(body, 0) {
            out.push(COL_STYLE_KEYS, t); out.push(COL_STYLE_VALS, id);
        },
        _ => {}
    }
}

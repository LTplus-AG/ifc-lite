// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Record dispatch, monotonic block splitting, and streamed relationship edge
//! extraction for [`super::UnboundedStreamScanner`].

use super::core::{
    UnboundedStreamScannerCore, BLOCK_TARGET_BYTES, MAX_AGGREGATE_EDGES, MAX_REL_RELATING,
    MAX_REL_TARGETS, MAX_SPATIAL_NAME_BYTES, MAX_SPATIAL_NODES, M_CONTAIN, M_DIR_SPANS,
    M_MAPPED_ITEMS, M_POINT_SPANS, M_PROD_SHAPES, M_SHAPE_REPS, V_CONTAIN_IDS, V_DIR_PAIRS,
    V_POINT_PAIRS, V_PRODUCTS, V_PROD_SHAPE_PAIRS, V_PROD_SHAPE_REPS, V_REL_RELATING,
    V_REL_TARGETS, V_SCRATCH_REFS, V_SHAPE_REP_ITEMS, V_SHAPE_REP_PAIRS, V_SPATIAL_PLACE_IDS,
};
use super::parse::{
    default_rgba8_for_type, extract_guid_hash64, parse_f64_at, parse_opt_ref_at, parse_ref_at,
    parse_ref_list_at, parse_step_string_at, rel_kind, spatial_node_kind, RefAttr, REL_AGGREGATES,
    REL_CONTAINED, REL_INDEXED_MAP, REL_INDEXED_TEXTURE_MAP, REL_MATERIALS, REL_PROPS,
    REL_STYLED_ITEM, REL_TYPES, REL_VOIDS, SPATIAL_PROJECT, SPATIAL_STOREY,
};
use super::placement::is_body_shape_rep;
use super::wire::*;
use ifc_lite_core::{is_geometry_job, IfcType};

impl UnboundedStreamScannerCore {
        #[inline(never)]
    pub(super) fn put_pair(&mut self, map: usize, vec: usize, id: u32, a: u32, b: u32) {
        if let Some(&slot) = self.maps[map].get(&id) {
            let base = (slot as usize) * 2;
            self.vecs[vec][base] = a;
            self.vecs[vec][base + 1] = b;
            return;
        }
        let slot = (self.vecs[vec].len() / 2) as u32;
        self.vecs[vec].push(a);
        self.vecs[vec].push(b);
        self.maps[map].insert(id, slot);
    }

        #[inline(never)]
    pub(super) fn get_pair(&self, map: usize, vec: usize, id: u32) -> Option<(u32, u32)> {
        let slot = (*self.maps[map].get(&id)? as usize) * 2;
        Some((self.vecs[vec][slot], self.vecs[vec][slot + 1]))
    }

        #[inline(never)]
    pub(super) fn reset_rel_stream(&mut self) {
        self.rel_depth = 1; self.rel_slot = 0; self.rel_in_ref = false;
        self.rel_cur_id = 0; self.rel_cur_digits = 0; self.rel_elem_count = 0;
        self.rel_single_id = 0; self.rel_truncated = false;
        self.vecs[V_REL_TARGETS].clear();
        self.vecs[V_REL_RELATING].clear();
    }

        #[inline(never)]
    pub(super) fn feed_rel_stream_slice(&mut self, s: &[u8]) {
        for &b in s {
            if self.rel_in_ref {
                if b.is_ascii_digit() {
                    if self.rel_cur_digits < 12 {
                        self.rel_cur_id = self.rel_cur_id.saturating_mul(10).saturating_add(u64::from(b - b'0'));
                    }
                    self.rel_cur_digits = self.rel_cur_digits.saturating_add(1);
                    continue;
                }
                self.flush_rel_ref();
            }
            if b == b'(' { self.rel_depth = self.rel_depth.saturating_add(1); }
            else if b == b')' { self.rel_depth = self.rel_depth.saturating_sub(1); }
            else if b == b',' && self.rel_depth == 1 { self.rel_slot = self.rel_slot.saturating_add(1); }
            else if b == b'#' { self.rel_in_ref = true; self.rel_cur_id = 0; self.rel_cur_digits = 0; }
        }
    }

        #[inline(never)]
    pub(super) fn flush_rel_ref(&mut self) {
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
                let room = MAX_AGGREGATE_EDGES.saturating_sub(self.agg_edges_emitted);
                if self.vecs[V_REL_TARGETS].len() < room { self.vecs[V_REL_TARGETS].push(ref_id); }
                else { self.rel_truncated = true; }
            }
            (REL_PROPS | REL_TYPES | REL_MATERIALS, 4) => {
                if self.vecs[V_REL_TARGETS].len() < MAX_REL_TARGETS { self.vecs[V_REL_TARGETS].push(ref_id); }
                else { self.rel_truncated = true; }
            }
            (REL_PROPS, 5) if self.rel_depth == 1 || self.rel_depth == 3 => {
                if self.vecs[V_REL_RELATING].len() < MAX_REL_RELATING { self.vecs[V_REL_RELATING].push(ref_id); }
                else { self.rel_truncated = true; }
            }
            (REL_TYPES | REL_MATERIALS, 5) if self.rel_depth == 1 => { self.rel_single_id = ref_id; }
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
        let record_truncated = self.rec_body_truncated || self.rel_truncated || rec_bytes > u64::from(u32::MAX);
        if record_truncated {
            out.truncated_record_count += 1;
        }
        let id = self.rec_id as u32;

        // Monotonic-run block splitting: flush cleanly on any ID decrease, an oversized
        // (>256 KiB) record, or a combined span > u32::MAX (e.g. >4 GiB comment gap).
        if self.cur_block_active
            && (id <= self.cur_block_max_id
                || rec_bytes > BLOCK_TARGET_BYTES
                || end_abs.saturating_sub(self.cur_block_start) > u64::from(u32::MAX))
        {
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

        let body = self.rec_body.as_slice();
        if self.rec_ifc_type.is_subtype_of(IfcType::IfcRoot) {
            if let Some(h) = extract_guid_hash64(body) {
                out.push(COL_GUID_HASH_LO, h as u32);
                out.push(COL_GUID_HASH_HI, (h >> 32) as u32);
                out.push(COL_GUID_IDS, id);
            }
        }
        if self.rec_stream_rel != 0 { self.emit_streamed_rel(out); return; }
        match &self.rec_ifc_type {
            IfcType::IfcCartesianPoint => {
                let s = self.point_slab.len() as u32;
                self.point_slab.extend_from_slice(body);
                self.put_pair(M_POINT_SPANS, V_POINT_PAIRS, id, s, self.point_slab.len() as u32);
                return;
            }
            IfcType::IfcDirection => {
                let s = self.dir_slab.len() as u32;
                self.dir_slab.extend_from_slice(body);
                self.put_pair(M_DIR_SPANS, V_DIR_PAIRS, id, s, self.dir_slab.len() as u32);
                return;
            }
            IfcType::IfcAxis2Placement3D => { self.capture_axis(id, false); return; }
            IfcType::IfcAxis2Placement2D => { self.capture_axis(id, true); return; }
            IfcType::IfcLocalPlacement => { self.capture_local_placement(id); return; }
            IfcType::IfcRepresentationMap => { out.push(COL_REP_MAP_IDS, id); return; }
            IfcType::IfcMappedItem => { if let Some(rm) = parse_ref_at(body, 0) { self.maps[M_MAPPED_ITEMS].insert(id, rm); } return; }
            IfcType::IfcShapeRepresentation => {
                if is_body_shape_rep(body)
                    && self.capture_ref_list(id, 3, 64, M_SHAPE_REPS, V_SHAPE_REP_PAIRS, V_SHAPE_REP_ITEMS)
                    && !record_truncated
                {
                    out.truncated_record_count += 1;
                }
                return;
            }
            IfcType::IfcProductDefinitionShape => {
                if self.capture_ref_list(id, 2, 32, M_PROD_SHAPES, V_PROD_SHAPE_PAIRS, V_PROD_SHAPE_REPS)
                    && !record_truncated
                {
                    out.truncated_record_count += 1;
                }
                return;
            }
            IfcType::IfcUnitAssignment => { out.push(COL_UNIT_ASSIGN_IDS, id); return; }
            _ => {}
        }
        let rk = rel_kind(&self.rec_ifc_type);
        if rk != 0 { extract_small_rel_edges(rk, id, body, out); return; }
        let sk = spatial_node_kind(&self.rec_ifc_type);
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
                    if !record_truncated { out.truncated_record_count += 1; }
                } else {
                    self.spatial_name_bytes_emitted += name.len();
                }
                let elevation = if sk == SPATIAL_STOREY { parse_f64_at(body, 9).unwrap_or(f64::NAN) } else { f64::NAN };
                out.push(COL_SPATIAL_NODE_IDS, id);
                out.spatial_node_kinds.push(sk);
                out.spatial_node_elevations.push(elevation);
                out.spatial_node_names.push(name);
            } else if !record_truncated {
                out.truncated_record_count += 1;
            }
            if sk == SPATIAL_PROJECT { return; }
        }
        let upper = std::str::from_utf8(&self.rec_type.0[..self.rec_type_len]).unwrap_or("");
        if self.rec_ifc_type != IfcType::IfcOpeningElement && is_geometry_job(upper, body) {
            if let Some(rep_id) = parse_ref_at(body, 6) {
                let (place_id, refused) = match parse_opt_ref_at(body, 5) {
                    RefAttr::Valid(p) => (p, 0u32),
                    RefAttr::Absent => (0u32, 0u32),
                    RefAttr::Refused => (0u32, 1u32),
                };
                self.vecs[V_PRODUCTS].extend_from_slice(&[
                    id, default_rgba8_for_type(&self.rec_ifc_type), place_id, rep_id,
                    self.rec_start as u32, (self.rec_start >> 32) as u32, rec_len, refused,
                ]);
            }
        }
    }

        #[inline(never)]
    fn capture_ref_list(&mut self, id: u32, slot: usize, limit: usize, map: usize, pairs: usize, items: usize) -> bool {
        let mut refs = std::mem::take(&mut self.vecs[V_SCRATCH_REFS]);
        parse_ref_list_at(&self.rec_body, slot, &mut refs);
        let truncated = refs.len() > limit;
        let take = refs.len().min(limit);
        if take > 0 {
            let s = self.vecs[items].len() as u32;
            self.vecs[items].extend_from_slice(&refs[..take]);
            self.put_pair(map, pairs, id, s, self.vecs[items].len() as u32);
        }
        self.vecs[V_SCRATCH_REFS] = refs;
        truncated
    }

        #[inline(never)]
    fn emit_streamed_rel(&mut self, out: &mut ChunkOutput) {
        let single = self.rel_single_id;
        match self.rec_stream_rel {
            REL_CONTAINED if self.rel_elem_count > 0 && single > 0 => {
                self.inc_contain(single, self.rel_elem_count);
            }
            REL_AGGREGATES if single > 0 => {
                let room = MAX_AGGREGATE_EDGES.saturating_sub(self.agg_edges_emitted);
                let take = self.vecs[V_REL_TARGETS].len().min(room);
                for &child in &self.vecs[V_REL_TARGETS][..take] {
                    out.push(COL_AGG_PARENTS, single);
                    out.push(COL_AGG_CHILDREN, child);
                }
                self.agg_edges_emitted += take;
            }
            REL_PROPS => {
                let mut emitted = 0usize;
                'outer: for &r in &self.vecs[V_REL_RELATING] {
                    for &t in &self.vecs[V_REL_TARGETS] {
                        if emitted >= MAX_REL_TARGETS {
                            if !self.rel_truncated { out.truncated_record_count += 1; }
                            break 'outer;
                        }
                        out.push(COL_PROP_KEYS, t);
                        out.push(COL_PROP_VALS, r);
                        emitted += 1;
                    }
                }
            }
            REL_TYPES | REL_MATERIALS if single > 0 => {
                let (kc, vc) = if self.rec_stream_rel == REL_TYPES {
                    (COL_TYPE_KEYS, COL_TYPE_VALS)
                } else {
                    (COL_MAT_KEYS, COL_MAT_VALS)
                };
                for &t in &self.vecs[V_REL_TARGETS] { out.push(kc, t); out.push(vc, single); }
            }
            _ => {}
        }
        self.vecs[V_REL_TARGETS].clear();
        self.vecs[V_REL_RELATING].clear();
        if self.vecs[V_REL_TARGETS].capacity() > 16_384 { self.vecs[V_REL_TARGETS].shrink_to(4096); }
    }

        #[inline(never)]
    pub(super) fn inc_contain(&mut self, key: u32, delta: u32) {
        let entry = self.maps[M_CONTAIN].entry(key).or_insert(0);
        *entry = entry.saturating_add(delta);
    }

    #[inline(never)]
    pub(super) fn flush_spatial_contains(&mut self, out: &mut ChunkOutput) {
        if self.maps[M_CONTAIN].is_empty() { return; }
        self.vecs[V_CONTAIN_IDS].clear();
        for &k in self.maps[M_CONTAIN].keys() { self.vecs[V_CONTAIN_IDS].push(k); }
        self.vecs[V_CONTAIN_IDS].sort_unstable();
        for &sid in &self.vecs[V_CONTAIN_IDS] {
            if let Some(&cnt) = self.maps[M_CONTAIN].get(&sid) {
                out.push(COL_SPATIAL_CONTAIN_IDS, sid);
                out.push(COL_SPATIAL_CONTAIN_COUNTS, cnt);
            }
        }
        self.maps[M_CONTAIN].clear();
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
        REL_INDEXED_TEXTURE_MAP => if let Some(t) = parse_ref_at(body, 1) {
            out.push(COL_STYLE_KEYS, t); out.push(COL_STYLE_VALS, id);
        },
        _ => {}
    }
}

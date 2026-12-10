// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Record dispatch, monotonic block splitting, and streamed relationship edge
//! extraction for [`super::UnboundedStreamScanner`].

use super::core::{
    UnboundedStreamScannerCore, BLOCK_TARGET_BYTES, MAX_AGGREGATE_EDGES, MAX_REL_RELATING,
    MAX_REL_TARGETS, MAX_SPATIAL_NAME_BYTES, MAX_SPATIAL_NODES,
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
        if let Some(slot) = self.m_get(map, id) {
            let base = (slot as usize) * 2;
            if let Some(dst) = self.vm(vec).get_mut(base..base + 2) {
                dst.copy_from_slice(&[a, b]);
            }
            return;
        }
        let slot = (self.v(vec).len() / 2) as u32;
        self.v_extend(vec, &[a, b]);
        self.m_put(map, id, slot);
    }

    #[inline(never)]
    pub(super) fn get_pair(&self, map: usize, vec: usize, id: u32) -> Option<(u32, u32)> {
        let slot = (self.m_get(map, id)? as usize) * 2;
        let &[a, b] = self.v(vec).get(slot..slot + 2)? else { return None; };
        Some((a, b))
    }

    #[inline(never)]
    pub(super) fn reset_rel_stream(&mut self) {
        self.rel_depth = 1; self.rel_slot = 0; self.rel_in_ref = false;
        self.rel_cur_id = 0; self.rel_cur_digits = 0; self.rel_elem_count = 0;
        self.rel_single_id = 0; self.rel_truncated = false;
        self.v_clear(V_REL_TARGETS);
        self.v_clear(V_REL_RELATING);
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
    fn push_rel_bounded(&mut self, vec: usize, cap: usize, id: u32) {
        if self.v(vec).len() < cap { self.v_push(vec, id); } else { self.rel_truncated = true; }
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
                self.push_rel_bounded(V_REL_TARGETS, room, ref_id);
            }
            (REL_PROPS | REL_TYPES | REL_MATERIALS, 4) => {
                self.push_rel_bounded(V_REL_TARGETS, MAX_REL_TARGETS, ref_id);
            }
            (REL_PROPS, 5) if self.rel_depth == 1 || self.rel_depth == 3 => {
                self.push_rel_bounded(V_REL_RELATING, MAX_REL_RELATING, ref_id);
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
            IfcType::IfcMappedItem => { if let Some(rm) = parse_ref_at(body, 0) { self.m_put(M_MAPPED_ITEMS, id, rm); } return; }
            IfcType::IfcShapeRepresentation => {
                if is_body_shape_rep(body) {
                    self.capture_ref_list(id, 3, 64, M_SHAPE_REPS, V_SHAPE_REP_PAIRS, V_SHAPE_REP_ITEMS, record_truncated, out);
                }
                return;
            }
            IfcType::IfcProductDefinitionShape => {
                self.capture_ref_list(id, 2, 32, M_PROD_SHAPES, V_PROD_SHAPE_PAIRS, V_PROD_SHAPE_REPS, record_truncated, out);
                return;
            }
            IfcType::IfcUnitAssignment => { out.push(COL_UNIT_ASSIGN_IDS, id); return; }
            _ => {}
        }
        let rk = rel_kind(&self.rec_ifc_type);
        if rk != 0 { extract_small_rel_edges(rk, id, body, out); return; }
        let sk = spatial_node_kind(&self.rec_ifc_type);
        if sk != 0 {
            self.emit_spatial_node(sk, id, record_truncated, out);
            if sk == SPATIAL_PROJECT { return; }
        }
        let body = self.rec_body.as_slice();
        let upper = std::str::from_utf8(&self.rec_type.0[..self.rec_type_len]).unwrap_or("");
        if self.rec_ifc_type != IfcType::IfcOpeningElement && is_geometry_job(upper, body) {
            if let Some(rep_id) = parse_ref_at(body, 6) {
                let (place_id, refused) = match parse_opt_ref_at(body, 5) {
                    RefAttr::Valid(p) => (p, 0u32),
                    RefAttr::Absent => (0u32, 0u32),
                    RefAttr::Refused => (0u32, 1u32),
                };
                let ty = std::mem::replace(&mut self.rec_ifc_type, IfcType::IfcCartesianPoint);
                self.v_extend(V_PRODUCTS, &[
                    id, default_rgba8_for_type(ty), place_id, rep_id,
                    self.rec_start as u32, (self.rec_start >> 32) as u32, rec_len, refused,
                ]);
            }
        }
    }

    #[inline(never)]
    fn emit_spatial_node(&mut self, sk: u8, id: u32, record_truncated: bool, out: &mut ChunkOutput) {
        if sk == SPATIAL_PROJECT { out.push(COL_PROJECT_IDS, id); }
        else if let Some(place_id) = parse_ref_at(&self.rec_body, 5) { self.v_push(V_SPATIAL_PLACE_IDS, place_id); }
        if self.spatial_nodes_emitted >= MAX_SPATIAL_NODES {
            if !record_truncated { out.truncated_record_count += 1; }
            return;
        }
        self.spatial_nodes_emitted += 1;
        let body = self.rec_body.as_slice();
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
    }

    #[inline(never)]
    #[allow(clippy::too_many_arguments)]
    fn capture_ref_list(
        &mut self,
        id: u32,
        slot: usize,
        limit: usize,
        map: usize,
        pairs: usize,
        items: usize,
        record_truncated: bool,
        out: &mut ChunkOutput,
    ) {
        let mut refs = std::mem::take(self.vm(V_SCRATCH_REFS));
        parse_ref_list_at(&self.rec_body, slot, &mut refs);
        if refs.len() > limit && !record_truncated {
            out.truncated_record_count += 1;
        }
        let take = refs.len().min(limit);
        if take > 0 {
            let s = self.v(items).len() as u32;
            self.v_extend(items, &refs[..take]);
            self.put_pair(map, pairs, id, s, self.v(items).len() as u32);
        }
        *self.vm(V_SCRATCH_REFS) = refs;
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
                let take = self.v(V_REL_TARGETS).len().min(room);
                for &child in &self.v(V_REL_TARGETS)[..take] {
                    out.push(COL_AGG_PARENTS, single);
                    out.push(COL_AGG_CHILDREN, child);
                }
                self.agg_edges_emitted += take;
            }
            REL_PROPS => {
                let mut emitted = 0usize;
                'outer: for &r in self.v(V_REL_RELATING) {
                    for &t in self.v(V_REL_TARGETS) {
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
                for &t in self.v(V_REL_TARGETS) { out.push(kc, t); out.push(vc, single); }
            }
            _ => {}
        }
        self.v_clear(V_REL_TARGETS);
        self.v_clear(V_REL_RELATING);
        if self.vm(V_REL_TARGETS).capacity() > 16_384 { self.vm(V_REL_TARGETS).shrink_to(4096); }
    }

    #[inline(never)]
    pub(super) fn inc_contain(&mut self, key: u32, delta: u32) {
        let next = self.m_get(M_CONTAIN, key).unwrap_or(0).saturating_add(delta);
        self.m_put(M_CONTAIN, key, next);
    }

    #[inline(never)]
    pub(super) fn flush_spatial_contains(&mut self, out: &mut ChunkOutput) {
        if self.m(M_CONTAIN).is_empty() { return; }
        self.v_clear(V_CONTAIN_IDS);
        let mut ids = std::mem::take(self.vm(V_CONTAIN_IDS));
        map_keys_ge(self.m(M_CONTAIN), 1, &mut ids);
        sort_u32(&mut ids);
        for &sid in &ids {
            if let Some(cnt) = self.m_get(M_CONTAIN, sid) {
                out.push(COL_SPATIAL_CONTAIN_IDS, sid);
                out.push(COL_SPATIAL_CONTAIN_COUNTS, cnt);
            }
        }
        *self.vm(V_CONTAIN_IDS) = ids;
        self.m_clear(M_CONTAIN);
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

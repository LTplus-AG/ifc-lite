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
    default_rgba8_for_type, extract_guid_hash64, parse_f64_at, parse_opt_ref_at,
    parse_step_string_at, RefAttr, K_AXIS2D, K_AXIS3D, K_CONTEXT, K_DIR,
    K_FACE_SET, K_LOCAL_PLACE, K_MAPPED_ITEM, K_OPENING, K_POINT, K_POINT_LIST, K_PROD_SHAPE, K_REP_MAP, K_SHAPE_REP,
    K_SKIP_BODY, K_SPATIAL_FIRST, K_SPATIAL_LAST, K_UNIT_ASSIGN, REL_AGGREGATES, REL_CONTAINED, REL_INDEXED_MAP,
    REL_INDEXED_TEXTURE_MAP, REL_MATERIALS, REL_MATERIAL_DEF, REL_PROPS, REL_STYLED_ITEM, REL_TYPES, REL_VOIDS,
    SPATIAL_PROJECT, SPATIAL_STOREY,
};
use super::representation::{body_shape_rep_role, is_drawable_rep_item, RepresentationList};
use super::wire::*;
use ifc_lite_core::{geometry_flags_by_name, slot, IfcType};

impl UnboundedStreamScannerCore {
    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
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

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn get_pair(&self, map: usize, vec: usize, id: u32) -> Option<(u32, u32)> {
        let slot = (self.m_get(map, id)? as usize) * 2;
        let &[a, b] = self.v(vec).get(slot..slot + 2)? else { return None; };
        Some((a, b))
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn reset_rel_stream(&mut self) {
        self.rel_depth = 1; self.rel_slot = 0; self.rel_in_ref = false;
        self.rel_cur_id = 0;
        self.rel_elem_count = 0; self.rel_single_id = 0; self.rel_truncated = false;
        self.v_clear(V_REL_TARGETS);
        self.v_clear(V_REL_RELATING);
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn feed_rel_stream_slice(&mut self, s: &[u8]) {
        for &b in s {
            if self.rel_in_ref {
                if b.is_ascii_digit() {
                    if self.rel_cur_id <= 0xFFFF_FFFF { self.rel_cur_id = self.rel_cur_id * 10 + u64::from(b - b'0'); }
                    continue;
                }
                self.flush_rel_ref();
            }
            if b == b'(' { self.rel_depth = self.rel_depth.saturating_add(1); }
            else if b == b')' { self.rel_depth = self.rel_depth.saturating_sub(1); }
            else if b == b',' && self.rel_depth == 1 { self.rel_slot = self.rel_slot.saturating_add(1); }
            else if b == b'#' { self.rel_in_ref = true; self.rel_cur_id = 0; }
        }
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    fn push_rel_bounded(&mut self, vec: usize, cap: usize, id: u32) {
        if self.v(vec).len() < cap { self.v_push(vec, id); } else { self.rel_truncated = true; }
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn flush_rel_ref(&mut self) {
        if !self.rel_in_ref { return; }
        self.rel_in_ref = false;
        if !(1..=u64::from(u32::MAX)).contains(&self.rel_cur_id) {
            // Only the indexed endpoints can lose an edge. Preserve valid
            // siblings and count the relationship once when it completes.
            self.rel_truncated |= matches!(self.rel_slot, 4 | 5);
            return;
        }
        let ref_id = self.rel_cur_id as u32;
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

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn flush_cur_block(&mut self, out: &mut ChunkOutput) {
        if !self.cur_block_active { return; }
        let blen = (self.cur_block_end.saturating_sub(self.cur_block_start)).min(u64::from(u32::MAX)) as u32;
        out.push_cols(COL_BLOCK_MIN_IDS, &[
            self.cur_block_min_id,
            self.cur_block_max_id,
            self.cur_block_start as u32,
            (self.cur_block_start >> 32) as u32,
            blen,
        ]);
        self.cur_block_active = false;
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn finish_record(&mut self, end_abs: u64, out: &mut ChunkOutput) {
        self.rec_active = false;
        let rec_bytes = end_abs.saturating_sub(self.rec_start);
        let rec_len = rec_bytes.min(u64::from(u32::MAX)) as u32;
        out.entity_count += 1;
        if !self.rec_id_has_digits || self.rec_id == 0 || self.rec_id > 0xFFFF_FFFF {
            out.oversized_id_count += 1; return;
        }
        let record_truncated = self.rec_body_truncated || self.rel_truncated || rec_bytes > u64::from(u32::MAX);
        if record_truncated { out.truncated_record_count += 1; }
        let id = self.rec_id as u32;

        // Monotonic-run block splitting: flush cleanly on any ID decrease, an oversized
        // (>256 KiB) record or an oversized gap. Keep multi-record blocks
        // small enough for the overlapping-range duplicate check (#14979).
        if self.cur_block_active
            && (id <= self.cur_block_max_id
                || rec_bytes > BLOCK_TARGET_BYTES
                || self.rec_start.saturating_sub(self.cur_block_end) > BLOCK_TARGET_BYTES)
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
        self.forget_item_class(id);
        if self.rec_body.is_empty() && !matches!(self.rec_kind, K_SKIP_BODY | K_POINT_LIST) && self.rec_stream_rel == 0 { return; }

        if matches!(self.rec_kind, K_POINT | K_DIR | K_AXIS2D | K_AXIS3D) {
            self.invalidate_shared_input(id, out);
        }
        let body = self.rec_body.as_slice();
        if self.rec_ifc_type.is_subtype_of(IfcType::IfcRoot) {
            if let Some(h) = extract_guid_hash64(body, self.rel_guid_boundary) {
                out.push_cols(COL_GUID_HASH_LO, &[h as u32, (h >> 32) as u32, id]);
            }
        }
        if self.rec_stream_rel != 0 { self.emit_streamed_rel(record_truncated, out); return; }
        let mut counted = record_truncated;
        match self.rec_kind {
            K_POINT => { self.capture_slab(false, id); return; }
            K_DIR => { self.capture_slab(true, id); return; }
            K_AXIS3D => { self.capture_axis(id, false, out, record_truncated); return; }
            K_AXIS2D => { self.capture_axis(id, true, out, record_truncated); return; }
            K_LOCAL_PLACE => { self.capture_local_placement(id, out, record_truncated); return; }
            K_POINT_LIST => { self.finish_point_list(id); return; }
            K_FACE_SET => { self.capture_face_set(id); return; }
            K_REP_MAP => { out.push(COL_REP_MAP_IDS, id); return; }
            K_MAPPED_ITEM => {
                match parse_opt_ref_at(body, slot::IfcMappedItem::MAPPING_SOURCE.index()) {
                    RefAttr::Valid(rm) => self.classify_drawable(id, rm),
                    RefAttr::Absent | RefAttr::Refused if !record_truncated => out.truncated_record_count += 1,
                    RefAttr::Absent | RefAttr::Refused => {}
                }
                return;
            }
            K_CONTEXT => { self.capture_context(id, record_truncated, out); return; }
            K_SHAPE_REP => {
                let (role, clipped) = body_shape_rep_role(body, self.v(V_CLIPPED_STRINGS), record_truncated);
                if clipped && !record_truncated { out.truncated_record_count += 1; }
                if let Some(role) = role {
                    self.capture_ref_list(id, RepresentationList::Items(role), record_truncated || clipped, out);
                } else {
                    // An excluded representation is known, unlike a forward reference.
                    self.put_pair(M_SHAPE_REPS, V_SHAPE_REP_PAIRS, id, 0, 0);
                }
                return;
            }
            K_PROD_SHAPE => {
                self.capture_ref_list(id, RepresentationList::Shapes, record_truncated, out);
                return;
            }
            K_UNIT_ASSIGN => { out.push(COL_UNIT_ASSIGN_IDS, id); return; }
            rk @ (REL_VOIDS..=REL_INDEXED_TEXTURE_MAP | REL_MATERIAL_DEF) => {
                extract_small_rel_edges(rk, id, body, record_truncated, out);
                return;
            }
            sk_raw @ K_SPATIAL_FIRST..=K_SPATIAL_LAST => {
                let sk = sk_raw - K_SPATIAL_FIRST + 1;
                counted = self.emit_spatial_node(sk, id, record_truncated, out);
                if sk == SPATIAL_PROJECT { return; }
            }
            K_OPENING => return,
            _ => {
                if is_drawable_rep_item(&self.rec_ifc_type) {
                    // Direct drawable. A mapped item stores its nonzero map ID above.
                    self.classify_drawable(id, 0);
                } else if self.rec_ifc_type.is_subtype_of(IfcType::IfcRepresentationItem) {
                    // A bare face is drawable only for structural members.
                    // Defer that decision until the referring product is known.
                    let kind = if self.rec_ifc_type == IfcType::IfcFace { MEMBER_FACE } else { UNSUPPORTED_ITEM };
                    self.classify_non_drawable(id, self.rec_kind == K_SKIP_BODY, kind);
                    return;
                }
                if self.rec_kind == K_SKIP_BODY { return; }
            }
        }
        let body = self.rec_body.as_slice();
        let (geometric, spatial) = geometry_flags_by_name(self.rec_type_str());
        if !geometric && !spatial { return; }
        match parse_opt_ref_at(body, slot::IfcProduct::REPRESENTATION.index()) {
            RefAttr::Valid(rep_id) => {
                let place_id = match parse_opt_ref_at(body, slot::IfcProduct::OBJECT_PLACEMENT.index()) {
                    RefAttr::Valid(p) => p,
                    RefAttr::Absent => 0,
                    RefAttr::Refused => {
                        if !counted { out.truncated_record_count += 1; }
                        0
                    }
                };
                let ty = std::mem::replace(&mut self.rec_ifc_type, IfcType::IfcCartesianPoint);
                let flags = if ty.is_subtype_of(IfcType::IfcStructuralMember) { PRODUCT_MEMBER } else { 0 };
                self.v_extend(V_PRODUCTS, &[
                    id, default_rgba8_for_type(ty), place_id, rep_id,
                    self.rec_start as u32, (self.rec_start >> 32) as u32, rec_len, flags,
                ]);
            }
            RefAttr::Refused if !counted => out.truncated_record_count += 1,
            RefAttr::Absent | RefAttr::Refused => {}
        }
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    fn capture_slab(&mut self, is_dir: bool, id: u32) {
        let (map, pairs, s, e) = if is_dir {
            let s = self.dir_slab.len() as u32;
            self.dir_slab.extend_from_slice(&self.rec_body);
            (M_DIR_SPANS, V_DIR_PAIRS, s, self.dir_slab.len() as u32)
        } else {
            let s = self.point_slab.len() as u32;
            self.point_slab.extend_from_slice(&self.rec_body);
            (M_POINT_SPANS, V_POINT_PAIRS, s, self.point_slab.len() as u32)
        };
        self.put_pair(map, pairs, id, s, e);
        self.wake_placements(id);
    }

    /// Return whether the spatial record itself was counted. A queue refusal
    /// can also increment the chunk total for a different placement record.
    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    fn emit_spatial_node(&mut self, sk: u8, id: u32, record_truncated: bool, out: &mut ChunkOutput) -> bool {
        if sk == SPATIAL_PROJECT { out.push(COL_PROJECT_IDS, id); }
        if self.spatial_nodes_emitted >= MAX_SPATIAL_NODES {
            if !record_truncated { out.truncated_record_count += 1; }
            return true;
        }
        self.spatial_nodes_emitted += 1;
        let body = self.rec_body.as_slice();
        let long_slot = if sk == SPATIAL_PROJECT { 5 } else { 7 };
        let clipped = self.v(V_CLIPPED_STRINGS);
        let (mut name, shortened) = parse_step_string_at(body, 2, clipped)
            .filter(|(s, lost)| !s.is_empty() || *lost)
            .or_else(|| parse_step_string_at(body, long_slot, clipped))
            .unwrap_or_default();
        let name_dropped = self.spatial_name_bytes_emitted.saturating_add(name.len()) > MAX_SPATIAL_NAME_BYTES;
        if name_dropped {
            name = String::new();
        } else {
            self.spatial_name_bytes_emitted += name.len();
        }
        let mut node_loss = shortened || name_dropped;
        let elevation = if sk == SPATIAL_STOREY { parse_f64_at(body, 9).unwrap_or(f64::NAN) } else { f64::NAN };
        if sk != SPATIAL_PROJECT {
            match parse_opt_ref_at(body, slot::IfcProduct::OBJECT_PLACEMENT.index()) {
                RefAttr::Valid(place_id) => {
                    let placement_counted = self.promotions.counted.contains(&place_id);
                    self.queue_placement(place_id, 0, out, placement_counted);
                }
                RefAttr::Refused => node_loss = true,
                RefAttr::Absent => {}
            }
        }
        if node_loss && !record_truncated { out.truncated_record_count += 1; }
        out.push(COL_SPATIAL_NODE_IDS, id);
        out.spatial_node_kinds.push(sk);
        out.spatial_node_elevations.push(elevation);
        out.spatial_node_names.push(name);
        record_truncated || node_loss
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    fn emit_streamed_rel(&mut self, record_truncated: bool, out: &mut ChunkOutput) {
        let single = self.rel_single_id;
        let mut hit_cap = false;
        match self.rec_stream_rel {
            REL_CONTAINED if self.rel_elem_count > 0 && single > 0 => {
                self.inc_contain(single, self.rel_elem_count);
            }
            REL_AGGREGATES if single > 0 => {
                let room = MAX_AGGREGATE_EDGES.saturating_sub(self.agg_edges_emitted);
                let take = self.v(V_REL_TARGETS).len().min(room);
                for &child in &self.v(V_REL_TARGETS)[..take] {
                    out.push_cols(COL_AGG_PARENTS, &[single, child]);
                }
                self.agg_edges_emitted += take;
            }
            REL_PROPS => {
                'outer: for &r in self.v(V_REL_RELATING) {
                    for &t in self.v(V_REL_TARGETS) {
                        if !out.push_bounded_pair(COL_PROP_KEYS, MAX_REL_TARGETS, t, r) {
                            hit_cap = true;
                            break 'outer;
                        }
                    }
                }
            }
            kind @ (REL_MATERIALS | REL_TYPES) if single > 0 => {
                let column = if kind == REL_TYPES { COL_TYPE_KEYS } else { COL_MAT_KEYS };
                hit_cap = !out.push_association_edges(
                    column, self.v(V_REL_TARGETS), single, self.rec_id as u32, MAX_REL_TARGETS,
                );
            }
            _ => {}
        }
        if hit_cap && !record_truncated { out.truncated_record_count += 1; }
        self.v_clear(V_REL_TARGETS);
        self.v_clear(V_REL_RELATING);
        if self.vm(V_REL_TARGETS).capacity() > 16_384 { self.vm(V_REL_TARGETS).shrink_to(4096); }
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn inc_contain(&mut self, key: u32, delta: u32) {
        let next = self.m_get(M_CONTAIN, key).unwrap_or(0).saturating_add(delta);
        self.m_put(M_CONTAIN, key, next);
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn flush_spatial_contains(&mut self, out: &mut ChunkOutput) {
        if self.m(M_CONTAIN).is_empty() { return; }
        self.v_clear(V_CONTAIN_IDS);
        let mut ids = std::mem::take(self.vm(V_CONTAIN_IDS));
        map_keys_ge(self.m(M_CONTAIN), 1, &mut ids);
        sort_u32(&mut ids);
        for &sid in &ids {
            if let Some(cnt) = self.m_get(M_CONTAIN, sid) {
                out.push_cols(COL_SPATIAL_CONTAIN_IDS, &[sid, cnt]);
            }
        }
        *self.vm(V_CONTAIN_IDS) = ids;
        self.m_clear(M_CONTAIN);
    }
}

#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
fn extract_small_rel_edges(rk: u8, id: u32, body: &[u8], counted: bool, out: &mut ChunkOutput) {
    use RefAttr::{Refused, Valid};
    let (column, from, to) = match rk {
        REL_VOIDS => (COL_VOID_KEYS,
            parse_opt_ref_at(body, slot::IfcRelVoidsElement::RELATING_BUILDING_ELEMENT.index()),
            parse_opt_ref_at(body, slot::IfcRelVoidsElement::RELATED_OPENING_ELEMENT.index())),
        REL_STYLED_ITEM => (COL_STYLE_KEYS, parse_opt_ref_at(body, slot::IfcStyledItem::ITEM.index()), Valid(id)),
        REL_MATERIAL_DEF => (COL_STYLE_KEYS,
            parse_opt_ref_at(body, slot::IfcMaterialDefinitionRepresentation::REPRESENTED_MATERIAL.index()), Valid(id)),
        REL_INDEXED_MAP => (COL_STYLE_KEYS, parse_opt_ref_at(body, slot::IfcIndexedColourMap::MAPPED_TO.index()), Valid(id)),
        REL_INDEXED_TEXTURE_MAP => (COL_STYLE_KEYS, parse_opt_ref_at(body, slot::IfcIndexedTextureMap::MAPPED_TO.index()), Valid(id)),
        _ => return,
    };
    match (from, to) {
        (Valid(a), Valid(b)) if column == COL_VOID_KEYS => out.push_cols(column, &[a, b]),
        (Valid(a), Valid(b)) => {
            if !out.push_bounded_pair(column, MAX_REL_TARGETS, a, b) && !counted { out.truncated_record_count += 1; }
        }
        (Refused, _) | (_, Refused) if !counted => out.truncated_record_count += 1,
        _ => {}
    }
}

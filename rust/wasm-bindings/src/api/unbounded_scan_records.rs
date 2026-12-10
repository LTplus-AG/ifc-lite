// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Record dispatch, relationship edge extraction, and chunk-local placement
//! resolution for [`super::unbounded_scan::UnboundedStreamScanner`].

use super::unbounded_scan::{
    PendingProduct, UnboundedStreamScanner, BLOCK_TARGET_BYTES, MAX_PLACEMENT_HOPS,
    MAX_REL_TARGETS, MAX_SHARED_PLACEMENTS, MAX_SPATIAL_NAME_BYTES, MAX_SPATIAL_NODES,
};
use super::unbounded_scan_parse::{
    build_axis2_affine, compose_affine, default_rgba8_for_type, extract_guid_hash64,
    is_ifc_root_type, parse_f64_at, parse_ref_at, parse_ref_list_at, parse_step_string_at,
    parse_vec3_body, rel_kind, spatial_node_kind, IDENTITY_AFFINE, REL_AGGREGATES, REL_CONTAINED,
    REL_INDEXED_MAP, REL_MATERIALS, REL_PROPS, REL_STYLED_ITEM, REL_TYPES, REL_VOIDS,
    SPATIAL_PROJECT, SPATIAL_STOREY,
};
use super::unbounded_scan_wire::ChunkOutput;
use ifc_lite_core::is_geometry_job;
use rustc_hash::FxHashMap;

impl UnboundedStreamScanner {
    pub(super) fn reset_rel_stream(&mut self) {
        self.rel_depth = 1;
        self.rel_slot = 0;
        self.rel_in_ref = false;
        self.rel_cur_id = 0;
        self.rel_cur_digits = 0;
        self.rel_elem_count = 0;
        self.rel_single_id = 0;
        self.rel_truncated = false;
        self.rel_targets.clear();
    }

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
            if b == b'(' {
                self.rel_depth = self.rel_depth.saturating_add(1);
            } else if b == b')' {
                self.rel_depth = self.rel_depth.saturating_sub(1);
            } else if b == b',' && self.rel_depth == 1 {
                self.rel_slot = self.rel_slot.saturating_add(1);
            } else if b == b'#' {
                self.rel_in_ref = true;
                self.rel_cur_id = 0;
                self.rel_cur_digits = 0;
            }
        }
    }

    pub(super) fn flush_rel_ref(&mut self, out: &mut ChunkOutput) {
        if !self.rel_in_ref { return; }
        self.rel_in_ref = false;
        if self.rel_cur_digits == 0 || self.rel_cur_digits > 10 { return; }
        let Ok(ref_id) = u32::try_from(self.rel_cur_id) else { return; };
        if ref_id == 0 { return; }
        match (self.rec_stream_rel, self.rel_slot) {
            (REL_CONTAINED, 4) => {
                self.rel_elem_count = self.rel_elem_count.saturating_add(1);
            }
            (REL_CONTAINED, 5) if self.rel_depth == 1 => {
                self.rel_single_id = ref_id;
            }
            (REL_AGGREGATES, 4) if self.rel_depth == 1 => {
                self.rel_single_id = ref_id;
            }
            (REL_AGGREGATES, 5) => {
                if self.rel_single_id != 0 {
                    out.agg_parents.push(self.rel_single_id);
                    out.agg_children.push(ref_id);
                }
            }
            (REL_PROPS | REL_TYPES | REL_MATERIALS, 4) => {
                if self.rel_targets.len() < MAX_REL_TARGETS {
                    self.rel_targets.push(ref_id);
                } else {
                    self.rel_truncated = true;
                }
            }
            (REL_PROPS | REL_TYPES | REL_MATERIALS, 5) if self.rel_depth == 1 => {
                self.rel_single_id = ref_id;
            }
            _ => {}
        }
    }

    pub(super) fn flush_cur_block(&mut self, out: &mut ChunkOutput) {
        if !self.cur_block_active { return; }
        out.block_min_ids.push(self.cur_block_min_id);
        out.block_max_ids.push(self.cur_block_max_id);
        out.block_start_lo.push(self.cur_block_start as u32);
        out.block_start_hi.push((self.cur_block_start >> 32) as u32);
        let blen = (self.cur_block_end.saturating_sub(self.cur_block_start)).min(u64::from(u32::MAX)) as u32;
        out.block_lens.push(blen);
        self.cur_block_active = false;
    }

    pub(super) fn finish_record(&mut self, end_abs: u64, out: &mut ChunkOutput) {
        self.rec_active = false;
        let rec_bytes = end_abs.saturating_sub(self.rec_start);
        let rec_len = rec_bytes.min(u64::from(u32::MAX)) as u32;
        out.entity_count += 1;
        if self.rec_id_overflow || self.rec_id == 0 || self.rec_id > u64::from(u32::MAX) {
            out.oversized_id_count += 1;
            return;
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
            self.cur_block_active = true;
            self.cur_block_min_id = id;
            self.cur_block_max_id = id;
            self.cur_block_start = self.rec_start;
            self.cur_block_end = end_abs;
        } else {
            self.cur_block_max_id = id;
            self.cur_block_end = end_abs;
        }
        if self.cur_block_end.saturating_sub(self.cur_block_start) >= BLOCK_TARGET_BYTES {
            self.flush_cur_block(out);
        }
        if self.rec_body.is_empty() && self.rec_stream_rel == 0 { return; }

        let upper = std::str::from_utf8(&self.rec_type.0[..self.rec_type_len]).unwrap_or("");
        let body = self.rec_body.as_slice();
        if is_ifc_root_type(upper) {
            if let Some(h) = extract_guid_hash64(body) {
                out.guid_hash_lo.push(h as u32);
                out.guid_hash_hi.push((h >> 32) as u32);
                out.guid_ids.push(id);
            }
        }
        if self.rec_stream_rel != 0 {
            self.emit_streamed_rel(out);
            return;
        }
        match upper {
            "IFCCARTESIANPOINT" => {
                let s = self.point_slab.len() as u32;
                self.point_slab.extend_from_slice(body);
                self.point_spans.insert(id, (s, self.point_slab.len() as u32));
                return;
            }
            "IFCDIRECTION" => {
                let s = self.dir_slab.len() as u32;
                self.dir_slab.extend_from_slice(body);
                self.dir_spans.insert(id, (s, self.dir_slab.len() as u32));
                return;
            }
            "IFCAXIS2PLACEMENT3D" => {
                self.chunk_axes.insert(id, (parse_ref_at(body, 0).unwrap_or(0), parse_ref_at(body, 1).unwrap_or(0), parse_ref_at(body, 2).unwrap_or(0)));
                return;
            }
            "IFCLOCALPLACEMENT" => {
                let parent = parse_ref_at(body, 0).unwrap_or(0);
                self.chunk_placements.insert(id, (parent, parse_ref_at(body, 1).unwrap_or(0)));
                if parent == 0 { self.chunk_spatial_place_ids.push(id); }
                return;
            }
            "IFCREPRESENTATIONMAP" => { out.rep_map_ids.push(id); return; }
            "IFCMAPPEDITEM" => { if let Some(rm) = parse_ref_at(body, 0) { self.chunk_mapped_items.insert(id, rm); } return; }
            "IFCSHAPEREPRESENTATION" => {
                parse_ref_list_at(body, 3, &mut self.scratch_refs);
                let take = self.scratch_refs.len().min(64);
                if take > 0 {
                    let s = self.chunk_shape_rep_items.len() as u32;
                    self.chunk_shape_rep_items.extend_from_slice(&self.scratch_refs[..take]);
                    self.chunk_shape_reps.insert(id, (s, self.chunk_shape_rep_items.len() as u32));
                }
                return;
            }
            "IFCPRODUCTDEFINITIONSHAPE" => {
                parse_ref_list_at(body, 2, &mut self.scratch_refs);
                let take = self.scratch_refs.len().min(32);
                if take > 0 {
                    let s = self.chunk_prod_shape_reps.len() as u32;
                    self.chunk_prod_shape_reps.extend_from_slice(&self.scratch_refs[..take]);
                    self.chunk_prod_shapes.insert(id, (s, self.chunk_prod_shape_reps.len() as u32));
                }
                return;
            }
            "IFCUNITASSIGNMENT" => { out.unit_assign_ids.push(id); return; }
            _ => {}
        }
        let rk = rel_kind(upper);
        if rk != 0 {
            extract_small_rel_edges(rk, id, body, out);
            return;
        }
        let sk = spatial_node_kind(upper);
        if sk != 0 {
            if sk == SPATIAL_PROJECT {
                out.project_ids.push(id);
            } else if let Some(place_id) = parse_ref_at(body, 5) {
                self.chunk_spatial_place_ids.push(place_id);
            }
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
                let elevation = if sk == SPATIAL_STOREY {
                    parse_f64_at(body, 9).unwrap_or(f64::NAN)
                } else {
                    f64::NAN
                };
                out.spatial_node_ids.push(id);
                out.spatial_node_kinds.push(sk);
                out.spatial_node_elevations.push(elevation);
                out.spatial_node_names.push(name);
            }
            if sk == SPATIAL_PROJECT { return; }
        }
        if upper != "IFCOPENINGELEMENT" && is_geometry_job(upper, body) {
            if let Some(rep_id) = parse_ref_at(body, 6) {
                self.chunk_products.push(PendingProduct {
                    id, rgba8: default_rgba8_for_type(upper),
                    placement_id: parse_ref_at(body, 5).unwrap_or(0), rep_id, start: self.rec_start, len: rec_len,
                });
            }
        }
    }

    fn emit_streamed_rel(&mut self, out: &mut ChunkOutput) {
        let single = self.rel_single_id;
        match self.rec_stream_rel {
            REL_CONTAINED => {
                if self.rel_elem_count > 0 && single > 0 {
                    let entry = self.chunk_spatial_contains.entry(single).or_insert(0);
                    *entry = entry.saturating_add(self.rel_elem_count);
                }
            }
            REL_PROPS if single > 0 => {
                for &t in &self.rel_targets { out.prop_keys.push(t); out.prop_vals.push(single); }
            }
            REL_TYPES if single > 0 => {
                for &t in &self.rel_targets { out.type_keys.push(t); out.type_vals.push(single); }
            }
            REL_MATERIALS if single > 0 => {
                for &t in &self.rel_targets { out.mat_keys.push(t); out.mat_vals.push(single); }
            }
            _ => {}
        }
        self.rel_targets.clear();
        if self.rel_targets.capacity() > 16_384 {
            self.rel_targets.shrink_to(4096);
        }
    }

    fn local_affine_for_axis(&self, axis_id: u32) -> Option<[f64; 12]> {
        if axis_id == 0 { return None; }
        let &(pt_id, ax_id, rd_id) = self.chunk_axes.get(&axis_id)?;
        if pt_id == 0 { return None; }
        let &(s, e) = self.point_spans.get(&pt_id)?;
        let origin = parse_vec3_body(&self.point_slab[s as usize..e as usize])?;
        let axis = if ax_id == 0 { None } else {
            let &(s, e) = self.dir_spans.get(&ax_id)?;
            Some(parse_vec3_body(&self.dir_slab[s as usize..e as usize])?)
        };
        let ref_dir = if rd_id == 0 { None } else {
            let &(s, e) = self.dir_spans.get(&rd_id)?;
            Some(parse_vec3_body(&self.dir_slab[s as usize..e as usize])?)
        };
        Some(build_axis2_affine(origin, axis, ref_dir))
    }

    fn resolve_rep_map_id(&self, prod_rep_id: u32) -> u32 {
        let Some(&(rs, re)) = self.chunk_prod_shapes.get(&prod_rep_id) else { return 0; };
        for &sr in &self.chunk_prod_shape_reps[rs as usize..re as usize] {
            if let Some(&(is, ie)) = self.chunk_shape_reps.get(&sr) {
                for &item in &self.chunk_shape_rep_items[is as usize..ie as usize] {
                    if let Some(&rm) = self.chunk_mapped_items.get(&item) {
                        return rm;
                    }
                }
            }
        }
        0
    }

    pub(super) fn resolve_chunk_products(&mut self, out: &mut ChunkOutput) {
        let mut parent_counts: FxHashMap<u32, u32> = FxHashMap::default();
        for &(parent, _) in self.chunk_placements.values() {
            if parent != 0 { *parent_counts.entry(parent).or_insert(0) += 1; }
        }
        let mut promote: Vec<u32> = self.chunk_spatial_place_ids.clone();
        for (&pid, &cnt) in &parent_counts {
            if cnt >= 2 && self.chunk_placements.contains_key(&pid) { promote.push(pid); }
        }
        for pid in promote {
            if self.shared_placements.len() >= MAX_SHARED_PLACEMENTS { break; }
            if let Some(&(parent, axis_id)) = self.chunk_placements.get(&pid) {
                if let Some(mat) = self.local_affine_for_axis(axis_id) {
                    if self.shared_placements.insert(pid, (parent, mat)).is_none() {
                        out.shared_place_ids.push(pid); out.shared_place_parents.push(parent);
                        out.shared_place_mats.extend_from_slice(&mat);
                    }
                }
            }
        }
        for p in &self.chunk_products {
            let (mut cur, mut acc, mut unresolved) = (p.placement_id, IDENTITY_AFFINE, 0u32);
            for _ in 0..MAX_PLACEMENT_HOPS {
                if cur == 0 { break; }
                if let Some(&(parent, axis_id)) = self.chunk_placements.get(&cur) {
                    if parent == cur { unresolved = cur; break; }
                    if let Some(local_mat) = self.local_affine_for_axis(axis_id) {
                        acc = compose_affine(&local_mat, &acc); cur = parent;
                    } else if let Some(&(sparent, mat)) = self.shared_placements.get(&cur) {
                        if sparent == cur { unresolved = cur; break; }
                        acc = compose_affine(&mat, &acc); cur = sparent;
                    } else { unresolved = cur; break; }
                } else if let Some(&(parent, mat)) = self.shared_placements.get(&cur) {
                    if parent == cur { unresolved = cur; break; }
                    acc = compose_affine(&mat, &acc); cur = parent;
                } else { unresolved = cur; break; }
            }
            if unresolved == 0 && cur != 0 { unresolved = cur; }
            let rep_map_id = self.resolve_rep_map_id(p.rep_id);
            out.prod_ids.push(p.id); out.prod_rgba8.push(p.rgba8);
            out.prod_world_xyz.extend_from_slice(&[acc[3] as f32, acc[7] as f32, acc[11] as f32]);
            out.prod_unresolved_parent.push(unresolved); out.prod_rep_map_ids.push(rep_map_id);
            out.prod_start_lo.push(p.start as u32); out.prod_start_hi.push((p.start >> 32) as u32);
            out.prod_lens.push(p.len);
        }
    }

    pub(super) fn flush_spatial_contains(&mut self, out: &mut ChunkOutput) {
        if self.chunk_spatial_contains.is_empty() { return; }
        let mut pairs: Vec<(u32, u32)> = self.chunk_spatial_contains.drain().collect();
        pairs.sort_unstable_by_key(|&(id, _)| id);
        for (sid, cnt) in pairs {
            out.spatial_contain_ids.push(sid);
            out.spatial_contain_counts.push(cnt);
        }
    }
}

fn extract_small_rel_edges(rk: u8, id: u32, body: &[u8], out: &mut ChunkOutput) {
    match rk {
        REL_VOIDS => if let (Some(h), Some(o)) = (parse_ref_at(body, 4), parse_ref_at(body, 5)) {
            out.void_keys.push(h); out.void_vals.push(o);
        },
        REL_STYLED_ITEM | REL_INDEXED_MAP => if let Some(t) = parse_ref_at(body, 0) {
            out.style_keys.push(t); out.style_vals.push(id);
        },
        _ => {}
    }
}

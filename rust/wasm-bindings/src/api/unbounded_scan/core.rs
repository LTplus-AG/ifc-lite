// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Streaming lexer state machine and chunk buffer lifecycle for
//! [`super::UnboundedStreamScanner`].

use super::parse::{body_cap_for_kind, classify_type, close_truncated_step_string, find_byte, REL_CONTAINED, REL_PROPS};
use super::section::SectionTracker;
use super::wire::*;
use ifc_lite_core::parser::is_step_space;
use ifc_lite_core::IfcType;
use rustc_hash::FxHashMap;

pub(super) const BLOCK_TARGET_BYTES: u64 = 256 * 1024;
pub(super) const MAX_SHARED_PLACEMENTS: usize = 65_536;
pub(super) const MAX_SPATIAL_NODES: usize = 16_384;
pub(super) const MAX_SPATIAL_NAME_BYTES: usize = 512 * 1024;
pub(super) const MAX_AGGREGATE_EDGES: usize = 65_536;
pub(super) const MAX_PLACEMENT_HOPS: usize = 24;
pub(super) const MAX_REC_STRING_BYTES: usize = 2048;
pub(super) const MAX_REL_TARGETS: usize = 1_048_576;
pub(super) const MAX_REL_RELATING: usize = 1024;
pub(super) const PROD_STRIDE: usize = 8;

pub(super) struct TypeBuf(pub [u8; 64]);
impl Default for TypeBuf {
    fn default() -> Self { Self([0; 64]) }
}

/// Core streaming STEP lexer & index extractor.
pub(super) struct UnboundedStreamScannerCore {
    pub started_in_data: bool,
    pub in_data: bool,
    pub in_quote: bool,
    pub in_comment: bool,
    pub pending_slash: bool,
    pub pending_star: bool,
    pub pending_quote_close: bool,
    pub section: SectionTracker,

    pub rec_active: bool,
    pub rec_phase: u8,
    pub rec_start: u64,
    pub rec_id: u64,
    pub rec_id_has_digits: bool,
    pub rec_type: TypeBuf,
    pub rec_type_len: usize,
    pub rec_ifc_type: IfcType,
    pub rec_kind: u8,
    pub rec_body: Vec<u8>,
    pub rec_body_cap: usize,
    pub rec_body_truncated: bool,
    pub rec_str_len: usize,
    pub rec_str_start: usize,
    pub rec_str_truncated: bool,
    pub rec_stream_rel: u8,
    pub rel_depth: u32,
    pub rel_slot: u8,
    pub rel_in_ref: bool,
    pub rel_cur_id: u64,
    pub rel_cur_has_digits: bool,
    pub rel_elem_count: u32,
    pub rel_single_id: u32,
    pub rel_truncated: bool,
    pub place_dirty: bool,
    pub has_unresolved_promote: bool,

    pub cur_block_active: bool,
    pub cur_block_min_id: u32,
    pub cur_block_max_id: u32,
    pub cur_block_start: u64,
    pub cur_block_end: u64,

    pub spatial_nodes_emitted: usize,
    pub spatial_name_bytes_emitted: usize,
    pub agg_edges_emitted: usize,
    pub pending_truncated_count: u32,
    pub shared_place_mats: Vec<f64>,
    pub point_slab: Vec<u8>,
    pub dir_slab: Vec<u8>,
    pub maps: [FxHashMap<u32, u32>; MAP_COUNT],
    pub vecs: Vec<Vec<u32>>,
}

impl UnboundedStreamScannerCore {
    #[inline(never)]
    pub fn new(start_in_data: bool) -> Box<Self> {
        Box::new(Self {
            started_in_data: start_in_data, in_data: start_in_data,
            in_quote: false, in_comment: false, pending_slash: false,
            pending_star: false, pending_quote_close: false, section: SectionTracker::default(),
            rec_active: false, rec_phase: 0, rec_start: 0, rec_id: 0,
            rec_id_has_digits: false, rec_type: TypeBuf::default(),
            rec_type_len: 0, rec_ifc_type: IfcType::IfcCartesianPoint, rec_kind: 0,
            rec_body: Vec::new(), rec_body_cap: 0, rec_body_truncated: false,
            rec_str_len: 0, rec_str_start: 0, rec_str_truncated: false, rec_stream_rel: 0,
            rel_depth: 0, rel_slot: 0, rel_in_ref: false, rel_cur_id: 0, rel_cur_has_digits: false,
            rel_elem_count: 0, rel_single_id: 0, rel_truncated: false,
            place_dirty: false, has_unresolved_promote: false,
            cur_block_active: false, cur_block_min_id: 0, cur_block_max_id: 0,
            cur_block_start: 0, cur_block_end: 0,
            spatial_nodes_emitted: 0, spatial_name_bytes_emitted: 0, agg_edges_emitted: 0,
            pending_truncated_count: 0,
            shared_place_mats: Vec::new(),
            point_slab: Vec::new(), dir_slab: Vec::new(),
            maps: Default::default(),
            vecs: empty_vecs(VEC_COUNT),
        })
    }

    #[inline(never)]
    pub(super) fn m(&self, i: usize) -> &FxHashMap<u32, u32> { &self.maps[i] }

    #[inline(never)]
    pub(super) fn m_get(&self, i: usize, k: u32) -> Option<u32> { map_get(&self.maps[i], k) }

    #[inline(never)]
    pub(super) fn m_put(&mut self, i: usize, k: u32, v: u32) { map_put(&mut self.maps[i], k, v); }

    #[inline(never)]
    pub(super) fn m_clear(&mut self, i: usize) { map_clear(&mut self.maps[i]); }

    #[inline(never)]
    pub(super) fn v(&self, i: usize) -> &[u32] { &self.vecs[i] }

    #[inline(never)]
    pub(super) fn vm(&mut self, i: usize) -> &mut Vec<u32> { &mut self.vecs[i] }

    #[inline(never)]
    pub(super) fn v_push(&mut self, i: usize, x: u32) { push_u32(&mut self.vecs[i], x); }

    #[inline(never)]
    pub(super) fn v_extend(&mut self, i: usize, s: &[u32]) { extend_u32(&mut self.vecs[i], s); }

    #[inline(never)]
    pub(super) fn v_clear(&mut self, i: usize) { self.vecs[i].clear(); }

    #[inline(never)]
    pub(super) fn rec_type_str(&self) -> &str {
        self.rec_type.0.get(..self.rec_type_len).and_then(|s| core::str::from_utf8(s).ok()).unwrap_or("")
    }

    #[cfg(test)]
    pub fn scratch_slot_counts(&self) -> (usize, usize) {
        (self.vecs[V_AXIS_QUADS].len() / 4, self.vecs[V_PLACE_PAIRS].len() / 2)
    }

    #[inline(never)]
    pub fn seed_shared_placements(&mut self, ids: &[u32], parents: &[u32], mats: &[f64]) {
        for (idx, &id) in ids.iter().enumerate() {
            let (Some(&parent), Some(mat)) = (parents.get(idx), mats.get(idx * 12..idx * 12 + 12)) else {
                self.pending_truncated_count += 1;
                continue;
            };
            if self.insert_shared_placement(id, parent, mat) == 0
                && self.record_omitted_shared_placement(id)
            {
                self.pending_truncated_count += 1;
            }
        }
    }

    #[inline(never)]
    pub fn process_chunk(&mut self, chunk: &[u8], base_off: u64, flush_eof: bool) -> ChunkOutput {
        let mut out = ChunkOutput { truncated_record_count: self.pending_truncated_count, ..ChunkOutput::default() };
        self.pending_truncated_count = 0;
        self.clear_chunk_scratch();
        let len = chunk.len();
        let mut i = 0usize;
        while i < len {
            if self.in_comment {
                if self.pending_star {
                    self.pending_star = false;
                    if chunk[i] == b'/' {
                        self.in_comment = false;
                        if self.rec_active && self.rec_phase == 3 { self.append_body_byte(b' '); }
                        i += 1; continue;
                    }
                }
                if let Some(rel) = find_byte(&chunk[i..], b'*') {
                    i += rel + 1; self.pending_star = true;
                } else { break; }
                continue;
            }
            if self.in_quote {
                if self.pending_quote_close {
                    self.pending_quote_close = false;
                    if chunk[i] == b'\'' {
                        if self.rec_active && self.rec_phase == 3 && !self.rec_str_truncated {
                            if self.rec_str_len + 2 <= MAX_REC_STRING_BYTES {
                                self.append_body_slice(b"''"); self.rec_str_len += 2;
                            } else { self.rec_str_truncated = true; }
                        }
                        i += 1; continue;
                    }
                    if self.rec_active && self.rec_phase == 3 {
                        if self.rec_str_truncated && !self.rec_body_truncated && self.rec_body_cap > 0 {
                            close_truncated_step_string(&mut self.rec_body, self.rec_str_start);
                            self.rec_body.push(b'\'');
                        } else {
                            self.append_body_byte(b'\'');
                        }
                    }
                    self.in_quote = false;
                    self.rec_str_truncated = false;
                    continue;
                }
                let start = i;
                if let Some(rel) = find_byte(&chunk[i..], b'\'') {
                    let hit = i + rel;
                    if self.rec_active && self.rec_phase == 3 { self.append_string_slice(&chunk[start..hit]); }
                    i = hit + 1; self.pending_quote_close = true;
                } else {
                    if self.rec_active && self.rec_phase == 3 { self.append_string_slice(&chunk[start..len]); }
                    break;
                }
                continue;
            }
            if self.pending_slash {
                self.pending_slash = false;
                if chunk[i] == b'*' {
                    self.in_comment = true;
                    if !self.rec_active { self.section.finalize_token(); }
                    else if self.rec_stream_rel != 0 { self.flush_rel_ref(); }
                    i += 1; continue;
                }
                if self.rec_active && self.rec_phase == 3 { self.append_body_byte(b'/'); }
                else if !self.rec_active { self.section.feed_byte(b'/', &mut self.in_data); }
            }
            if self.rec_active && self.rec_phase == 3 {
                i = self.step_record_body(chunk, i, base_off, &mut out);
                continue;
            }
            let b = chunk[i];
            if b == b'/' { self.pending_slash = true; i += 1; continue; }
            if b == b'\'' {
                if !self.rec_active { self.section.on_quote_start(); }
                self.in_quote = true; self.rec_str_len = 0; self.rec_str_truncated = false;
                i += 1; continue;
            }
            if !self.rec_active {
                if !self.in_data { self.section.feed_byte(b, &mut self.in_data); i += 1; continue; }
                if b == b'#' {
                    self.rec_active = true; self.rec_phase = 0; self.rec_start = base_off + (i as u64);
                    self.rec_id = 0; self.rec_id_has_digits = false;
                    self.rec_type_len = 0; self.rec_kind = 0; self.rec_body.clear(); self.rec_body_cap = 0;
                    self.rec_body_truncated = false; self.rec_stream_rel = 0;
                    self.rel_truncated = false; self.section.reset();
                } else { self.section.feed_byte(b, &mut self.in_data); }
                i += 1; continue;
            }
            self.step_record_header(b, base_off + (i as u64) + 1, &mut out);
            i += 1;
        }
        self.flush_spatial_contains(&mut out);
        self.resolve_chunk_products(&mut out);
        if flush_eof {
            out.truncated_eof = self.rec_active
                || self.in_quote
                || self.in_comment
                || (!self.started_in_data
                    && (self.in_data || !self.section.saw_data_closed || self.section.has_pending_data()));
            self.flush_cur_block(&mut out);
        }
        out
    }

    #[inline(never)]
    fn step_record_body(&mut self, chunk: &[u8], start: usize, base_off: u64, out: &mut ChunkOutput) -> usize {
        let mut hit = start;
        while hit < chunk.len() && !matches!(chunk[hit], b';' | b'\'' | b'/') {
            hit += 1;
        }
        if hit == chunk.len() {
            self.append_body_slice(&chunk[start..]);
            if self.rec_stream_rel != 0 { self.feed_rel_stream_slice(&chunk[start..]); }
            return chunk.len();
        }
        let ch = chunk[hit];
        let body_end = if ch == b'\'' { hit + 1 } else { hit };
        self.append_body_slice(&chunk[start..body_end]);
        if self.rec_stream_rel != 0 {
            self.feed_rel_stream_slice(&chunk[start..hit]);
            if ch != b'/' { self.flush_rel_ref(); }
        }
        if ch == b';' { self.finish_record(base_off + (hit as u64) + 1, out); }
        else if ch == b'\'' {
            self.in_quote = true; self.rec_str_len = 0;
            self.rec_str_start = self.rec_body.len();
            self.rec_str_truncated = false;
        } else { self.pending_slash = true; }
        hit + 1
    }

    #[inline(never)]
    fn step_record_header(&mut self, b: u8, next_abs: u64, out: &mut ChunkOutput) {
        match self.rec_phase {
            0 => {
                if b.is_ascii_digit() {
                    if self.rec_id <= 0xFFFF_FFFF { self.rec_id = self.rec_id * 10 + u64::from(b - b'0'); }
                    self.rec_id_has_digits = true;
                } else if b == b'=' {
                    if !self.rec_id_has_digits { self.rec_active = false; } else { self.rec_phase = 2; }
                } else if is_step_space(b) {
                    if !self.rec_id_has_digits { self.rec_active = false; } else { self.rec_phase = 1; }
                } else { self.rec_active = false; }
            }
            1 => {
                if b == b'=' { self.rec_phase = 2; }
                else if !is_step_space(b) { self.rec_active = false; }
            }
            2 => {
                if b.is_ascii_alphanumeric() || b == b'_' {
                    if let Some(slot) = self.rec_type.0.get_mut(self.rec_type_len) {
                        *slot = b.to_ascii_uppercase();
                        self.rec_type_len += 1;
                    }
                } else if b == b'(' {
                    let ty = IfcType::from_str(self.rec_type_str());
                    let k = classify_type(&ty);
                    self.rec_kind = k;
                    self.rec_body_cap = body_cap_for_kind(k);
                    let valid_id = self.rec_id_has_digits && self.rec_id > 0 && self.rec_id <= 0xFFFF_FFFF;
                    self.rec_stream_rel = if valid_id && (REL_PROPS..=REL_CONTAINED).contains(&k) { k } else { 0 };
                    self.rec_ifc_type = ty;
                    if self.rec_stream_rel != 0 { self.reset_rel_stream(); }
                    self.rec_phase = 3;
                    self.append_body_byte(b'(');
                } else if b == b';' {
                    self.finish_record(next_abs, out);
                } else if !is_step_space(b) && self.rec_type_len > 0 {
                    self.rec_body_cap = 512; self.rec_phase = 3; self.append_body_byte(b);
                } else if !is_step_space(b) { self.rec_active = false; }
            }
            _ => {}
        }
    }

    #[inline(never)]
    fn append_body_byte(&mut self, b: u8) { self.append_body_slice(&[b]); }

    #[inline(never)]
    fn append_body_slice(&mut self, s: &[u8]) {
        if self.rec_body_cap == 0 || s.is_empty() { return; }
        let rem = self.rec_body_cap.saturating_sub(self.rec_body.len());
        let take = rem.min(s.len());
        if take > 0 { self.rec_body.extend_from_slice(&s[..take]); }
        if s.len() > rem && self.rec_stream_rel == 0 { self.rec_body_truncated = true; }
    }

    #[inline(never)]
    fn append_string_slice(&mut self, s: &[u8]) {
        if self.rec_str_truncated { return; }
        let take = MAX_REC_STRING_BYTES.saturating_sub(self.rec_str_len).min(s.len());
        if take > 0 { self.append_body_slice(&s[..take]); self.rec_str_len += take; }
        if take < s.len() { self.rec_str_truncated = true; }
    }

    #[inline(never)]
    fn maybe_clear_table(&mut self, m: usize, v1: usize, v2: usize) {
        let over = self.m(m).len() > 16_384
            || (v1 != usize::MAX && self.v(v1).len() > 65_536)
            || (v2 != usize::MAX && self.v(v2).len() > 65_536);
        if over {
            self.m_clear(m);
            if v1 != usize::MAX { self.v_clear(v1); }
            if v2 != usize::MAX { self.v_clear(v2); }
        }
    }

    #[inline(never)]
    fn clear_chunk_scratch(&mut self) {
        self.m_clear(M_CONTAIN);
        self.v_clear(V_PRODUCTS);
        self.v_clear(V_CONTAIN_IDS);
        if self.point_slab.len() > 2 * 1024 * 1024 || self.m(M_POINT_SPANS).len() > 32_768 || self.v(V_POINT_PAIRS).len() > 65_536 {
            self.point_slab.clear(); self.m_clear(M_POINT_SPANS); self.v_clear(V_POINT_PAIRS);
        }
        if self.dir_slab.len() > 256 * 1024 || self.m(M_DIR_SPANS).len() > 8_192 || self.v(V_DIR_PAIRS).len() > 16_384 {
            self.dir_slab.clear(); self.m_clear(M_DIR_SPANS); self.v_clear(V_DIR_PAIRS);
        }
        for (m, v1, v2) in [
            (M_AXES, V_AXIS_QUADS, usize::MAX),
            (M_PLACEMENTS, V_PLACE_PAIRS, usize::MAX),
            (M_PROD_SHAPES, V_PROD_SHAPE_PAIRS, V_PROD_SHAPE_REPS),
            (M_SHAPE_REPS, V_SHAPE_REP_PAIRS, V_SHAPE_REP_ITEMS),
            (M_MAPPED_ITEMS, usize::MAX, usize::MAX),
            (M_NON_DRAWABLE, usize::MAX, usize::MAX),
        ] {
            self.maybe_clear_table(m, v1, v2);
        }
    }
}

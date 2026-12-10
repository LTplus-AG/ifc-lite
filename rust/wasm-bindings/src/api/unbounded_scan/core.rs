// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Streaming lexer state machine and chunk buffer lifecycle for
//! [`super::UnboundedStreamScanner`].

use super::parse::{body_cap_for_type, close_truncated_step_string, stream_rel_kind};
use super::section::SectionTracker;
use super::wire::ChunkOutput;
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

pub(super) const M_SHARED_PLACE: usize = 0;
pub(super) const M_POINT_SPANS: usize = 1;
pub(super) const M_DIR_SPANS: usize = 2;
pub(super) const M_AXES: usize = 3;
pub(super) const M_PLACEMENTS: usize = 4;
pub(super) const M_PROD_SHAPES: usize = 5;
pub(super) const M_SHAPE_REPS: usize = 6;
pub(super) const M_MAPPED_ITEMS: usize = 7;
pub(super) const M_CONTAIN: usize = 8;
pub(super) const M_OMITTED_SHARED: usize = 9;
const MAP_COUNT: usize = 10;

pub(super) const V_SHARED_PARENTS: usize = 0;
pub(super) const V_POINT_PAIRS: usize = 1;
pub(super) const V_DIR_PAIRS: usize = 2;
pub(super) const V_AXIS_QUADS: usize = 3;
pub(super) const V_PLACE_PAIRS: usize = 4;
pub(super) const V_SPATIAL_PLACE_IDS: usize = 5;
pub(super) const V_PROD_SHAPE_REPS: usize = 6;
pub(super) const V_PROD_SHAPE_PAIRS: usize = 7;
pub(super) const V_SHAPE_REP_ITEMS: usize = 8;
pub(super) const V_SHAPE_REP_PAIRS: usize = 9;
pub(super) const V_PRODUCTS: usize = 10;
pub(super) const V_SCRATCH_REFS: usize = 11;
pub(super) const V_REL_TARGETS: usize = 12;
pub(super) const V_REL_RELATING: usize = 13;
pub(super) const V_CONTAIN_IDS: usize = 14;
const VEC_COUNT: usize = 15;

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
    pub rec_id_digits: u8,
    pub rec_id_overflow: bool,
    pub rec_type: TypeBuf,
    pub rec_type_len: usize,
    pub rec_ifc_type: IfcType,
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
    pub rel_cur_digits: u8,
    pub rel_elem_count: u32,
    pub rel_single_id: u32,
    pub rel_truncated: bool,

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
    pub vecs: [Vec<u32>; VEC_COUNT],
}

impl Drop for UnboundedStreamScannerCore {
        #[inline(never)]
    fn drop(&mut self) {}
}

impl UnboundedStreamScannerCore {
        #[inline(never)]
    pub fn new(start_in_data: bool) -> Box<Self> {
        Box::new(Self {
            started_in_data: start_in_data, in_data: start_in_data,
            in_quote: false, in_comment: false, pending_slash: false,
            pending_star: false, pending_quote_close: false, section: SectionTracker::default(),
            rec_active: false, rec_phase: 0, rec_start: 0, rec_id: 0,
            rec_id_digits: 0, rec_id_overflow: false, rec_type: TypeBuf::default(),
            rec_type_len: 0, rec_ifc_type: IfcType::IfcCartesianPoint,
            rec_body: Vec::with_capacity(1024), rec_body_cap: 0, rec_body_truncated: false,
            rec_str_len: 0, rec_str_start: 0, rec_str_truncated: false, rec_stream_rel: 0,
            rel_depth: 0, rel_slot: 0, rel_in_ref: false, rel_cur_id: 0, rel_cur_digits: 0,
            rel_elem_count: 0, rel_single_id: 0, rel_truncated: false,
            cur_block_active: false, cur_block_min_id: 0, cur_block_max_id: 0,
            cur_block_start: 0, cur_block_end: 0,
            spatial_nodes_emitted: 0, spatial_name_bytes_emitted: 0, agg_edges_emitted: 0,
            pending_truncated_count: 0,
            shared_place_mats: Vec::new(),
            point_slab: Vec::with_capacity(64 * 1024), dir_slab: Vec::with_capacity(8 * 1024),
            maps: std::array::from_fn(|_| FxHashMap::default()),
            vecs: [const { Vec::new() }; VEC_COUNT],
        })
    }

    #[cfg(test)]
    pub fn scratch_slot_counts(&self) -> (usize, usize) {
        (self.vecs[V_AXIS_QUADS].len() / 4, self.vecs[V_PLACE_PAIRS].len() / 2)
    }

        #[inline(never)]
    pub fn seed_shared_placements(&mut self, ids: &[u32], parents: &[u32], mats: &[f64]) {
        for (idx, &id) in ids.iter().enumerate() {
            let base = idx * 12;
            if idx >= parents.len() || base + 12 > mats.len() {
                self.pending_truncated_count += 1;
                continue;
            }
            if self.insert_shared_placement(id, parents[idx], &mats[base..base + 12]) == 0
                && self.record_omitted_shared_placement(id)
            {
                self.pending_truncated_count += 1;
            }
        }
    }

    #[inline(never)]
    pub fn process_chunk(&mut self, chunk: &[u8], base_off: u64, flush_eof: bool) -> ChunkOutput {
        let mut out = ChunkOutput::default();
        out.truncated_record_count = self.pending_truncated_count;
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
                if let Some(rel) = memchr::memchr(b'*', &chunk[i..]) {
                    i += rel + 1; self.pending_star = true;
                } else { break; }
                continue;
            }
            if self.in_quote {
                if self.pending_quote_close {
                    self.pending_quote_close = false;
                    if chunk[i] == b'\'' {
                        if self.rec_active && self.rec_phase == 3 {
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
                if let Some(rel) = memchr::memchr(b'\'', &chunk[i..]) {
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
                    self.rec_id = 0; self.rec_id_digits = 0; self.rec_id_overflow = false;
                    self.rec_type_len = 0; self.rec_body.clear(); self.rec_body_cap = 0;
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
        let Some(rel) = memchr::memchr3(b';', b'\'', b'/', &chunk[start..]) else {
            self.append_body_slice(&chunk[start..]);
            if self.rec_stream_rel != 0 { self.feed_rel_stream_slice(&chunk[start..]); }
            return chunk.len();
        };
        let hit = start + rel;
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
                    if self.rec_id_digits < 12 {
                        self.rec_id = self.rec_id.saturating_mul(10).saturating_add(u64::from(b - b'0'));
                    } else { self.rec_id_overflow = true; }
                    self.rec_id_digits = self.rec_id_digits.saturating_add(1);
                } else if b == b'=' {
                    if self.rec_id_digits == 0 { self.rec_active = false; } else { self.rec_phase = 2; }
                } else if is_step_space(b) {
                    if self.rec_id_digits == 0 { self.rec_active = false; } else { self.rec_phase = 1; }
                } else { self.rec_active = false; }
            }
            1 => {
                if b == b'=' { self.rec_phase = 2; }
                else if !is_step_space(b) { self.rec_active = false; }
            }
            2 => {
                if b.is_ascii_alphanumeric() || b == b'_' {
                    if self.rec_type_len < self.rec_type.0.len() {
                        self.rec_type.0[self.rec_type_len] = b.to_ascii_uppercase();
                        self.rec_type_len += 1;
                    }
                } else if b == b'(' {
                    let upper = std::str::from_utf8(&self.rec_type.0[..self.rec_type_len]).unwrap_or("");
                    let ty = IfcType::from_str(upper);
                    self.rec_body_cap = body_cap_for_type(&ty);
                    let valid_id = !self.rec_id_overflow && self.rec_id > 0 && self.rec_id <= u64::from(u32::MAX);
                    self.rec_stream_rel = if valid_id { stream_rel_kind(&ty) } else { 0 };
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
        let take = MAX_REC_STRING_BYTES.saturating_sub(self.rec_str_len).min(s.len());
        if take > 0 { self.append_body_slice(&s[..take]); self.rec_str_len += take; }
        if take < s.len() { self.rec_str_truncated = true; }
    }

        #[inline(never)]
    fn maybe_clear_table(&mut self, m: usize, v1: usize, v2: usize) {
        let over = self.maps[m].len() > 16_384
            || (v1 != usize::MAX && self.vecs[v1].len() > 65_536)
            || (v2 != usize::MAX && self.vecs[v2].len() > 65_536);
        if over {
            self.maps[m].clear();
            if v1 != usize::MAX { self.vecs[v1].clear(); }
            if v2 != usize::MAX { self.vecs[v2].clear(); }
        }
    }

    #[inline(never)]
    fn clear_chunk_scratch(&mut self) {
        self.maps[M_CONTAIN].clear();
        for v in [V_PRODUCTS, V_SPATIAL_PLACE_IDS, V_CONTAIN_IDS] {
            self.vecs[v].clear();
        }
        if self.point_slab.len() > 2 * 1024 * 1024 || self.maps[M_POINT_SPANS].len() > 32_768 || self.vecs[V_POINT_PAIRS].len() > 65_536 {
            self.point_slab.clear(); self.maps[M_POINT_SPANS].clear(); self.vecs[V_POINT_PAIRS].clear();
        }
        if self.dir_slab.len() > 256 * 1024 || self.maps[M_DIR_SPANS].len() > 8_192 || self.vecs[V_DIR_PAIRS].len() > 16_384 {
            self.dir_slab.clear(); self.maps[M_DIR_SPANS].clear(); self.vecs[V_DIR_PAIRS].clear();
        }
        for (m, v1, v2) in [
            (M_AXES, V_AXIS_QUADS, usize::MAX),
            (M_PLACEMENTS, V_PLACE_PAIRS, usize::MAX),
            (M_PROD_SHAPES, V_PROD_SHAPE_PAIRS, V_PROD_SHAPE_REPS),
            (M_SHAPE_REPS, V_SHAPE_REP_PAIRS, V_SHAPE_REP_ITEMS),
            (M_MAPPED_ITEMS, usize::MAX, usize::MAX),
        ] {
            self.maybe_clear_table(m, v1, v2);
        }
    }
}

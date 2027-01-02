// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Streaming lexer state machine and chunk buffer lifecycle for
//! [`super::UnboundedStreamScanner`].

use super::after_quote::AfterQuote;
use super::header::Phase;
use super::parse::{close_truncated_step_string, find_byte, guid_literal_start, K_CONTEXT, K_FACE_SET, K_POINT_LIST, K_SHAPE_REP, K_SPATIAL_FIRST, K_SPATIAL_LAST};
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
    #[cfg_attr(wasm_core_opt_size, optimize(size))] fn default() -> Self { Self([0; 64]) }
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
    pub(super) after_quote: AfterQuote,
    quote_tail: [u8; 3],
    pub section: SectionTracker,

    pub rec_active: bool,
    pub rec_phase: Phase,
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
    pub rel_guid_boundary: Option<u8>,
    pub rel_depth: u32,
    pub rel_slot: u8,
    pub rel_in_ref: bool,
    pub rel_cur_id: u64,
    pub rel_elem_count: u32,
    pub rel_single_id: u32,
    pub rel_truncated: bool,
    pub contexts: FxHashMap<u32, super::representation::Context>,
    pub promotions: super::promotion::Promotions,
    pub(super) points: super::point_lists::PointLists,
    #[cfg(test)]
    pub promotion_visits: usize,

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
    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub fn new(start_in_data: bool) -> Box<Self> {
        Box::new(Self {
            started_in_data: start_in_data, in_data: start_in_data,
            in_quote: false, in_comment: false, pending_slash: false,
            pending_star: false, pending_quote_close: false, after_quote: AfterQuote::Settled, quote_tail: [0; 3],
            section: SectionTracker::default(),
            rec_active: false, rec_phase: Phase::Id, rec_start: 0, rec_id: 0,
            rec_id_has_digits: false, rec_type: TypeBuf::default(),
            rec_type_len: 0, rec_ifc_type: IfcType::IfcCartesianPoint, rec_kind: 0,
            rec_body: Vec::new(), rec_body_cap: 0, rec_body_truncated: false,
            rec_str_len: 0, rec_str_start: 0, rec_str_truncated: false, rec_stream_rel: 0,
            rel_guid_boundary: None, rel_depth: 0, rel_slot: 0, rel_in_ref: false, rel_cur_id: 0,
            rel_elem_count: 0, rel_single_id: 0, rel_truncated: false,
            contexts: Default::default(), promotions: Default::default(), points: Default::default(),
            #[cfg(test)]
            promotion_visits: 0,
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

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn m(&self, i: usize) -> &FxHashMap<u32, u32> { &self.maps[i] }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn m_get(&self, i: usize, k: u32) -> Option<u32> { map_get(&self.maps[i], k) }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn m_put(&mut self, i: usize, k: u32, v: u32) { map_put(&mut self.maps[i], k, v); }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn m_clear(&mut self, i: usize) { map_clear(&mut self.maps[i]); }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn v(&self, i: usize) -> &[u32] { &self.vecs[i] }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn vm(&mut self, i: usize) -> &mut Vec<u32> { &mut self.vecs[i] }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn v_push(&mut self, i: usize, x: u32) { push_u32(&mut self.vecs[i], x); }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn v_extend(&mut self, i: usize, s: &[u32]) { extend_u32(&mut self.vecs[i], s); }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn v_clear(&mut self, i: usize) { self.vecs[i].clear(); }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn rec_type_str(&self) -> &str {
        self.rec_type.0.get(..self.rec_type_len).and_then(|s| core::str::from_utf8(s).ok()).unwrap_or("")
    }

    #[cfg(test)]
    pub fn scratch_slot_counts(&self) -> (usize, usize) {
        (self.vecs[V_AXIS_QUADS].len() / 4, self.vecs[V_PLACE_PAIRS].len() / 2)
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub fn seed_shared_placements(&mut self, ids: &[u32], parents: &[u32], mats: &[f64]) {
        for (idx, &id) in ids.iter().enumerate() {
            let (Some(&parent), Some(mat)) = (parents.get(idx), mats.get(idx * 12..idx * 12 + 12)) else {
                self.pending_truncated_count += 1;
                continue;
            };
            // Remove retry keys while the old axis is still available.
            self.forget_pending(id);
            self.forget_shared_inputs(id);
            if self.insert_shared_placement(id, parent, mat) == 0 {
                if self.record_omitted_shared_placement(id) { self.pending_truncated_count += 1; }
                continue;
            }
            self.maps[M_OMITTED_SHARED].remove(&id);
            if self.m_get(M_PLACEMENTS, id).is_some() {
                // Axis 0 cannot resolve, so lookups use the seeded matrix.
                // Reuse the slot and detach the old parent's child count
                // through the same path as a subsequent STEP redefinition.
                self.store_placement(id, 0, 0, false);
            }
        }
    }

    // Retain only the possible \S\ prefix across pushes, even outside records
    // and after a bounded string capture has stopped accepting bytes.
    #[cfg_attr(wasm_core_opt_size, optimize(size))] fn remember_quote_tail(&mut self, bytes: &[u8]) {
        let n = bytes.len().min(3);
        self.quote_tail.rotate_left(n);
        self.quote_tail[3 - n..].copy_from_slice(&bytes[bytes.len() - n..]);
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub fn process_chunk(&mut self, chunk: &[u8], base_off: u64, flush_eof: bool) -> Result<ChunkOutput, &'static str> {
        base_off.checked_add(chunk.len() as u64).ok_or("STEP chunk end exceeds u64")?;
        let mut out = ChunkOutput { truncated_record_count: self.pending_truncated_count, ..ChunkOutput::default() };
        self.pending_truncated_count = 0;
        self.clear_chunk_scratch(&mut out);
        let len = chunk.len();
        let mut i = 0usize;
        while i < len {
            if self.in_comment {
                if self.pending_star {
                    self.pending_star = false;
                    if chunk[i] == b'/' {
                        self.in_comment = false;
                        if self.rec_active && self.rec_phase == Phase::Body { self.append_body_byte(b' '); }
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
                        if self.rec_active && self.rec_phase == Phase::Body && !self.rec_str_truncated {
                            if self.rec_str_len + 2 <= MAX_REC_STRING_BYTES {
                                self.append_body_slice(b"''"); self.rec_str_len += 2;
                            } else { self.rec_str_truncated = true; }
                        }
                        i += 1; continue;
                    }
                    if self.rec_active && self.rec_phase == Phase::Body { self.finish_record_string(); }
                    self.in_quote = false;
                    self.rec_str_truncated = false;
                    self.judge_quote(chunk[i]);
                    continue;
                }
                let start = i;
                let quote = if self.rec_active { find_byte(&chunk[i..], b'\'') } else {
                    match self.section.read_header_string(&chunk[i..]) {
                        Some((data, true)) => {
                            self.in_quote = false;
                            self.quote_tail = [0; 3];
                            i += data; continue;
                        }
                        quote => quote.map(|(at, _)| at),
                    }
                };
                if let Some(rel) = quote {
                    let hit = i + rel;
                    self.remember_quote_tail(&chunk[start..hit]);
                    let operand = ifc_lite_core::step_encoding::is_page_quote_operand(&self.quote_tail, 3);
                    self.quote_tail = [0; 3];
                    if self.rec_active && self.rec_phase == Phase::Body {
                        self.append_string_slice(&chunk[start..hit + usize::from(operand)]);
                    }
                    i = hit + 1;
                    self.pending_quote_close = !operand;
                } else {
                    self.remember_quote_tail(&chunk[start..]);
                    if self.rec_active && self.rec_phase == Phase::Body { self.append_string_slice(&chunk[start..len]); }
                    break;
                }
                continue;
            }
            if self.after_quote != AfterQuote::Settled {
                i = self.step_after_quote(chunk, i, base_off, &mut out);
                continue;
            }
            if self.pending_slash {
                self.pending_slash = false;
                if chunk[i] == b'*' {
                    self.in_comment = true;
                    if !self.rec_active { self.section.finalize_token(); }
                    else if self.rec_phase != Phase::Body {
                        self.step_record_header(b' ', base_off + i as u64, &mut out);
                    } else if self.rec_stream_rel != 0 { self.flush_rel_ref(); }
                    i += 1; continue;
                }
                if self.rec_active && self.rec_phase == Phase::Body { self.append_body_byte(b'/'); }
                else if self.rec_active { self.rec_phase = Phase::Body; }
                else { self.section.feed_byte(b'/', &mut self.in_data); }
            }
            if self.rec_active && self.rec_phase == Phase::Body {
                i = self.step_record_body(chunk, i, base_off, &mut out);
                continue;
            }
            let b = chunk[i];
            if b == b'/' { self.pending_slash = true; i += 1; continue; }
            if b == b'\'' {
                i += 1;
                // No string stands before a record's `(` or between records.
                if self.rec_active { self.refuse_record(AfterQuote::Hunt, &mut out); continue; }
                self.section.on_quote_start();
                self.in_quote = !self.in_data;
                continue;
            }
            if !self.rec_active {
                if !self.in_data { self.section.feed_byte(b, &mut self.in_data); i += 1; continue; }
                if b == b'#' {
                    self.begin_record(base_off + (i as u64));
                    self.rec_active = true; self.section.reset();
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
                || self.pending_slash
                || (!self.started_in_data && !self.section.file_complete);
            self.flush_cur_block(&mut out);
        }
        Ok(out)
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    fn step_record_body(&mut self, chunk: &[u8], start: usize, base_off: u64, out: &mut ChunkOutput) -> usize {
        let mut hit = start;
        if self.rec_kind == K_POINT_LIST { hit += self.points.read(&chunk[start..]); }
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

    #[cfg_attr(wasm_core_opt_size, optimize(size))] fn finish_record_string(&mut self) {
        if self.rec_body_cap == 0 { return; }
        if self.rec_str_truncated && self.rec_body.len() < self.rec_body_cap {
            // Keep the quotes for later slots, but never hash a clipped prefix.
            if self.rec_ifc_type.is_subtype_of(IfcType::IfcRoot)
                && guid_literal_start(&self.rec_body).is_some_and(|i| i + 1 == self.rec_str_start)
            {
                self.rec_body.truncate(self.rec_str_start);
                self.rec_body_truncated = true;
            } else {
                if matches!(self.rec_kind, K_SPATIAL_FIRST..=K_SPATIAL_LAST | K_SHAPE_REP | K_CONTEXT) {
                    self.v_push(V_CLIPPED_STRINGS, self.rec_str_start as u32);
                }
                close_truncated_step_string(&mut self.rec_body, self.rec_str_start);
                self.rec_body.truncate(self.rec_body_cap);
            }
        }
        self.append_body_byte(b'\'');
        if self.rec_stream_rel != 0 { self.rec_body_cap = 0; }
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn append_body_byte(&mut self, b: u8) { self.append_body_slice(&[b]); }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    fn append_body_slice(&mut self, mut s: &[u8]) {
        if self.rec_body_cap == 0 {
            // Streamed relationships stop capture at the closing quote. Keep
            // only the first non-trivia byte after it, even across pushes.
            if self.rec_stream_rel != 0 && self.rel_guid_boundary.is_none() {
                self.rel_guid_boundary = s.iter().copied().find(|&b| !is_step_space(b));
            }
            return;
        }
        if s.is_empty() { return; }
        // Comments arrive as spaces. Reserve the streamed prefix for the first
        // attribute without stripping anything inside the quoted GlobalId.
        if self.rec_stream_rel != 0 && self.rec_body == b"(" {
            while s.first().is_some_and(|&b| is_step_space(b)) { s = &s[1..]; }
            if !s.is_empty() && s[0] != b'\'' {
                self.rec_body_cap = 0;
                return;
            }
        }
        let rem = self.rec_body_cap.saturating_sub(self.rec_body.len());
        let take = rem.min(s.len());
        if take > 0 { self.rec_body.extend_from_slice(&s[..take]); }
        if s.len() > rem && self.rec_stream_rel == 0 && self.rec_kind != K_FACE_SET { self.rec_body_truncated = true; }
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    fn append_string_slice(&mut self, s: &[u8]) {
        if self.rec_str_truncated { return; }
        let take = MAX_REC_STRING_BYTES.saturating_sub(self.rec_str_len).min(s.len());
        if take > 0 { self.append_body_slice(&s[..take]); self.rec_str_len += take; }
        if take < s.len() { self.rec_str_truncated = true; }
    }
}

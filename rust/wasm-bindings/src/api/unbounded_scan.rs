// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Streaming 64-bit STEP scanner for `?perf.unbounded=1`.
//!
//! Carries complete lexical state (strings, doubled-quote escapes, `/* */`
//! comments, `DATA;`/`ENDSEC;` sections, and cross-chunk records) across fixed
//! 4–8 MiB chunks without buffering giant geometry bodies.

use super::unbounded_scan_parse::body_cap_for_type;
use super::unbounded_scan_wire::{chunk_output_to_js, ChunkOutput};
use rustc_hash::FxHashMap;
use wasm_bindgen::prelude::*;

pub(super) const BLOCK_TARGET_BYTES: u64 = 256 * 1024;
pub(super) const MAX_SHARED_PLACEMENTS: usize = 65_536;
pub(super) const MAX_SPATIAL_NODES: usize = 16_384;
pub(super) const MAX_SPATIAL_NAME_BYTES: usize = 512 * 1024;
pub(super) const MAX_PLACEMENT_HOPS: usize = 24;

pub(super) struct PendingProduct {
    pub id: u32,
    pub rgba8: u32,
    pub placement_id: u32,
    pub rep_id: u32,
    pub start: u64,
    pub len: u32,
}

/// Stateful streaming STEP lexer & index extractor for unbounded IFC files.
#[wasm_bindgen]
pub struct UnboundedStreamScanner {
    pub(super) in_data: bool,
    pub(super) in_quote: bool,
    pub(super) in_comment: bool,
    pub(super) pending_slash: bool,
    pub(super) pending_star: bool,
    pub(super) pending_quote_close: bool,
    pub(super) tok_ring: [u8; 8],
    pub(super) tok_len: usize,

    pub(super) rec_active: bool,
    pub(super) rec_phase: u8,
    pub(super) rec_start: u64,
    pub(super) rec_id: u64,
    pub(super) rec_id_digits: u8,
    pub(super) rec_id_overflow: bool,
    pub(super) rec_type: [u8; 64],
    pub(super) rec_type_len: usize,
    pub(super) rec_body: Vec<u8>,
    pub(super) rec_body_cap: usize,
    pub(super) rec_is_contained: bool,
    pub(super) contained_depth: u32,
    pub(super) contained_slot: u8,
    pub(super) contained_in_ref: bool,
    pub(super) contained_elem_count: u32,
    pub(super) contained_storey_id: u64,
    pub(super) contained_storey_digits: u8,

    pub(super) cur_block_active: bool,
    pub(super) cur_block_min_id: u32,
    pub(super) cur_block_max_id: u32,
    pub(super) cur_block_start: u64,
    pub(super) cur_block_end: u64,

    pub(super) shared_placements: FxHashMap<u32, (u32, [f64; 12])>,
    pub(super) spatial_nodes_emitted: usize,
    pub(super) spatial_name_bytes_emitted: usize,

    pub(super) point_slab: Vec<u8>,
    pub(super) point_spans: FxHashMap<u32, (u32, u32)>,
    pub(super) dir_slab: Vec<u8>,
    pub(super) dir_spans: FxHashMap<u32, (u32, u32)>,
    pub(super) chunk_axes: FxHashMap<u32, (u32, u32, u32)>,
    pub(super) chunk_placements: FxHashMap<u32, (u32, u32)>,
    pub(super) chunk_spatial_place_ids: Vec<u32>,
    pub(super) chunk_spatial_contains: FxHashMap<u32, u32>,
    pub(super) chunk_prod_shapes: FxHashMap<u32, u32>,
    pub(super) chunk_shape_reps: FxHashMap<u32, u32>,
    pub(super) chunk_mapped_items: FxHashMap<u32, u32>,
    pub(super) chunk_products: Vec<PendingProduct>,
    pub(super) scratch_refs: Vec<u32>,
}

#[wasm_bindgen]
impl UnboundedStreamScanner {
    #[wasm_bindgen(constructor)]
    pub fn new(start_in_data: bool) -> Self {
        Self {
            in_data: start_in_data,
            in_quote: false,
            in_comment: false,
            pending_slash: false,
            pending_star: false,
            pending_quote_close: false,
            tok_ring: [0; 8],
            tok_len: 0,
            rec_active: false,
            rec_phase: 0,
            rec_start: 0,
            rec_id: 0,
            rec_id_digits: 0,
            rec_id_overflow: false,
            rec_type: [0; 64],
            rec_type_len: 0,
            rec_body: Vec::with_capacity(1024),
            rec_body_cap: 0,
            rec_is_contained: false,
            contained_depth: 0,
            contained_slot: 0,
            contained_in_ref: false,
            contained_elem_count: 0,
            contained_storey_id: 0,
            contained_storey_digits: 0,
            cur_block_active: false,
            cur_block_min_id: 0,
            cur_block_max_id: 0,
            cur_block_start: 0,
            cur_block_end: 0,
            shared_placements: FxHashMap::default(),
            spatial_nodes_emitted: 0,
            spatial_name_bytes_emitted: 0,
            point_slab: Vec::with_capacity(64 * 1024),
            point_spans: FxHashMap::default(),
            dir_slab: Vec::with_capacity(8 * 1024),
            dir_spans: FxHashMap::default(),
            chunk_axes: FxHashMap::default(),
            chunk_placements: FxHashMap::default(),
            chunk_spatial_place_ids: Vec::new(),
            chunk_spatial_contains: FxHashMap::default(),
            chunk_prod_shapes: FxHashMap::default(),
            chunk_shape_reps: FxHashMap::default(),
            chunk_mapped_items: FxHashMap::default(),
            chunk_products: Vec::new(),
            scratch_refs: Vec::new(),
        }
    }

    #[wasm_bindgen(js_name = seedSharedPlacements)]
    pub fn seed_shared_placements(&mut self, ids: &[u32], parents: &[u32], mats: &[f64]) {
        for (idx, (&id, &parent)) in ids.iter().zip(parents.iter()).enumerate() {
            if self.shared_placements.len() >= MAX_SHARED_PLACEMENTS { break; }
            let base = idx * 12;
            if base + 12 <= mats.len() {
                let mut m = [0.0f64; 12];
                m.copy_from_slice(&mats[base..base + 12]);
                self.shared_placements.insert(id, (parent, m));
            }
        }
    }

    #[wasm_bindgen(js_name = pushChunk)]
    pub fn push_chunk(&mut self, chunk: &[u8], offset_lo: u32, offset_hi: u32) -> JsValue {
        let base_off = u64::from(offset_lo) | (u64::from(offset_hi) << 32);
        let out = self.process_chunk_internal(chunk, base_off, false);
        chunk_output_to_js(&out)
    }

    #[wasm_bindgen(js_name = finish)]
    pub fn finish(&mut self) -> JsValue {
        let out = self.process_chunk_internal(&[], 0, true);
        chunk_output_to_js(&out)
    }
}

impl UnboundedStreamScanner {
    pub(super) fn process_chunk_internal(
        &mut self,
        chunk: &[u8],
        base_off: u64,
        flush_eof: bool,
    ) -> ChunkOutput {
        let mut out = ChunkOutput::default();
        self.clear_chunk_scratch();
        let len = chunk.len();
        let mut i = 0usize;
        while i < len {
            if self.in_comment {
                if self.pending_star {
                    self.pending_star = false;
                    if chunk[i] == b'/' {
                        self.in_comment = false;
                        if self.rec_active && self.rec_phase == 3 {
                            self.append_body_byte(b' ');
                        }
                        i += 1;
                        continue;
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
                        if self.rec_active && self.rec_phase == 3 { self.append_body_byte(b'\''); }
                        i += 1; continue;
                    }
                    self.in_quote = false;
                    continue;
                }
                let start = i;
                if let Some(rel) = memchr::memchr(b'\'', &chunk[i..]) {
                    let hit = i + rel;
                    self.append_body_slice(&chunk[start..=hit]);
                    i = hit + 1; self.pending_quote_close = true;
                } else {
                    self.append_body_slice(&chunk[start..len]); break;
                }
                continue;
            }
            if self.pending_slash {
                self.pending_slash = false;
                if chunk[i] == b'*' {
                    self.in_comment = true;
                    if !self.rec_active { self.tok_len = 0; }
                    i += 1;
                    continue;
                }
                if self.rec_active && self.rec_phase == 3 { self.append_body_byte(b'/'); }
            }
            if self.rec_active && self.rec_phase == 3 {
                let start = i;
                match memchr::memchr3(b';', b'\'', b'/', &chunk[i..]) {
                    Some(rel) => {
                        let hit = i + rel;
                        match chunk[hit] {
                            b';' => {
                                self.append_body_slice(&chunk[start..hit]);
                                if self.rec_is_contained { self.feed_contained_slice(&chunk[start..hit]); }
                                self.finish_record(base_off + (hit as u64) + 1, &mut out);
                            }
                            b'\'' => {
                                self.append_body_slice(&chunk[start..=hit]);
                                if self.rec_is_contained { self.feed_contained_slice(&chunk[start..hit]); }
                                self.in_quote = true;
                            }
                            _ => {
                                self.append_body_slice(&chunk[start..hit]);
                                if self.rec_is_contained { self.feed_contained_slice(&chunk[start..hit]); }
                                self.pending_slash = true;
                            }
                        }
                        i = hit + 1;
                    }
                    None => {
                        self.append_body_slice(&chunk[start..len]);
                        if self.rec_is_contained { self.feed_contained_slice(&chunk[start..len]); }
                        break;
                    }
                }
                continue;
            }
            let b = chunk[i];
            if b == b'/' { self.pending_slash = true; i += 1; continue; }
            if b == b'\'' { self.in_quote = true; self.tok_len = 0; i += 1; continue; }
            if !self.rec_active {
                if !self.in_data { self.feed_section_byte(b); i += 1; continue; }
                if b == b'#' {
                    self.rec_active = true; self.rec_phase = 0; self.rec_start = base_off + (i as u64);
                    self.rec_id = 0; self.rec_id_digits = 0; self.rec_id_overflow = false;
                    self.rec_type_len = 0; self.rec_body.clear(); self.rec_body_cap = 0;
                    self.rec_is_contained = false; self.tok_len = 0;
                } else { self.feed_section_byte(b); }
                i += 1; continue;
            }
            match self.rec_phase {
                0 => {
                    if b.is_ascii_digit() {
                        if self.rec_id_digits < 12 {
                            self.rec_id = self.rec_id.saturating_mul(10).saturating_add(u64::from(b - b'0'));
                        } else { self.rec_id_overflow = true; }
                        self.rec_id_digits = self.rec_id_digits.saturating_add(1);
                    } else if b == b'=' {
                        if self.rec_id_digits == 0 { self.rec_active = false; } else { self.rec_phase = 2; }
                    } else if b.is_ascii_whitespace() {
                        if self.rec_id_digits == 0 { self.rec_active = false; } else { self.rec_phase = 1; }
                    } else { self.rec_active = false; }
                }
                1 => {
                    if b == b'=' { self.rec_phase = 2; }
                    else if !b.is_ascii_whitespace() { self.rec_active = false; }
                }
                2 => {
                    if b.is_ascii_alphanumeric() || b == b'_' {
                        if self.rec_type_len < self.rec_type.len() {
                            self.rec_type[self.rec_type_len] = b.to_ascii_uppercase();
                            self.rec_type_len += 1;
                        }
                    } else if b == b'(' {
                        let upper = std::str::from_utf8(&self.rec_type[..self.rec_type_len]).unwrap_or("");
                        self.rec_body_cap = body_cap_for_type(upper);
                        self.rec_is_contained = upper == "IFCRELCONTAINEDINSPATIALSTRUCTURE";
                        if self.rec_is_contained {
                            self.contained_depth = 1; self.contained_slot = 0; self.contained_in_ref = false;
                            self.contained_elem_count = 0; self.contained_storey_id = 0; self.contained_storey_digits = 0;
                        }
                        self.rec_phase = 3;
                        self.append_body_byte(b'(');
                    } else if b == b';' {
                        self.finish_record(base_off + (i as u64) + 1, &mut out);
                    } else if !b.is_ascii_whitespace() && self.rec_type_len > 0 {
                        self.rec_body_cap = 512; self.rec_phase = 3; self.append_body_byte(b);
                    } else if !b.is_ascii_whitespace() { self.rec_active = false; }
                }
                _ => {}
            }
            i += 1;
        }
        self.resolve_chunk_products(&mut out);
        self.flush_spatial_contains(&mut out);
        if flush_eof {
            out.truncated_eof = self.rec_active || self.in_quote || self.in_comment;
            self.flush_cur_block(&mut out);
        }
        out
    }

    #[inline]
    fn append_body_byte(&mut self, b: u8) {
        if self.rec_body.len() < self.rec_body_cap { self.rec_body.push(b); }
    }

    #[inline]
    fn append_body_slice(&mut self, s: &[u8]) {
        let rem = self.rec_body_cap.saturating_sub(self.rec_body.len());
        if rem > 0 { self.rec_body.extend_from_slice(&s[..rem.min(s.len())]); }
    }

    fn feed_contained_slice(&mut self, s: &[u8]) {
        for &b in s {
            if b == b'(' { self.contained_depth = self.contained_depth.saturating_add(1); self.contained_in_ref = false; }
            else if b == b')' { self.contained_depth = self.contained_depth.saturating_sub(1); self.contained_in_ref = false; }
            else if b == b',' && self.contained_depth == 1 {
                self.contained_slot = self.contained_slot.saturating_add(1);
                self.contained_in_ref = false;
            } else if self.contained_slot == 4 {
                if b == b'#' { self.contained_in_ref = true; }
                else if b.is_ascii_digit() && self.contained_in_ref {
                    self.contained_elem_count = self.contained_elem_count.saturating_add(1);
                    self.contained_in_ref = false;
                } else { self.contained_in_ref = false; }
            } else if self.contained_slot == 5 && self.contained_depth == 1 {
                if b == b'#' { self.contained_in_ref = true; self.contained_storey_id = 0; self.contained_storey_digits = 0; }
                else if b.is_ascii_digit() && self.contained_in_ref {
                    if self.contained_storey_digits < 12 {
                        self.contained_storey_id = self.contained_storey_id.saturating_mul(10).saturating_add(u64::from(b - b'0'));
                    }
                    self.contained_storey_digits = self.contained_storey_digits.saturating_add(1);
                } else { self.contained_in_ref = false; }
            }
        }
    }

    fn feed_section_byte(&mut self, b: u8) {
        if b.is_ascii_alphabetic() || b == b';' || b == b'-' {
            let up = b.to_ascii_uppercase();
            if self.tok_len < self.tok_ring.len() {
                self.tok_ring[self.tok_len] = up; self.tok_len += 1;
            } else {
                self.tok_ring.copy_within(1.., 0); self.tok_ring[7] = up;
            }
            if up == b';' {
                let s = &self.tok_ring[..self.tok_len];
                if s == b"DATA;" { self.in_data = true; }
                else if s == b"ENDSEC;" && self.in_data { self.in_data = false; }
                self.tok_len = 0;
            }
        } else if !b.is_ascii_whitespace() { self.tok_len = 0; }
    }

    fn clear_chunk_scratch(&mut self) {
        self.chunk_products.clear();
        self.chunk_spatial_place_ids.clear();
        self.chunk_spatial_contains.clear();
        if self.point_slab.len() > 2 * 1024 * 1024 || self.point_spans.len() > 32_768 {
            self.point_slab.clear(); self.point_spans.clear();
        }
        if self.dir_slab.len() > 256 * 1024 || self.dir_spans.len() > 8_192 {
            self.dir_slab.clear(); self.dir_spans.clear();
        }
        if self.chunk_axes.len() > 16_384 { self.chunk_axes.clear(); }
        if self.chunk_placements.len() > 16_384 { self.chunk_placements.clear(); }
        if self.chunk_prod_shapes.len() > 16_384 { self.chunk_prod_shapes.clear(); }
        if self.chunk_shape_reps.len() > 16_384 { self.chunk_shape_reps.clear(); }
        if self.chunk_mapped_items.len() > 16_384 { self.chunk_mapped_items.clear(); }
    }
}

#[cfg(test)]
#[path = "unbounded_scan_tests.rs"]
mod tests;

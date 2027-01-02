// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Record headers. Whitespace and comments both separate STEP tokens.

use super::core::UnboundedStreamScannerCore;
use super::parse::{body_cap_for_kind, classify_type, K_POINT_LIST, REL_CONTAINED, REL_PROPS};
use super::wire::ChunkOutput;
use ifc_lite_core::{parser::is_step_space, IfcType};

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Phase {
    Id,
    Equals,
    Type,
    AfterType,
    Body,
}

impl UnboundedStreamScannerCore {
    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn begin_record(&mut self, start: u64) {
        self.rec_phase = Phase::Id; self.rec_start = start;
        self.rec_id = 0; self.rec_id_has_digits = false;
        self.rec_type_len = 0; self.rec_kind = 0; self.rec_body.clear(); self.rec_body_cap = 0;
        self.v_clear(super::wire::V_CLIPPED_STRINGS);
        self.rec_body_truncated = false; self.rec_stream_rel = 0;
        self.rel_truncated = false; self.rel_guid_boundary = None;
    }

    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn push_id_digit(&mut self, b: u8) {
        if self.rec_id <= u64::from(u32::MAX) {
            self.rec_id = self.rec_id * 10 + u64::from(b - b'0');
        }
        self.rec_id_has_digits = true;
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn step_record_header(&mut self, b: u8, next_abs: u64, out: &mut ChunkOutput) {
        match self.rec_phase {
            Phase::Id if b.is_ascii_digit() => self.push_id_digit(b),
            Phase::Id | Phase::Equals if self.rec_id_has_digits && b == b'=' => {
                self.rec_phase = Phase::Type;
            }
            Phase::Id | Phase::Equals if self.rec_id_has_digits && is_step_space(b) => {
                self.rec_phase = Phase::Equals;
            }
            Phase::Id | Phase::Equals => self.rec_active = false,
            Phase::Type if b.is_ascii_alphanumeric() || b == b'_' => {
                if let Some(slot) = self.rec_type.0.get_mut(self.rec_type_len) {
                    *slot = b.to_ascii_uppercase();
                    self.rec_type_len += 1;
                } else {
                    self.rec_phase = Phase::Body;
                }
            }
            Phase::Type | Phase::AfterType if is_step_space(b) => {
                if self.rec_type_len != 0 {
                    self.rec_phase = Phase::AfterType;
                }
            }
            Phase::Type | Phase::AfterType if b == b'(' && self.rec_type_len != 0 => {
                self.rec_ifc_type = IfcType::from_str(self.rec_type_str());
                let kind = classify_type(&self.rec_ifc_type);
                self.rec_kind = kind;
                self.rec_body_cap = body_cap_for_kind(kind);
                if kind == K_POINT_LIST { self.points.begin(); }
                if (1..=u64::from(u32::MAX)).contains(&self.rec_id)
                    && (REL_PROPS..=REL_CONTAINED).contains(&kind)
                {
                    self.rec_stream_rel = kind;
                    self.reset_rel_stream();
                }
                self.rec_phase = Phase::Body;
                if self.rec_body_cap != 0 {
                    self.rec_body.push(b'(');
                }
            }
            _ if b == b';' => self.finish_record(next_abs, out),
            // Consume to the next unquoted semicolon with the capture budget
            // still zero. Only a complete header enables metadata extraction.
            _ => self.rec_phase = Phase::Body,
        }
    }
}

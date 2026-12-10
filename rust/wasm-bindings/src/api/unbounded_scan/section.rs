// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Streaming ISO 10303-21 section marker (`DATA;` / `DATA(...);` / `ENDSEC;`)
//! state machine for [`super::UnboundedStreamScanner`].

use ifc_lite_core::parser::is_step_space;

#[derive(Default)]
pub(super) struct SectionTracker {
    tok: [u8; 8],
    tok_len: u8,
    overflow: bool,
    keyword: u8, // 0 = none, 1 = DATA, 2 = ENDSEC, 3 = invalid/other
    pub paren_depth: u32,
    pub saw_data_closed: bool,
}

impl SectionTracker {
    #[inline(never)]
    pub fn reset(&mut self) {
        self.tok_len = 0;
        self.overflow = false;
        self.keyword = 0;
        self.paren_depth = 0;
    }

    /// True if EOF arrived mid-`DATA` / `DATA(...)` header before `;`.
    #[inline(never)]
    pub fn has_pending_data(&self) -> bool {
        self.paren_depth > 0
            || self.keyword == 1
            || (self.keyword == 0 && !self.overflow && self.tok_len == 4 && &self.tok[..4] == b"DATA")
    }

    #[inline(never)]
    pub fn on_quote_start(&mut self) {
        if self.paren_depth == 0 {
            self.keyword = 3;
            self.tok_len = 0;
            self.overflow = false;
        }
    }

    #[inline(never)]
    pub fn finalize_token(&mut self) {
        if self.tok_len == 0 && !self.overflow {
            return;
        }
        if self.keyword == 0 && !self.overflow {
            let s = self.tok.get(..self.tok_len as usize).unwrap_or(&[]);
            self.keyword = if s == b"DATA" {
                1
            } else if s == b"ENDSEC" {
                2
            } else {
                3
            };
        } else {
            self.keyword = 3;
        }
        self.tok_len = 0;
        self.overflow = false;
    }

    #[inline(never)]
    pub fn feed_byte(&mut self, b: u8, in_data: &mut bool) {
        if b == b';' {
            if self.paren_depth == 0 {
                self.finalize_token();
                if self.keyword == 1 {
                    *in_data = true;
                } else if self.keyword == 2 && *in_data {
                    *in_data = false;
                    self.saw_data_closed = true;
                }
            }
            self.reset();
        } else if self.paren_depth > 0 {
            if b == b'(' {
                self.paren_depth = self.paren_depth.saturating_add(1);
            } else if b == b')' {
                self.paren_depth -= 1;
            }
        } else if b == b'(' {
            self.finalize_token();
            if self.keyword != 1 {
                self.keyword = 3;
            }
            self.paren_depth = 1;
        } else if b.is_ascii_alphanumeric() || b == b'_' || b == b'-' {
            if self.keyword != 0 {
                self.keyword = 3;
            } else if let Some(slot) = self.tok.get_mut(self.tok_len as usize) {
                *slot = b.to_ascii_uppercase();
                self.tok_len += 1;
            } else {
                self.overflow = true;
            }
        } else if is_step_space(b) {
            self.finalize_token();
        } else {
            self.on_quote_start();
        }
    }
}

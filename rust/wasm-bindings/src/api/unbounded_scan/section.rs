// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Streaming ISO 10303-21 section and exchange file marker
//! state machine for [`super::UnboundedStreamScanner`].

use ifc_lite_core::parser::is_step_space;

const FILE_END: &[u8] = b"END-ISO-10303-21";

#[derive(Default, PartialEq)]
enum Keyword {
    #[default]
    Empty,
    Data,
    EndSection,
    EndFile,
    Other,
}

#[derive(Default)]
pub(super) struct SectionTracker {
    tok: [u8; FILE_END.len()],
    tok_len: u8,
    overflow: bool,
    keyword: Keyword,
    paren_depth: u32,
    saw_data_closed: bool,
    saw_terminator: bool,
    pub file_complete: bool,
}

impl SectionTracker {
    #[inline(never)]
    pub fn reset(&mut self) {
        self.tok_len = 0;
        self.overflow = false;
        self.keyword = Keyword::Empty;
        self.paren_depth = 0;
    }

    #[inline(never)]
    pub fn on_quote_start(&mut self) {
        self.file_complete = false;
        if self.paren_depth == 0 {
            self.keyword = Keyword::Other;
            self.tok_len = 0;
            self.overflow = false;
        }
    }

    #[inline(never)]
    pub fn finalize_token(&mut self) {
        if self.tok_len == 0 && !self.overflow {
            return;
        }
        if self.keyword == Keyword::Empty && !self.overflow {
            self.keyword = match &self.tok[..self.tok_len as usize] {
                b"DATA" => Keyword::Data,
                b"ENDSEC" => Keyword::EndSection,
                FILE_END => Keyword::EndFile,
                _ => Keyword::Other,
            };
        } else {
            self.keyword = Keyword::Other;
        }
        self.tok_len = 0;
        self.overflow = false;
    }

    #[inline(never)]
    pub fn feed_byte(&mut self, b: u8, in_data: &mut bool) {
        // Only trailing whitespace and complete comments leave the terminator intact.
        if self.file_complete && !is_step_space(b) { self.file_complete = false; }
        if b == b';' {
            if self.paren_depth == 0 {
                self.finalize_token();
                if self.keyword == Keyword::Data {
                    *in_data = true;
                } else if self.keyword == Keyword::EndSection && *in_data {
                    *in_data = false;
                    self.saw_data_closed = true;
                } else if self.keyword == Keyword::EndFile && !*in_data && self.saw_data_closed {
                    self.file_complete = !self.saw_terminator;
                    self.saw_terminator = true;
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
            if self.keyword != Keyword::Data {
                self.keyword = Keyword::Other;
            }
            self.paren_depth = 1;
        } else if b.is_ascii_alphanumeric() || b == b'_' || b == b'-' {
            if self.keyword != Keyword::Empty {
                self.keyword = Keyword::Other;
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

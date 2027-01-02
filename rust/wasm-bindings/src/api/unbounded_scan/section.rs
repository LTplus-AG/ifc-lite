// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Streaming ISO 10303-21 section and exchange file marker
//! state machine for [`super::UnboundedStreamScanner`].

use ifc_lite_core::parser::is_step_space;

const FILE_END: &[u8] = b"END-ISO-10303-21";
/// The line that ends the HEADER and the DATA keyword after it. The last byte
/// is a `(` where the section has parameters.
const DATA_START: &[u8] = b"\nENDSEC;DATA;";

#[derive(Default, PartialEq)]
enum Keyword {
    #[default]
    Empty,
    Data,
    EndSection,
    EndFile,
    Other,
}

/// Where the look-ahead for [`DATA_START`] is in a comment between its tokens.
#[derive(Clone, Copy, Default, PartialEq)]
enum Gap {
    #[default]
    None,
    Slash,
    Comment,
    Star,
}

/// Whether trivia may stand before the byte of [`DATA_START`] at `at`.
#[cfg_attr(wasm_core_opt_size, optimize(size))] fn between_tokens(at: usize) -> bool { matches!(at, 1 | 7 | 8 | 12) }

#[derive(Default)]
pub(super) struct SectionTracker {
    tok: [u8; FILE_END.len()],
    tok_len: u8,
    overflow: bool,
    keyword: Keyword,
    paren_depth: u32,
    data_start: u8,
    data_gap: Gap,
    saw_data_closed: bool,
    saw_terminator: bool,
    pub file_complete: bool,
}

impl SectionTracker {
    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub fn reset(&mut self) {
        self.tok_len = 0;
        self.overflow = false;
        self.keyword = Keyword::Empty;
        self.paren_depth = 0;
    }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub fn on_quote_start(&mut self) {
        self.file_complete = false;
        self.expect_data(false);
        if self.paren_depth == 0 {
            self.keyword = Keyword::Other;
            self.tok_len = 0;
            self.overflow = false;
        }
    }

    /// Look for the start of DATA from here, `at_line_start` or not.
    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub fn expect_data(&mut self, at_line_start: bool) {
        self.data_start = u8::from(at_line_start);
        self.data_gap = Gap::None;
    }

    /// Read the text of a HEADER string. Returns the offset of the next quote,
    /// or that of the `;` or `(` after DATA and `true`: a string that reaches
    /// DATA never closed. `'the Smiths'',` reads as a doubled quote and runs on.
    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub fn read_header_string(&mut self, text: &[u8]) -> Option<(usize, bool)> {
        for (i, &b) in text.iter().enumerate() {
            let at = usize::from(self.data_start);
            // Behind the ENDSEC a comment is one, and a quote in it is text. At
            // the line's start it may be text itself: it ends with the line,
            // and a quote in it is one.
            let ends_gap = at == 1 && matches!(b, b'\'' | b'\n' | b'\r');
            let gap = match (self.data_gap, b) {
                _ if ends_gap => Gap::None,
                (Gap::Slash, b'*') => Gap::Comment,
                (Gap::Comment | Gap::Star, b'*') => Gap::Star,
                (Gap::Star, b'/') => { self.data_gap = Gap::None; continue; }
                (Gap::Comment | Gap::Star, _) => Gap::Comment,
                (Gap::None, b'/') if between_tokens(at) => Gap::Slash,
                _ => Gap::None,
            };
            if gap != Gap::None { self.data_gap = gap; continue; }
            let at = match b {
                // A `/` that opened no comment ends the look-ahead.
                _ if self.data_gap == Gap::Slash => 0,
                b'E' | b'e' if at == 8 => 1, // another ENDSEC
                _ => at,
            };
            self.data_gap = Gap::None;
            let line_break = matches!(b, b'\n' | b'\r');
            if at + 1 == DATA_START.len() && matches!(b, b';' | b'(') {
                self.reset();
                self.keyword = Keyword::Data;
                return Some((i, true));
            }
            if DATA_START[at] == b.to_ascii_uppercase() || (at == 0 && line_break) {
                self.data_start = at as u8 + 1;
            } else if !(is_step_space(b) && between_tokens(at)) {
                self.data_start = u8::from(line_break);
            }
            if b == b'\'' { return Some((i, false)); }
        }
        None
    }

    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub fn in_parens(&self) -> bool { self.paren_depth > 0 }

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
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

    #[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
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

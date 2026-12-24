// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `EntityScanner::find_entity_end`, the record-terminator walk.
//!
//! A sibling file for the same reason `scanner_header.rs`,
//! `scanner_attributes.rs` and `scanner_diagnostics.rs` are: `scanner.rs` is
//! at its `module_size_ratchet` budget. This walk reads ONE already-located
//! record body looking for its `;`, where `next_entity` hunts the next
//! declaration, and the #4179 record-boundary rules it implements are argued
//! next door in `lexical.rs` beside the exact walk they approximate.

use crate::parser::lexical::{closes_with_paren, skip_step_comment};
use crate::parser::record_strings::{literal_end_framed, LiteralEnd};

/// How a record body ends: at its `;`, or refused at an unescaped apostrophe
/// whose index in the scanned bytes the caller resumes after (#7541).
pub(super) enum RecordEnd {
    At(usize),
    StrayQuote(usize),
}

impl<'a> super::EntityScanner<'a> {
    /// Index in `self.bytes` of the terminating `;` of the record whose body
    /// starts at `body_start`.
    ///
    /// The walk goes from one byte that can change its state to the next: `'`,
    /// `;`, `=` or `/`, found through the scanner's
    /// [`StructuralWindow`](crate::parser::structural::StructuralWindow), which
    /// compares each 64 bytes once. A string and a comment are jumped whole,
    /// which is what makes a `/*` inside a literal text and a `;` or quote
    /// inside a comment text: `#1=IFCWALL('a', /* p; q */ $);` is legal
    /// 10303-21 and used to come back truncated at that inner `;`.
    ///
    /// Returns the first `;` outside a string and outside a comment, doubled
    /// `''` being an escaped in-string quote per STEP (ISO 10303-21), and
    /// `None` unless that `;` is preceded by the `)` closing the parameter
    /// list with no `=` before it, which bounds the search to the record's OWN
    /// body (#4179). [`close_step_record`](crate::parser::lexical::close_step_record)
    /// argues both rules, the general property they approximate, and why a
    /// refusal recovers rather than stops; the TypeScript halves are
    /// `step-record-boundary.ts` and `scan-worker-source.ts`. This is the
    /// single hottest structural-scan function: every entity of every model,
    /// native and wasm, through `build_entity_index` and the processor scan
    /// loop alike.
    ///
    /// `=` is one of the four bytes, and that is what keeps a file of
    /// unterminated records linear. A refused record resumes one byte past its
    /// `#`, so the walk from the next declaration must stop at THAT
    /// declaration's `=` rather than scanning on to a terminator that may be
    /// anywhere in the remaining file, as `#1=A(\n` repeated would make it:
    /// O(n^2) (`refused_records_do_not_rescan_the_remainder_4179`). One rule
    /// bounds both this walk and `close_step_record`'s.
    ///
    /// A closing quote not followed by `,` or `)` (modulo trivia) is refused
    /// as [`RecordEnd::StrayQuote`] before any byte after it is read with the
    /// inverted string state (#7541; `record_strings.rs`).
    #[inline]
    pub(super) fn find_entity_end(&mut self, body_start: usize) -> Option<RecordEnd> {
        let content = self.bytes;
        let mut pos = body_start;
        let mut closes_paren = false;

        loop {
            let hit = self.window.next(content, pos)?;
            match content[hit] {
                // A ';' closing nothing belongs to what FOLLOWS the record.
                b';' => {
                    return closes_with_paren(&content[pos..hit], closes_paren)
                        .then_some(RecordEnd::At(hit));
                }
                // The NEXT declaration's: this record never ended.
                b'=' => return None,
                b'\'' => {
                    match literal_end_framed(content, hit, |from| self.window.next_quote(content, from)) {
                        LiteralEnd::Closes(past) => pos = past,
                        LiteralEnd::Stray(quote) => return Some(RecordEnd::StrayQuote(quote)),
                        LiteralEnd::Unreadable => return None,
                    }
                    closes_paren = false; // A literal is a parameter, not a close.
                }
                // A comment is trivia, so a ')' before it still counts:
                // `#1=IFCWALL($) /* c */ ;` closes at that ')'. One that never
                // closes holds the rest of the input, so this record has no
                // terminator and the scan ends.
                _ if content.get(hit + 1) == Some(&b'*') => {
                    closes_paren = closes_with_paren(&content[pos..hit], closes_paren);
                    pos = skip_step_comment(content, hit)?;
                }
                // A lone '/' is STEP division inside a value list.
                _ => {
                    closes_paren = false;
                    pos = hit + 1;
                }
            }
        }
    }
}

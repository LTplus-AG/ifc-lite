// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Declaration-start hunt and type-keyword slice helpers for [`super::EntityScanner`].

use crate::parser::{lexical, structural::plain_text_end};

/// Blanks between two records that are read one by one. A longer gap is left to
/// the search, which passes it many bytes at a time.
const NEAR_BLANKS: usize = 4;

impl<'a> super::EntityScanner<'a> {
    /// Locate the next `#<digits><trivia>=<keyword>` declaration start,
    /// jumping past `/* ... */` comments and non-declaration `#` tokens.
    #[inline(always)]
    pub(super) fn find_record_start(&mut self) -> Option<(usize, Option<u32>, usize)> {
        let bytes = self.bytes;
        let len = bytes.len();
        loop {
            // Between two records there is almost always a line break and
            // nothing else, so the next '#' is read, not searched for.
            let mut candidate = self.position;
            let near = len.min(candidate + NEAR_BLANKS);
            while candidate < near && lexical::is_step_space(bytes[candidate]) {
                candidate += 1;
            }
            // Step (1): jump past any `/* … */` comment that starts at or
            // before the next candidate '#'. Use memchr2 so we look for
            // '#' and '/' in one SIMD pass — whichever comes first
            // decides the next move.
            if bytes.get(candidate) != Some(&b'#') {
                candidate += memchr::memchr2(b'#', b'/', &bytes[candidate..])?;
            }
            let candidate_byte = bytes[candidate];

            if candidate_byte == b'/' {
                // '/' might begin a STEP `/* … */` comment. If yes, jump
                // past `*/`; if not, it's a STEP arithmetic '/' inside a
                // value list (rare; just step past it).
                if candidate + 1 < len && bytes[candidate + 1] == b'*' {
                    // An unterminated `/*` means corrupt input (#3303) —
                    // same "no resume point" shape as `find_entity_end`.
                    match lexical::skip_step_comment(bytes, candidate) {
                        Some(next_pos) => {
                            self.position = next_pos;
                            continue;
                        }
                        None => {
                            self.mark_malformed(candidate);
                            return None;
                        }
                    }
                }
                // Lone '/' — not a comment. Skip past.
                self.position = candidate + 1;
                continue;
            }

            // candidate_byte == b'#'. Step (2): validate `#<digits>[ws]*=`.
            let after = candidate + 1;
            let (digit_count, parsed_id) =
                crate::express_id::parse_express_id_prefix(&bytes[after..]);
            if digit_count == 0 {
                self.position = after;
                continue;
            }
            let digit_end = after + digit_count;
            // Skip optional trivia and verify the next byte is '='.
            // `None` means a comment opened here and never closes, which
            // is not a declaration either — fall through to the rescan
            // below, where the outer memchr2 finds the same '/*' and
            // `skip_step_comment` ends the scan on it.
            let probe = lexical::skip_step_trivia(bytes, digit_end).unwrap_or(len);
            if probe < len && bytes[probe] == b'=' {
                // A declaration continues `= keyword(` or `= (` (complex
                // record); `!` opens a user-defined keyword, and a
                // non-ASCII lead byte is tolerated because the type-name
                // read below already maps it to `UNKNOWN` rather than
                // refusing. An ASCII non-letter after the `=` is not a
                // record, and accepting it would mint a phantom entity:
                // `#1=IFCWALL(#5 = 3);` is refused at its `=` and
                // re-hunted from past its `#`, and without this test
                // `#5 = 3);` scans as entity #5 with body `3)`, which the
                // last-wins index then writes over the REAL #5.
                let after_eq = lexical::skip_step_trivia(bytes, probe + 1).unwrap_or(len);
                if after_eq < len
                    && matches!(bytes[after_eq], b'A'..=b'Z' | b'a'..=b'z' | b'!' | b'(' | 0x80..=0xFF)
                {
                    return Some((candidate, parsed_id, probe));
                }
            }
            // '#<digits>' not followed by '=' and a record: a comment or
            // string reference, or a stray '=' inside a refused body. Skip
            // past the digits and keep searching.
            self.position = digit_end;
        }
    }

    /// Extract the raw STEP entity type keyword between `=` and the opening
    /// parameter list (stopping at `(`, STEP whitespace, or a `/*` comment).
    #[inline(always)]
    pub(super) fn read_type_name(&self, eq_pos: usize, line_end: usize) -> &'a str {
        // Use the validated '=', not one inside `#1 /* a=b */ = IFCWALL`.
        // Skip trivia before the type; find_entity_end already verified
        // closed comments, with line_end as a conservative fallback.
        let type_start = lexical::skip_step_trivia(&self.bytes[..line_end], eq_pos + 1)
            .unwrap_or(line_end);

        // Find end of type name (at '(', whitespace, or a comment opener:
        // `IFCWALL/* n */(…)` is legal and its type name is IFCWALL).
        //
        // STEP whitespace includes vertical tab, unlike is_ascii_whitespace.
        //
        // Every byte before `plain_text_end` is printable ASCII and none of
        // the enders, so the walk starts there and, for every real keyword,
        // stops there.
        let mut type_end = plain_text_end(self.bytes, type_start, line_end);
        let mut type_bytes_or = 0u8;
        while type_end < line_end {
            let b = self.bytes[type_end];
            if b == b'(' || lexical::is_step_space(b) {
                break;
            }
            if b == b'/' && self.bytes.get(type_end + 1) == Some(&b'*') {
                break;
            }
            type_bytes_or |= b;
            type_end += 1;
        }

        let type_bytes = &self.bytes[type_start..type_end];
        if type_bytes_or.is_ascii() {
            // SAFETY: `plain_text_end` passed only ASCII bytes and the loop
            // ORs every byte after them, so a clear high bit proves this
            // exact slice is ASCII and therefore valid UTF-8.
            unsafe { std::str::from_utf8_unchecked(type_bytes) }
        } else {
            std::str::from_utf8(type_bytes).unwrap_or("UNKNOWN")
        }
    }
}

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The one keyword finder over ISO 10303-21 text that has no record framing
//! yet: the HEADER section, and the `DATA;` marker that ends it.
//!
//! Two readers used to walk it with their own literal and comment loops: the
//! header reader (`header::Lex`, a memoised copy of the comment rule that read
//! an unterminated comment as text, over a 64 KiB window) and the scanner's
//! `data_section_start` (exact `DATA;`, no trivia, no identifier boundary, over
//! a 256 KiB window). Both search with this function now, over
//! [`MAX_HEADER_BYTES`] (F4-2, CORE-8, CORE-9, CORE-35). When the scanner finds
//! no marker in that window, it walks a longer header's statements itself
//! (`scanner_header.rs`).
//!
//! The rules are the shared ones: a literal ends by
//! [`step_string_literal_end`] (`''` and the `\S\` operand are text) and a
//! comment by [`skip_step_comment`]. A literal that never closes runs to the
//! end of the window, because a lone `'` cannot be read as anything else; a
//! comment that never closes does the same, because everything after its `/*`
//! is inside it (ISO 10303-21 comments do not nest and cannot be left open).
//! Either way nothing after it can be found, and the search ends there, so a
//! hostile run of `/*` costs one pass and no memo is needed.

use crate::parser::lexical::{is_step_space, skip_step_comment, skip_step_trivia};
use crate::step_encoding::step_string_literal_end;

/// What must follow a keyword (after trivia) for it to count as found.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Then {
    /// `(`: a record, `FILE_SCHEMA(...)`.
    Paren,
    /// `;`: a section marker, `ENDSEC;`.
    Semicolon,
    /// Either: `DATA;` and the ISO 10303-21 ed.3 `DATA('name',(...));`.
    ParenOrSemicolon,
}

/// Where [`find_keyword_then`] found a keyword.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct KeywordHit {
    /// Offset of the keyword's first byte.
    pub start: usize,
    /// Offset of the `(` or `;` that followed it.
    pub then: usize,
}

pub(crate) fn is_ident(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// Find `keyword` (ASCII case-insensitive, on identifier boundaries on both
/// sides) outside literals and comments, followed after trivia by the byte
/// `then` asks for. A keyword followed by something else is skipped:
/// `FILE_SCHEMA` in prose is not the record, and `DATA` in `METADATA;` is not
/// the marker.
///
/// `None` when no such keyword occurs before the window ends or before a
/// comment that never closes.
pub fn find_keyword_then(haystack: &[u8], keyword: &[u8], then: Then) -> Option<KeywordHit> {
    let len = haystack.len();
    let (&lead, _) = keyword.split_first()?;
    if keyword.len() > len {
        return None;
    }
    let mut i = 0;
    while i + keyword.len() <= len {
        let b = haystack[i];
        if b == b'\'' {
            i = step_string_literal_end(haystack, i).unwrap_or(len);
            continue;
        }
        if b == b'/' && haystack.get(i + 1) == Some(&b'*') {
            i = skip_step_comment(haystack, i)?;
            continue;
        }
        let end = i + keyword.len();
        if b.eq_ignore_ascii_case(&lead)
            && (i == 0 || !is_ident(haystack[i - 1]))
            && haystack[i..end].eq_ignore_ascii_case(keyword)
            && (end == len || !is_ident(haystack[end]))
        {
            let at = skip_step_trivia(haystack, end)?;
            let wanted = match haystack.get(at) {
                Some(b'(') => matches!(then, Then::Paren | Then::ParenOrSemicolon),
                Some(b';') => matches!(then, Then::Semicolon | Then::ParenOrSemicolon),
                _ => false,
            };
            if wanted {
                return Some(KeywordHit { start: i, then: at });
            }
        }
        i += 1;
    }
    None
}

/// The first `DATA` keyword in `window` that can be the section marker:
/// `DATA;` or the ed.3 `DATA('name',(...));`, found by [`find_keyword_then`].
///
/// A `DATA` keyword right after `=`, with no `HEADER;` before it, is a
/// record's type (`#7=DATA('x');`), not the marker, and the search goes on
/// past it: a DATA section handed over without its HEADER keeps the records
/// before it (#12748 follow-up), and a record before `ISO-10303-21;` does
/// not end the header the schema is read from (#14168). After a `HEADER;`
/// the hit stands. The scanner's marker search and the header schema reader
/// both take the header's end from here, so they agree on it.
pub(crate) fn data_keyword(window: &[u8]) -> Option<KeywordHit> {
    // Where `HEADER;` is, looked up on the first DATA hit only: a headerless
    // file with no DATA keyword never pays a second pass over the window.
    let (mut from, mut header) = (0, None);
    while let Some(hit) = find_keyword_then(&window[from..], b"DATA", Then::ParenOrSemicolon) {
        let hit = KeywordHit { start: from + hit.start, then: from + hit.then };
        let header = *header.get_or_insert_with(|| find_keyword_then(window, b"HEADER", Then::Semicolon).map(|hit| hit.start));
        if header.is_none_or(|header| header > hit.start) && last_token_byte(window, from, hit.start) == Some(b'=') {
            from = hit.then;
            continue;
        }
        return Some(hit);
    }
    None
}

/// The last byte in `text[from..to]` outside trivia (a literal's last byte is
/// its closing `'`).
fn last_token_byte(text: &[u8], from: usize, to: usize) -> Option<u8> {
    let (mut i, mut last) = (from, None);
    while i < to {
        match text[i] {
            b'\'' => {
                i = step_string_literal_end(text, i).unwrap_or(to);
                last = Some(b'\'');
            }
            b'/' if text.get(i + 1) == Some(&b'*') => i = skip_step_comment(text, i).unwrap_or(to),
            b if is_step_space(b) => i += 1,
            b => {
                last = Some(b);
                i += 1;
            }
        }
    }
    last
}

/// Offset of the `)` that closes the `(` at `open`, outside literals and
/// comments, or `None` when the list never closes.
pub fn close_paren(haystack: &[u8], open: usize) -> Option<usize> {
    let len = haystack.len();
    let mut depth = 0usize;
    let mut i = open;
    while i < len {
        match haystack[i] {
            b'\'' => {
                i = step_string_literal_end(haystack, i)?;
                continue;
            }
            b'/' if haystack.get(i + 1) == Some(&b'*') => {
                i = skip_step_comment(haystack, i)?;
                continue;
            }
            b'(' => depth += 1,
            b')' => {
                depth = depth.checked_sub(1)?;
                if depth == 0 {
                    return Some(i);
                }
            }
            _ => {}
        }
        i += 1;
    }
    None
}

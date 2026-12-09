// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The STEP HEADER-skip used by [`super::EntityScanner`] to position past the
//! HEADER section before it starts looking for entities. Split out of
//! `scanner.rs` to keep that file under its module-size budget — this piece
//! is self-contained (one function, no scanner state) and has no reason to
//! live inline.

use crate::parser::header::{close_paren, find_keyword_then, is_ident, Then, MAX_HEADER_BYTES};
use crate::parser::lexical::{is_step_space, skip_step_comment, skip_step_trivia};
use crate::step_encoding::step_string_literal_end;

/// Locate the byte offset of the first character after `DATA;` (skipping the
/// STEP HEADER section). Returns 0 if the marker isn't found — partial files
/// without a HEADER still scan from the top.
///
/// Scanning the HEADER for entities is unsafe: the HEADER is a free-form
/// STEP record that legally contains arbitrary characters inside quoted
/// strings (filenames, descriptions). CATIA emits `FILE_NAME('…\X0\2#.ifc'…)`,
/// and a tokenizer that anchors on `#` will latch onto the in-string `#`,
/// flip `find_entity_end`'s quote parity, and drop the rest of the file.
/// See issue #654.
///
/// Quote-aware: the marker is only matched outside `'…'` strings, since a
/// HEADER field could legally contain the literal text `DATA;` in a
/// description or filename. Escaped single quotes (`''`) are treated as a
/// pair of in-string characters per ISO 10303-21.
///
/// The keyword is read by [`find_keyword_then`], the header reader's finder:
/// case-insensitive, on identifier boundaries (the `DATA` in `METADATA;` is
/// not the marker), with trivia allowed before the `;` (`DATA ;`), and the
/// ed.3 `DATA('name',(...));` form (CORE-9).
///
/// Comment-aware for the same reason: ISO 10303-21 allows a `/* … */`
/// comment wherever whitespace is allowed, the HEADER included, so a
/// commented-out `DATA;` is not the marker either. Matching one used to end
/// the search inside the comment, and every `#N=…` written after it in that
/// comment was then scanned as a real record.
///
/// An unterminated `/*` in the header gets the same answer as a missing
/// marker, 0: everything from that `/` on is inside the comment, so there is
/// no `DATA;` left to find. Answering 0 rather than skipping past the
/// comment is also what keeps the condition REPORTED — the scan then starts
/// at the top, [`super::EntityScanner::next_entity`] meets the same
/// unterminated `/*`, and [`super::lexical::skip_step_comment`] refusing it
/// marks `malformed_record_start` through the one channel #3699 added. It is
/// also what a headerless partial file needs: `#1=IFCWALL($); /* oops` has
/// real records BEFORE the bad comment, and they still scan.
///
/// Two answers differ from that search alone. A `DATA` keyword right after
/// `=`, with no `HEADER;` before it, is a record's type, not the marker, and
/// the search goes on past it.
/// A file longer than the window whose marker is not in it, or whose ed.3
/// marker list closes past it, has its header walked by
/// [`marker_past_window`], so a header longer than the window is still
/// skipped.
pub(super) fn data_section_start(bytes: &[u8]) -> usize {
    // Cap the header scan. Real-world headers are <2 KB; an unbounded scan
    // here would defeat the point of an O(1)-up-front fix on giant files
    // that legitimately lack a HEADER section. The bounded header readers
    // use the same window.
    let window = &bytes[..bytes.len().min(MAX_HEADER_BYTES)];
    // Where `HEADER;` is, looked up on the first DATA hit only: a headerless
    // file with no DATA keyword never pays a second pass over the window.
    let (mut from, mut header) = (0, None);
    while let Some(hit) = find_keyword_then(&window[from..], b"DATA", Then::ParenOrSemicolon) {
        let (start, then) = (from + hit.start, from + hit.then);
        // `#7=DATA('x');` with no `HEADER;` before it is a record whose type
        // is DATA, not the marker: a DATA section handed over without its
        // HEADER keeps the records before it (#12748 follow-up). After a
        // `HEADER;` the hit stands, as it always did.
        let header = *header.get_or_insert_with(|| find_keyword_then(window, b"HEADER", Then::Semicolon).map(|hit| hit.start));
        if header.is_none_or(|header| header > start) && last_token_byte(window, from, start) == Some(b'=') {
            from = then;
            continue;
        }
        match marker_end(window, then) {
            Some(end) => return end,
            None => break,
        }
    }
    if bytes.len() > MAX_HEADER_BYTES {
        return marker_past_window(bytes).unwrap_or(0);
    }
    0
}

/// Just past the marker whose `;` or ed.3 `(` is at `then`: the `;`, or the
/// `;` after the balanced `DATA('name',(schema, ...))` list (CORE-9).
fn marker_end(text: &[u8], then: usize) -> Option<usize> {
    if text[then] == b';' {
        return Some(then + 1);
    }
    let semicolon = skip_step_trivia(text, close_paren(text, then)? + 1)?;
    (text.get(semicolon) == Some(&b';')).then_some(semicolon + 1)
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

/// How far into a file [`marker_past_window`] reads: 16 times the header
/// window. A header that long is a FILE_DESCRIPTION or comment carrying a
/// document; past it, a file is either not STEP or has a quote that never
/// closes, and each scanner made over it would read that far for nothing.
/// The walk is a single pass, so the cap bounds that cost to a few
/// milliseconds per scanner.
const MAX_HEADER_WALK_BYTES: usize = 16 * MAX_HEADER_BYTES;

/// The DATA marker of a header longer than [`MAX_HEADER_BYTES`], found by
/// walking its statements from `ISO-10303-21;` or `HEADER;`: just past the
/// first statement whose keyword is `DATA` (`DATA;` or the ed.3 list form).
/// A record (`#`), `END-ISO-10303-21`, a file that opens with anything else,
/// a literal or comment that never closes, or reaching
/// [`MAX_HEADER_WALK_BYTES`] ends the walk with `None`, and the scan starts at
/// the top as before. Without it, `#99=...` in the strings of a header past
/// the window was scanned as a record (#12846 follow-up).
///
/// Not handled, on purpose: an ed.3 REFERENCE section with `#50=<uri>;`
/// entries (the `#` ends the walk), a malformed first line such as
/// `ISO_10303_21;`, a header statement missing its `;` before the marker,
/// and joined exchange files whose second header is past the window
/// (`END-ISO-10303-21` ends the walk). Those still scan from the
/// top when their marker is past the window.
fn marker_past_window(bytes: &[u8]) -> Option<usize> {
    let text = &bytes[..bytes.len().min(MAX_HEADER_WALK_BYTES)];
    let mut at = if text.starts_with(b"\xEF\xBB\xBF") { 3 } else { 0 };
    let mut opened = false;
    loop {
        let start = skip_step_trivia(text, at).filter(|&start| start < text.len())?;
        if text[start] == b'#' {
            return None;
        }
        let keyword_end = start + text[start..].iter().take_while(|&&b| is_ident(b) || b == b'-').count();
        let keyword = &text[start..keyword_end];
        let opens = keyword.eq_ignore_ascii_case(b"ISO-10303-21") || keyword.eq_ignore_ascii_case(b"HEADER");
        if (!opened && !opens) || keyword.eq_ignore_ascii_case(b"END-ISO-10303-21") {
            return None;
        }
        opened = true;
        if keyword.eq_ignore_ascii_case(b"DATA") {
            let then = skip_step_trivia(text, keyword_end)?;
            if matches!(text.get(then), Some(b';' | b'(')) {
                return marker_end(text, then);
            }
        }
        at = statement_end(text, keyword_end)? + 1;
    }
}

/// The `;` that ends the statement `from` is in, outside literals and comments.
fn statement_end(text: &[u8], from: usize) -> Option<usize> {
    let mut i = from;
    while i < text.len() {
        match text[i] {
            b'\'' => i = step_string_literal_end(text, i)?,
            b'/' if text.get(i + 1) == Some(&b'*') => i = skip_step_comment(text, i)?,
            b';' => return Some(i),
            _ => i += 1,
        }
    }
    None
}

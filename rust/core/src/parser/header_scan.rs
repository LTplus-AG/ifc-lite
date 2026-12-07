// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The one keyword finder over ISO 10303-21 text that has no record framing
//! yet: the HEADER section, and the `DATA;` marker that ends it.
//!
//! Records are found by [`find_keyword_then`], and where the header ends and
//! the DATA section starts by [`header_bounds`], a statement walk. The header
//! reader and the entity scanner both use them.
//!
//! The rules are the shared ones: a literal ends by
//! [`step_string_literal_end`] (`''` and the `\S\` operand are text) and a
//! comment by [`skip_step_comment`]. A literal that never closes runs to the
//! end of the window, because a lone `'` cannot be read as anything else; a
//! comment that never closes does the same, because everything after its `/*`
//! is inside it (ISO 10303-21 comments do not nest and cannot be left open).
//! Either way nothing after it can be found, and the search ends there, so a
//! hostile run of `/*` costs one pass and no memo is needed.

use crate::parser::lexical::{skip_step_comment, skip_step_trivia};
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

fn is_ident(b: u8) -> bool {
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

/// What [`header_bounds`] found at the top of a STEP file.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub struct HeaderBounds {
    /// Where the HEADER's text ends: the `ENDSEC` that closes it, the marker,
    /// or the first record after an opened header with neither. `None` when
    /// the walk found none of them.
    pub header_end: Option<usize>,
    /// Where the entity scan starts: just past the marker, else the first
    /// record after the header closes, else the statement that ended the walk
    /// after it closed (`END-ISO-10303-21`), else 0. Without a marker after an
    /// ANCHOR or REFERENCE section, closed or not, it is 0.
    pub(crate) body_start: usize,
    /// Whether `body_start` is just past a DATA marker.
    marked: bool,
}

impl HeaderBounds {
    /// A marker at `at` whose `;` ends at `data`.
    fn marker(header_end: Option<usize>, at: usize, data: usize) -> Self {
        Self { header_end: Some(header_end.map_or(at, |end| end.min(at))), body_start: data, marked: true }
    }
}

/// The longest statement, not counting the trivia before it, the walk reads before
/// the DATA section. The bounded header readers read 256 KiB
/// ([`super::MAX_HEADER_BYTES`]) and a single `FILE_DESCRIPTION` can be longer
/// (#12846 follow-up), so the walk allows four times that. A longer statement
/// is an unbalanced quote or not STEP, and the walk stops there instead of
/// reading the file to its end for every scanner made over it.
const MAX_STATEMENT_BYTES: usize = 4 * super::MAX_HEADER_BYTES;

/// Walk the statements before the DATA section: `ISO-10303-21;`, the HEADER
/// section and any ISO 10303-21 ed.3 ANCHOR or REFERENCE section. The DATA
/// marker is the first statement whose keyword is `DATA`: `DATA;`, or
/// `DATA(...);` with a balanced list. A statement that starts with `#`
/// outside a REFERENCE section is a record, so the DATA section has begun
/// without a marker: the walk stops there, one statement past the header.
///
/// Statements end at a `;` outside literals and comments, by the shared rules
/// above. A literal or comment that never closes, or a statement longer than
/// [`MAX_STATEMENT_BYTES`], ends the walk with no marker.
///
/// `DATA` or `ENDSEC` with no `;` before a record starts the body at that
/// record. A header missing a `;` (`ENDSEC` with none, then `DATA;`) joins the
/// marker to the statement before it, so when the walk ends without a marker, the
/// last statement it read is searched for one with [`find_keyword_then`].
pub fn header_bounds(text: &[u8]) -> HeaderBounds {
    walk(text, if text.starts_with(b"\xEF\xBB\xBF") { 3 } else { 0 })
}

/// [`header_bounds`] from the statement at or after `at`.
fn walk(text: &[u8], mut at: usize) -> HeaderBounds {
    let mut header_end = None;
    let (mut opened, mut closed, mut in_reference) = (false, false, false);
    // An ANCHOR or REFERENCE section was closed: with no DATA marker after
    // it, its `#` entries may be the model's records (a DATA section missing
    // its marker), so the scan starts at the top, as without the walk.
    let mut after_reference = false;
    let mut reference_from = 0;
    let mut last = 0..0;
    loop {
        let Some(start) = skip_step_trivia(text, at).filter(|&start| start < text.len()) else {
            return without_marker(text, header_end, last, 0);
        };
        // The cap is per statement: the comments before it do not count.
        let limit = &text[..text.len().min(start.saturating_add(MAX_STATEMENT_BYTES))];
        let keyword_end = start + limit[start..].iter().take_while(|&&b| is_ident(b) || b == b'-').count();
        let keyword = &text[start..keyword_end];
        // An ANCHOR or REFERENCE section is short; one that never closes is
        // not read to the end of the file for every scanner made over it.
        if in_reference && start - reference_from > MAX_STATEMENT_BYTES {
            return without_marker(text, header_end, last, 0);
        }
        // A record before the header opens (`#5=...;` then `ISO-10303-21;`):
        // when a `HEADER;` in the bounded readers' window leads to a DATA
        // marker, the scan starts past it, as before the walk, so the
        // header's strings are not read as records. Without a marker the
        // leading records are kept and the scan starts at the top.
        if text[start] == b'#' && !opened {
            let window = &text[start..text.len().min(super::MAX_HEADER_BYTES).max(start)];
            if let Some(hit) = find_keyword_then(window, b"HEADER", Then::Semicolon) {
                let rest = walk(text, start + hit.start);
                if rest.marked {
                    return rest;
                }
            }
        }
        if (text[start] == b'#' && !in_reference) || keyword.eq_ignore_ascii_case(b"END-ISO-10303-21") {
            let header_end = if opened { header_end.or(Some(start)) } else { header_end };
            return without_marker(text, header_end, last, if closed && !after_reference && !in_reference { start } else { 0 });
        }
        // A file that does not open with `ISO-10303-21;` or `HEADER;` has no
        // header to walk, so text that is not STEP is not read to its end for
        // every scanner made over it. A malformed first line
        // (`ISO_10303_21;`) still has its marker found in the bounded
        // readers' window, as before the walk.
        let opens = keyword.eq_ignore_ascii_case(b"ISO-10303-21") || keyword.eq_ignore_ascii_case(b"HEADER");
        if !opened && !opens && !keyword.eq_ignore_ascii_case(b"DATA") {
            return without_marker(text, header_end, start..text.len().min(super::MAX_HEADER_BYTES).max(start), 0);
        }
        // `DATA` or `ENDSEC` missing its `;` right before a record: the
        // record starts the body, it is not part of the marker's statement.
        if let Some(record) = skip_step_trivia(limit, keyword_end).filter(|&n| limit.get(n) == Some(&b'#')) {
            if keyword.eq_ignore_ascii_case(b"DATA") {
                return HeaderBounds::marker(header_end, start, record);
            }
            if keyword.eq_ignore_ascii_case(b"ENDSEC") {
                let body_start = if in_reference || after_reference { 0 } else { record };
                return HeaderBounds { header_end: header_end.or(Some(start)), body_start, marked: false };
            }
        }
        let Some(end) = statement_end(limit, keyword_end) else {
            return without_marker(text, header_end, last, 0);
        };
        if keyword.eq_ignore_ascii_case(b"DATA") {
            let next = skip_step_trivia(text, keyword_end).unwrap_or(end);
            if matches!(text[next], b';' | b'(') {
                return match marker_end(&text[..=end], next) {
                    Some(data) => HeaderBounds::marker(header_end, start, data),
                    None => HeaderBounds { header_end, body_start: 0, marked: false },
                };
            }
        }
        if keyword.eq_ignore_ascii_case(b"ENDSEC") {
            header_end = header_end.or(Some(start));
            after_reference |= in_reference;
            (closed, in_reference) = (true, false);
        } else if keyword.eq_ignore_ascii_case(b"REFERENCE") || keyword.eq_ignore_ascii_case(b"ANCHOR") {
            // Their entries name records (`<a>=#7;`, `#99=<uri>;`).
            (in_reference, reference_from) = (true, start);
        } else if keyword.eq_ignore_ascii_case(b"HEADER") || keyword.eq_ignore_ascii_case(b"ISO-10303-21") {
            opened = true;
        }
        last = start..end + 1;
        // After the header closes, a missing `;` can join the first record to
        // this statement (`ENDSEC` and `DATA` both without one): the scan
        // starts at that record.
        if closed && !in_reference && !after_reference {
            if let Some(record) = first_record(&text[keyword_end..end]) {
                return HeaderBounds { header_end, body_start: keyword_end + record, marked: false };
            }
        }
        at = end + 1;
    }
}

/// The walk ended with no statement that is the marker: search `last`, the
/// statement a missing `;` joins it to. Otherwise the scan starts at
/// `body_start`.
fn without_marker(text: &[u8], header_end: Option<usize>, last: std::ops::Range<usize>, body_start: usize) -> HeaderBounds {
    let statement = &text[..last.end];
    find_keyword_then(&statement[last.start..], b"DATA", Then::ParenOrSemicolon)
        .and_then(|hit| {
            let at = last.start + hit.start;
            Some(HeaderBounds::marker(header_end, at, marker_end(statement, last.start + hit.then)?))
        })
        .unwrap_or(HeaderBounds { header_end, body_start, marked: false })
}

/// Offset of the first `#` outside literals and comments.
fn first_record(text: &[u8]) -> Option<usize> {
    let mut i = 0;
    while i < text.len() {
        match text[i] {
            b'\'' => i = step_string_literal_end(text, i)?,
            b'/' if text.get(i + 1) == Some(&b'*') => i = skip_step_comment(text, i)?,
            b'#' => return Some(i),
            _ => i += 1,
        }
    }
    None
}

/// Just past a marker whose `;` or `(` is at `then`: the `;`, or the `;` after
/// a balanced ed.3 list. `None` when the list does not close in `text` or no
/// `;` follows it.
fn marker_end(text: &[u8], then: usize) -> Option<usize> {
    match text.get(then)? {
        b';' => Some(then + 1),
        b'(' => {
            let semicolon = skip_step_trivia(text, close_paren(text, then)? + 1)?;
            (text.get(semicolon) == Some(&b';')).then_some(semicolon + 1)
        }
        _ => None,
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

#[cfg(test)]
mod tests {
    use super::{header_bounds, MAX_STATEMENT_BYTES};

    /// A HEADER followed by records and no marker: the walk stops at the first
    /// record, where the scan starts (#12846 follow-up).
    #[test]
    fn a_header_without_a_marker_stops_at_the_first_record() {
        let head = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\n";
        let file = format!("{head}#1=IFCWALL('a',$);\n{}", "#2=IFCSLAB('b',$);\n".repeat(10_000));
        let bounds = header_bounds(file.as_bytes());
        assert_eq!(bounds.header_end, head.find("ENDSEC"));
        assert_eq!(bounds.body_start, head.len());
    }

    /// A header record whose literal runs `len` bytes, then the marker.
    fn with_literal(len: usize) -> String {
        format!("ISO-10303-21;\nHEADER;\nFILE_NAME('{}');\nENDSEC;\nDATA;\n#1=IFCWALL('a',$);\n", "y".repeat(len))
    }

    /// A 300 KiB header record is walked past; one longer than the cap is
    /// where the walk gives up, so an unbalanced quote costs the cap and not
    /// the file (#12846 follow-up).
    #[test]
    fn one_statement_is_read_up_to_the_cap() {
        let file = with_literal(300 * 1024);
        assert_eq!(header_bounds(file.as_bytes()).body_start, file.find("#1=").unwrap() - 1);
        let file = with_literal(MAX_STATEMENT_BYTES);
        assert_eq!(header_bounds(file.as_bytes()), Default::default());
    }

    /// An ed.3 list that never closes inside its statement is not a marker
    /// (#12846 follow-up).
    #[test]
    fn an_unclosed_data_list_is_not_a_marker() {
        let file = "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA('x',('IFC4');\n#1=IFCWALL('a',$);\n";
        assert_eq!(header_bounds(file.as_bytes()).body_start, 0);
    }

    /// A marker joined to the statement before it ends the header at the
    /// `ENDSEC` when there is one, else at the marker (#12846 follow-up).
    #[test]
    fn a_joined_marker_ends_the_header_at_its_endsec() {
        let head = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\n";
        for (closing, header_end) in [("ENDSEC\nDATA;\n", "ENDSEC"), ("DATA;\n", "DATA")] {
            let file = format!("{head}{closing}#1=IFCWALL('a',$);\n");
            let bounds = header_bounds(file.as_bytes());
            assert_eq!(bounds.header_end, file.find(header_end), "{closing:?}");
            assert_eq!(bounds.body_start, file.find("#1=").unwrap() - 1, "{closing:?}");
        }
    }
}

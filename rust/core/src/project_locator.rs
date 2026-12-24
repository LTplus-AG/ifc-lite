// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The one `IFCPROJECT` locator (XCUT-6, CORE-3, PROC-AL-12), whose search
//! also finds the model's `IFCSITE`s ([`find_site_ids`]).
//!
//! Every reader that needs "the project" starts here: a SIMD keyword search
//! plus a record-boundary check, never a full [`crate::EntityScanner`] walk.
//! [`find_project_ids`] returns EVERY project id in file order (a federated
//! file declares several, and per-owner unit contexts need all of them);
//! [`find_project_id`] is its first element, the model's project.
//! [`crate::EntityDecoder::project_id`] caches that answer per decoder.
//!
//! A scan that already visits every entity for another reason may keep
//! noting the first `IFCPROJECT` it walks past: same policy (first in file
//! order), no extra pass.

use crate::express_id::parse_express_id;
use crate::parser::{find_keyword, skip_step_comment, skip_step_trivia};

/// Every `IFCPROJECT` express id in file order.
///
/// A refused id (issue #3421: an `IFCPROJECT` express id above `u32::MAX`) is
/// reported through [`crate::parser::report_oversized_ids`] — the same sink
/// the definition scanner uses (issue #3395/#3752) — because it is exactly
/// that class of event: this function backtracks from `IFCPROJECT(` to the
/// record's OWN id, so a refusal here is indistinguishable in kind from a scan
/// refusing to index the record at all. Left unreported, it would default the
/// file's unit scales with the silent-1000×-oversized symptom issue #1367
/// already fixed for the "not found at all" case.
///
/// Names the same projects as an entity scan of the file: where the byte search
/// meets a project it cannot read, such a scan decides (#14634).
pub fn find_project_ids(content: &[u8]) -> Vec<u32> {
    let mut ids = Vec::new();
    let search = scan_records(content, b"IFCPROJECT", &mut |id| {
        ids.push(id);
        true
    });
    crate::parser::report_oversized_ids(search.refused);
    if search.unread {
        ids = scan_for_ids(content, "IFCPROJECT");
    }
    ids
}

/// The model's project: the first `IFCPROJECT` in file order, or `None` when
/// the file has none. Stops at the first hit, so it costs no more than the
/// distance to it. Reports a refused id, and leaves what it cannot read to an
/// entity scan, like [`find_project_ids`].
pub fn find_project_id(content: &[u8]) -> Option<u32> {
    let mut first = None;
    let search = scan_records(content, b"IFCPROJECT", &mut |id| {
        first = Some(id);
        false
    });
    crate::parser::report_oversized_ids(search.refused);
    if search.unread {
        first = scan_for_project_id(content);
    }
    first
}

/// The first `IFCPROJECT` an entity scan meets: the fallback for what the byte
/// search cannot read (a comment around `=`) or accepts wrongly (a
/// record-shaped decoy inside a string). Runs only when the search met such a
/// project or [`crate::EntityDecoder::project_id`] confirms none, so the
/// common path never pays for it.
pub(crate) fn scan_for_project_id(content: &[u8]) -> Option<u32> {
    let mut scanner = crate::parser::EntityScanner::new(content);
    while let Some((id, kind, _, _)) = scanner.next_entity() {
        if crate::parser::keyword_eq(kind, "IFCPROJECT") {
            return Some(id);
        }
    }
    None
}

/// The first `keyword` (uppercase) at or after `from`,
/// case-insensitively. The `from` cut matters because [`scan_records`]
/// resumes at `previous_hit + 1`, so a hit behind it would be returned forever.
pub(crate) fn find_record_keyword(content: &[u8], from: usize, keyword: &[u8]) -> Option<usize> {
    find_keyword(content.get(from..)?, keyword).map(|rel| from + rel)
}

/// Every `IFCSITE` express id in file order, by the same search as the
/// project, with the same entity scan behind it. A candidate is a byte-search
/// hit; the caller confirms its type. An oversized id is skipped unreported:
/// the definition scanner reports that record already, and this runs once per
/// decoder.
pub(crate) fn find_site_ids(content: &[u8]) -> Vec<u32> {
    let mut ids = Vec::new();
    let search = scan_records(content, b"IFCSITE", &mut |id| {
        ids.push(id);
        true
    });
    if search.unread {
        return scan_for_ids(content, "IFCSITE");
    }
    ids
}

/// Every `IFCSITE` an entity scan meets: the fallback of
/// [`crate::EntityDecoder::is_site_placement`] when the byte search confirms
/// none, as [`scan_for_project_id`] is for the project. The scan sees comments
/// around `=`, which the byte search cannot; a file without the keyword at all
/// skips it.
pub(crate) fn scan_for_site_ids(content: &[u8]) -> Vec<u32> {
    if find_keyword(content, b"IFCSITE").is_none() {
        return Vec::new();
    }
    scan_for_ids(content, "IFCSITE")
}

/// Every `keyword` record an entity scan meets, in file order.
fn scan_for_ids(content: &[u8], keyword: &str) -> Vec<u32> {
    let mut scanner = crate::parser::EntityScanner::new(content);
    let mut ids = Vec::new();
    while let Some((id, kind, _, _)) = scanner.next_entity() {
        if crate::parser::keyword_eq(kind, keyword) {
            ids.push(id);
        }
    }
    ids
}

/// What [`scan_records`] met besides the ids it visited.
#[derive(Default)]
struct Search {
    /// Ids refused as oversized.
    refused: usize,
    /// Whether the keyword and its `(` stood somewhere the search cannot tell a
    /// record from text: behind a comment, or inside a string.
    unread: bool,
}

/// Visit each id of a `keyword` record (the uppercase keyword) in file order
/// until `visit` returns `false`. The search is case-insensitive (issue #4497:
/// STEP keyword case is not significant) and resumes past each hit.
fn scan_records(content: &[u8], keyword: &[u8], visit: &mut dyn FnMut(u32) -> bool) -> Search {
    let mut search = Search::default();
    let mut from = 0usize;
    // How far the file is read as text: outside strings and comments.
    let mut plain = 0usize;
    // Search for the keyword only; the `=` and `#<id>` are reconstructed by
    // backtracking. Exporters vary the whitespace around `=` — Revit/EDM emits
    // `#1593796= IFCPROJECT(` with a SPACE, so the old `=IFCPROJECT(` literal
    // never matched and the whole unit chain silently defaulted (length → metres
    // on a mm model, plane-angle → radians on a degree model, making arched
    // openings render as full circles — issue #1367). The `(` must follow, with
    // nothing but trivia between (#14634: `IFCPROJECT (` is legal), so the search
    // cannot collide with `IFCPROJECTEDCRS(`.
    while let Some(kw) = find_record_keyword(content, from, keyword) {
        from = kw + 1;
        let open = skip_step_trivia(content, kw + keyword.len());
        if open.and_then(|open| content.get(open)) != Some(&b'(') {
            continue;
        }
        let mut read = false;
        // Backtrack over optional whitespace, then require '='.
        let mut i = kw;
        while i > 0 && content[i - 1].is_ascii_whitespace() {
            i -= 1;
        }
        if i > 0 && content[i - 1] == b'=' {
            i -= 1; // step over '='
            // Optional whitespace between the express id and '='.
            while i > 0 && content[i - 1].is_ascii_whitespace() {
                i -= 1;
            }
            // Backtrack over the express id digits to the '#'.
            let digits_end = i;
            while i > 0 && content[i - 1].is_ascii_digit() {
                i -= 1;
            }
            if i > 0
                && content[i - 1] == b'#'
                && i < digits_end
                && starts_a_record(content, i - 1)
                && is_plain(content, &mut plain, i - 1)
            {
                read = true;
                // Refuse (not wrap) above u32::MAX (#3421); a refused id just
                // keeps searching. Counted (issue #3752) so the caller can
                // report it via the scanner's own oversized-id sink instead
                // of it vanishing.
                match parse_express_id(&content[i..digits_end]) {
                    Some(id) => {
                        if !visit(id) {
                            return search;
                        }
                    }
                    None => search.refused += 1,
                }
            }
        }
        // `IFCPROJECT(` not preceded by a record-starting `#<digits>=` (e.g.
        // the whole thing quoted inside a string) — keep searching.
        search.unread |= !read;
    }
    search
}

/// Whether no string and no comment is open at `hash`. A `;` before the `#` does
/// not say so: `'a;#2=IFCPROJECT('` holds one too, and the id it names can be
/// that of another project (#14634). `plain` is where the last call stopped, so
/// a search reads the file once, up to its last hit. An apostrophe the file
/// forgot to double turns the answer round; the entity scan behind the search
/// then decides.
fn is_plain(content: &[u8], plain: &mut usize, hash: usize) -> bool {
    while let Some(at) = content.get(*plain..hash).and_then(|text| memchr::memchr2(b'\'', b'/', text)) {
        let open = *plain + at;
        *plain = if content[open] == b'/' {
            skip_step_comment(content, open).unwrap_or(open + 1)
        } else {
            // A doubled apostrophe closes one string and opens the next.
            memchr::memchr(b'\'', &content[open + 1..]).map_or(content.len(), |close| open + close + 2)
        };
    }
    *plain <= hash
}

/// Does the `#` at `hash` begin a record, rather than sit inside a quoted
/// string or a comment? Only the near side of the answer; [`is_plain`] has the
/// rest.
///
/// 10303-21 terminates every entity instance with `;`, so a declaration's
/// `#` is preceded — across trivia only — by that `;` or by the start of
/// input. Without this check a description or comment containing a
/// record-shaped decoy such as `'note: #9=ifcproject( …'` is accepted, and
/// the scan returns a WRONG express id AND stops, so the real project is
/// never reached: `extract_length_unit_scale` then rejects that id on its
/// `IFCPROJECT` type guard and the caller's `unwrap_or(1.0)` restores the
/// 1000×-oversized millimetre default issue #4497 exists to remove. The
/// hazard predates case-insensitive matching, which only widens it from
/// uppercase decoys to ordinary lowercase prose.
///
/// Validating instead that the id decodes to an `IFCPROJECT` would be
/// stricter, but it needs an entity index per candidate — the
/// O(file)-scan-per-decoder cost [`resolve_unit_scales`] exists to keep
/// dead. This stays a single linear byte scan.
///
/// "Trivia", not whitespace: a `/* … */` comment is legal wherever
/// whitespace is, so `#1=IFCWALL(…); /* note */ #7=IFCPROJECT(…)` is a real
/// declaration and must not be refused (the entity scanner's `skip_step_trivia`
/// makes the same allowance in the forward direction).
fn starts_a_record(content: &[u8], hash: usize) -> bool {
    let mut i = hash;
    loop {
        while i > 0 && content[i - 1].is_ascii_whitespace() {
            i -= 1;
        }
        // A closing `*/` here means a comment sits between the boundary and
        // the `#`; skip back over it and re-test. An unopened `*/` is not
        // trivia, so refuse rather than loop.
        if i >= 2 && content[i - 1] == b'/' && content[i - 2] == b'*' {
            match memchr::memmem::rfind(&content[..i - 2], b"/*") {
                Some(open) => i = open,
                None => return false,
            }
            continue;
        }
        return i == 0 || content[i - 1] == b';';
    }
}

#[cfg(test)]
#[path = "project_locator_tests.rs"]
mod tests;

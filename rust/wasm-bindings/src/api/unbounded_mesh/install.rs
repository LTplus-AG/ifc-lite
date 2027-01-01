// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Framing and source positions for the sparse tile prepass.

use super::IfcAPI;
use ifc_lite_core::parser::{skip_step_comment, skip_step_trivia};
use ifc_lite_core::step_encoding::step_string_literal_end;
use ifc_lite_core::EntityScanner;
use ifc_lite_processing::prepass::PrepassSpans;
use rustc_hash::FxHashMap;
use std::borrow::Cow;

const MAX_SLICE: usize = 4 * 1024 * 1024;
const INCOMPLETE: &str = "sparseInstallFiltered requires complete STEP records at both boundaries";

fn marker(bytes: &[u8], start: usize, keyword: &[u8]) -> Option<usize> {
    let end = start + keyword.len();
    if !bytes.get(start..end)?.eq_ignore_ascii_case(keyword) {
        return None;
    }
    let semi = skip_step_trivia(bytes, end)?;
    (bytes.get(semi) == Some(&b';')).then_some(semi + 1)
}

/// Just past a section opener: `DATA;`, or the ed.3 `DATA('name',(schema));`
/// form a parameterised or second, coalesced DATA section uses (CORE-9).
fn data_marker(bytes: &[u8], start: usize) -> Option<usize> {
    let end = start + 4;
    if !bytes.get(start..end)?.eq_ignore_ascii_case(b"DATA") {
        return None;
    }
    let mut next = skip_step_trivia(bytes, end)?;
    if bytes.get(next) == Some(&b'(') {
        next = skip_step_trivia(bytes, close_opener(bytes, next)? + 1)?;
    }
    (bytes.get(next) == Some(&b';')).then_some(next + 1)
}

/// The `)` closing the opener's `(` at `open`. Literals and comments are
/// text, so a multi-line opener or a `;` inside a quoted name is fine; a
/// bare `;` first means the list never closed, and balancing past it would
/// swallow the records that follow as part of the opener.
fn close_opener(bytes: &[u8], open: usize) -> Option<usize> {
    let mut depth = 0usize;
    let mut i = open;
    while let Some(&b) = bytes.get(i) {
        match b {
            b'\'' => {
                i = step_string_literal_end(bytes, i)?;
                continue;
            }
            b'/' if bytes.get(i + 1) == Some(&b'*') => {
                i = skip_step_comment(bytes, i)?;
                continue;
            }
            b'(' => depth += 1,
            b')' => {
                depth = depth.checked_sub(1)?;
                if depth == 0 {
                    return Some(i);
                }
            }
            b';' => return None,
            _ => {}
        }
        i += 1;
    }
    None
}

type Record = (u32, usize, usize);

/// The ordinary scanner recovers from damaged records by hunting for another
/// declaration. Here every non-trivia byte must be accounted for, including
/// a final bare '#' or '#123=' that never reaches the scanner's body check.
fn collect_records(
    chunk: &[u8],
    wanted: &[u32],
    allow_bom: bool,
) -> Result<Vec<Record>, &'static str> {
    let mut records = Vec::new();
    // Keep offsets relative to the original bytes, including the file signature.
    let bom = if allow_bom && chunk.starts_with(b"\xEF\xBB\xBF") {
        3
    } else {
        0
    };
    let first = skip_step_trivia(chunk, bom).ok_or(INCOMPLETE)?;
    // Let the canonical header reader skip quoted filenames and parameterised DATA.
    let mut scanner = if marker(chunk, first, b"ISO-10303-21").is_some()
        || marker(chunk, first, b"HEADER").is_some()
    {
        EntityScanner::new(chunk)
    } else {
        EntityScanner::new_at(chunk, bom)
    };
    let mut cursor = scanner.position();
    loop {
        cursor = skip_step_trivia(chunk, cursor).ok_or(INCOMPLETE)?;
        match chunk.get(cursor) {
            None => return Ok(records),
            Some(b'#') => {
                let entity = scanner.next_entity();
                if scanner.skipped_oversized_ids() != 0 {
                    return Err("sparseInstallFiltered requires 32-bit entity IDs");
                }
                let (id, _, start, end) = entity.ok_or(INCOMPLETE)?;
                if start != cursor {
                    return Err(INCOMPLETE);
                }
                if wanted.binary_search(&id).is_ok() {
                    records.push((id, start, end - start));
                }
                cursor = end;
            }
            _ => {
                cursor = data_marker(chunk, cursor)
                    .or_else(|| marker(chunk, cursor, b"ENDSEC"))
                    .or_else(|| marker(chunk, cursor, b"END-ISO-10303-21"))
                    .ok_or(INCOMPLETE)?;
                // Resume the scanner here, so a '#' quoted in a section
                // name can never be taken for the next declaration.
                scanner = EntityScanner::new_at(chunk, cursor);
            }
        }
    }
}

impl IfcAPI {
    pub(super) fn sparse_install_filtered_raw(
        &self,
        chunk: &[u8],
        wanted_ids: &[u32],
        base: u64,
    ) -> Result<u32, &'static str> {
        self.with_sparse(|session| {
            if chunk.len() > MAX_SLICE {
                return Err("sparseInstallFiltered exceeds 4 MiB (oversized records unsupported)");
            }
            base.checked_add(chunk.len() as u64)
                .ok_or("STEP slice offset overflow")?;
            let wanted: Cow<'_, [u32]> = if wanted_ids.is_sorted() {
                Cow::Borrowed(wanted_ids)
            } else {
                let mut ids = wanted_ids.to_vec();
                ids.sort_unstable();
                Cow::Owned(ids)
            };
            // Commit only after the entire slice passes framing, even on a miss.
            let records = collect_records(chunk, &wanted, base == 0)?;
            if records.is_empty() {
                return Ok(0);
            }
            let before = session.source.stats().installed_records_total;
            for &(id, start, _) in &records {
                if !session.source.contains(id) {
                    // SparseSource retains the first installed copy, including within a slice.
                    session
                        .file_offsets
                        .entry(id)
                        .or_insert(base + start as u64);
                }
            }
            session.source.install(&records, chunk);
            Ok((session.source.stats().installed_records_total - before) as u32)
        })
        .ok_or("no active sparse session — call sparseBegin first")?
    }
}

/// Reorder only prepass lists. Spans still address the arena, and records from
/// the preamble (no offset) keep their relative order ahead of filtered input.
pub(super) fn order_spans(spans: &mut PrepassSpans, offsets: &FxHashMap<u32, u64>) {
    for list in [
        &mut spans.styled_items,
        &mut spans.indexed_colour_maps,
        &mut spans.material_def_reprs,
        &mut spans.rel_associates_material,
        &mut spans.void_rels,
        &mut spans.fills_rels,
        &mut spans.aggregate_rels,
        &mut spans.defines_by_type,
    ] {
        // One lookup per span: the sort then compares plain offsets.
        let mut keyed: Vec<_> = list.iter().map(|&span| (offsets.get(&span.0).copied(), span)).collect();
        ifc_lite_geometry::stable_sort_by(&mut keyed, |a, b| a.0.cmp(&b.0));
        list.clear();
        list.extend(keyed.into_iter().map(|(_, span)| span));
    }
}

#[cfg(test)]
mod order_tests {
    use super::*;

    #[test]
    fn spans_without_an_offset_stay_first_and_equal_offsets_keep_their_order() {
        let offsets: FxHashMap<u32, u64> = [(1, 40), (2, 10), (3, 40), (5, 10)].into_iter().collect();
        let list = [3, 9, 1, 2, 7, 5, 3].into_iter().zip(0..).map(|(id, at)| (id, at, at + 1)).collect();
        let mut spans = PrepassSpans { styled_items: list, ..Default::default() };
        let mut expected = spans.styled_items.clone();
        expected.sort_by_key(|&(id, _, _)| offsets.get(&id).copied());
        order_spans(&mut spans, &offsets);
        assert_eq!(spans.styled_items, expected);
        assert_eq!(expected.iter().map(|s| s.0).collect::<Vec<_>>(), [9, 7, 2, 5, 3, 1, 3]);
    }
}

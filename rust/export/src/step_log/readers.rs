// SPDX-License-Identifier: MPL-2.0
//! The per-record text readers of `step-property-set-readers.ts` and
//! `step-property-set-index.ts`.
//!
//! Each TypeScript reader is a regular expression over the raw record text,
//! and each is ported as the match that expression makes, quirks included:
//! a set name is the DECODED text between the quotes (`''`, `\\` and the
//! `\X2\`/`\X4\`/`\X\`/`\S\` directives resolved, #11462), the form an
//! edit carries, and
//! `getRelatedEntities`' pattern starts at the record's FIRST `(`, so the
//! "related objects" it reports include the owner-history reference. The
//! writer's parity target is what those readers answer, not what the record
//! means.

use std::borrow::Cow;

use ifc_lite_core::parser::is_step_space;
use ifc_lite_core::step_encoding::{decode_step_literal, step_string_literal_end};

use crate::schema_structural_values::step_string;
use crate::step_record_frame::{record_frame, record_head};
use crate::step_slot::without_comments;

/// `line` with its comments gone: a `#3` in one names nothing (#14842).
fn uncommented(line: &str) -> Cow<'_, str> {
    if line.contains("/*") {
        Cow::Owned(without_comments(line))
    } else {
        Cow::Borrowed(line)
    }
}

/// JavaScript's `\s` over ASCII is the STEP whitespace set (space, tab, LF,
/// CR, FF and VT): core's [`is_step_space`]. `u8::is_ascii_whitespace` leaves
/// out the vertical tab, so a VT before a `(` ended a match the TypeScript
/// regex continued (F4 M-export-a, CORE-1).
fn ws(b: &[u8], mut i: usize) -> usize {
    while i < b.len() && is_step_space(b[i]) {
        i += 1;
    }
    i
}

fn ws_back(b: &[u8], mut i: usize) -> usize {
    while i > 0 && is_step_space(b[i - 1]) {
        i -= 1;
    }
    i
}

/// Every `#<digits>` in `text`, as the global `/#(\d+)/g` finds them.
pub(crate) fn hash_ids(text: &str) -> Vec<u32> {
    let b = text.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'#' {
            let start = i + 1;
            let mut j = start;
            while j < b.len() && b[j].is_ascii_digit() {
                j += 1;
            }
            if j > start {
                if let Ok(id) = text[start..j].parse::<u32>() {
                    out.push(id);
                }
            }
            i = j.max(i + 1);
        } else {
            i += 1;
        }
    }
    out
}

/// `/KEYWORD\s*\([^,]*,[^,]*,'/i` and then the literal opening there, read
/// whole by the shared rule: the decoded third argument of the first occurrence
/// of `keyword` that completes. Decoded, because the edit overlay names a set by
/// its decoded text and a raw read never equals that for a name holding a quote,
/// a backslash or a non-ASCII letter (#11462).
///
/// Read from the record's slots, so blanks and comments around the literal do
/// not hide it. Only a record with a malformed argument has none.
fn quoted_third(text: &str, keyword: &str) -> Option<String> {
    if let Some((ty, slots)) = super::lines::read_slots(text) {
        let name = slots
            .get(ifc_lite_core::slot::IfcRoot::NAME.index())
            .filter(|_| ty == keyword)
            .and_then(|slot| step_string(slot))?;
        return decode_step_literal(name.as_bytes()).map(|name| name.into_owned());
    }
    let upper = text.to_ascii_uppercase();
    let b = text.as_bytes();
    let mut from = 0;
    while let Some(pos) = upper[from..].find(keyword) {
        let at = from + pos;
        from = at + 1;
        let mut i = ws(b, at + keyword.len());
        if b.get(i) != Some(&b'(') {
            continue;
        }
        i += 1;
        let Some(c1) = text[i..].find(',').map(|p| i + p) else { continue };
        let Some(c2) = text[c1 + 1..].find(',').map(|p| c1 + 1 + p) else { continue };
        if b.get(c2 + 1) != Some(&b'\'') {
            continue;
        }
        // The whole literal, by the shared rule: `''` and a `\S\'` operand
        // stay inside it rather than cutting the name short (#7589).
        let Some(end) = step_string_literal_end(b, c2 + 1) else { continue };
        return decode_step_literal(&b[c2 + 1..end]).map(|name| name.into_owned());
    }
    None
}

/// `getPropertySetName`.
pub(crate) fn property_set_name(line: &str) -> Option<String> {
    quoted_third(line, "IFCPROPERTYSET")
}

/// `getElementQuantityName`.
pub(crate) fn element_quantity_name(line: &str) -> Option<String> {
    quoted_third(line, "IFCELEMENTQUANTITY")
}

/// An explicit empty source aggregate, never a missing or unreadable slot.
pub(crate) fn has_empty_source_members(line: &str, class: &str, slot: usize) -> bool {
    let Some(frame) = record_frame(line) else { return false };
    if !frame.head.type_name(line).eq_ignore_ascii_case(class) {
        return false;
    }
    let Some(slots) = crate::step_slot::slots_of(frame.args(line)) else { return false };
    slots.get(slot).is_some_and(|slot| {
        let slot = uncommented(slot);
        slot.trim().strip_prefix('(').and_then(|s| s.strip_suffix(')')).is_some_and(|s| s.trim().is_empty())
    })
}

/// `getPropertyIdsInSet`: `/\(\s*(#[^)]+)\s*\)\s*$/` over the record's
/// argument list (its frame, #7682), the members of its closing list.
pub(crate) fn property_ids_in_set(line: &str) -> Vec<u32> {
    let line = uncommented(line);
    let line = line.as_ref();
    let Some(frame) = record_frame(line) else { return Vec::new() };
    let b = line.as_bytes();
    let k = ws_back(b, frame.close);
    if k == 0 || b[k - 1] != b')' {
        return Vec::new();
    }
    let close = k - 1;
    let floor = line[..close].rfind(')').map_or(0, |p| p + 1);
    let mut i = floor;
    while i < close {
        if b[i] == b'(' {
            let hash = ws(b, i + 1);
            if hash < close && b[hash] == b'#' && hash + 1 < close {
                return hash_ids(&line[hash..close]);
            }
        }
        i += 1;
    }
    Vec::new()
}

/// Member `#id`s from list slot `slot` of a source STEP line, ignoring STEP comments.
pub(crate) fn member_ids_at_slot(line: &str, slot: usize) -> Vec<u32> {
    let Some((_, slots)) = super::lines::read_slots(line) else {
        return Vec::new();
    };
    let Some(raw) = slots.get(slot) else {
        return Vec::new();
    };
    let text = uncommented(raw);
    let trimmed = text.trim();
    let Some(body) = trimmed.strip_prefix('(').and_then(|s| s.strip_suffix(')')) else {
        return Vec::new();
    };
    hash_ids(body)
}

/// `getRelatedEntities`: `/\(([#\d,\s]+)\)\s*,\s*#(\d+)\s*$/` over the record's
/// argument list (its frame, #7682). The list
/// may not open inside the match, or a set OwnerHistory is read as a related
/// object (#5794). Plain references only: a `#3` in a comment names nothing (#14635).
pub(crate) fn related_entities(line: &str) -> Vec<u32> {
    let line = uncommented(line);
    let line = line.as_ref();
    let Some(frame) = record_frame(line) else { return Vec::new() };
    let frame_close = frame.close;
    let b = line.as_bytes();
    for (i, _) in line[..frame_close].match_indices('(') {
        let Some(close) = line[i + 1..].find(')').map(|p| i + 1 + p) else { continue };
        if close == i + 1 || !b[i + 1..close].iter().all(|&c| matches!(c, b'#' | b',' | b'0'..=b'9') || is_step_space(c)) {
            continue;
        }
        let mut j = ws(b, close + 1);
        if b.get(j) != Some(&b',') {
            continue;
        }
        j = ws(b, j + 1);
        if b.get(j) != Some(&b'#') {
            continue;
        }
        j += 1;
        let digits = j;
        while j < b.len() && b[j].is_ascii_digit() {
            j += 1;
        }
        if j == digits {
            continue;
        }
        if ws(b, j) != frame_close {
            continue;
        }
        return hash_ids(&line[i + 1..close]);
    }
    Vec::new()
}

/// `getRelatedPropertySet`: `/,\s*#(\d+)\s*$/` over the record's argument
/// list (its frame, #7682).
pub(crate) fn related_property_set(line: &str) -> Option<u32> {
    let line = uncommented(line);
    let line = line.as_ref();
    let frame = record_frame(line)?;
    let b = line.as_bytes();
    let mut k = ws_back(b, frame.close);
    let end = k;
    while k > 0 && b[k - 1].is_ascii_digit() {
        k -= 1;
    }
    if k == end || k == 0 || b[k - 1] != b'#' {
        return None;
    }
    let id = line[k..end].parse().ok();
    let before = ws_back(b, k - 1);
    (before > 0 && b[before - 1] == b',').then_some(id).flatten()
}

/// The owner-history reference in slot 1 of a rooted record:
/// the record's head with an `IFC\w+` type (#7682), `/\s*'/` after its `(`,
/// the literal opening there (shared rule), then
/// `/\s*,\s*#(\d+)/`.
pub(crate) fn owner_history_ref(line: &str) -> Option<u32> {
    let b = line.as_bytes();
    let head = record_head(line)?;
    let ty = head.type_name(line);
    if ty.len() <= 3 || !ty[..3].eq_ignore_ascii_case("IFC") {
        return None;
    }
    let mut i = ws(b, head.open + 1);
    if b.get(i) != Some(&b'\'') {
        return None;
    }
    i = ws(b, step_string_literal_end(b, i)?);
    if b.get(i) != Some(&b',') {
        return None;
    }
    i = ws(b, i + 1);
    if b.get(i) != Some(&b'#') {
        return None;
    }
    i += 1;
    let digits = i;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    line[digits..i].parse().ok()
}

/// `authoredEntityRefs` over an authored string value: exactly one `#<id>` in
/// every spelling the writer takes for a reference (`#0028` is record 28), or nothing.
pub(crate) fn authored_entity_refs(value: &str) -> Vec<u32> {
    let t = value.trim();
    let Some(digits) = t.strip_prefix('#') else { return Vec::new() };
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return Vec::new();
    }
    match digits.parse::<u32>() {
        Ok(id) if id > 0 => vec![id],
        _ => Vec::new(),
    }
}

#[cfg(test)]
#[path = "readers_tests.rs"]
mod tests;

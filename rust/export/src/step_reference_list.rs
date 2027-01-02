// SPDX-License-Identifier: MPL-2.0
//! The spellings of a list of references in a STEP argument, the twin of
//! `step-reference-list-slot.ts`. Besides `(#a,#b)`,
//! `IfcRelDefinesByProperties.RelatingPropertyDefinition` may hold several sets
//! as the typed `IFCPROPERTYSETDEFINITIONSET((#a,#b))` (#14625). A reader that
//! takes the typed list for a value that names nothing loses those sets.

use ifc_lite_core::parser::{parse_ref, skip_step_comment, skip_step_trivia};
use ifc_lite_core::step_encoding::step_string_literal_end;

/// The defined type IFC4 and IFC4X3 require around several property sets.
pub(crate) const DEFINITION_SET: &str = "IFCPROPERTYSETDEFINITIONSET";

/// A slot around the members of its list: the text up to and without the `(`,
/// the text between the parentheses, and the text after the `)`.
type ListSlot<'t> = (&'t str, &'t str, &'t str);

/// `BARE_REF_RE`: a list item that is exactly `#N`, STEP trivia aside.
pub(crate) fn bare_ref(item: &str) -> Option<u32> {
    // Core's one reference and trivia rules: `#` and digits, STEP trivia only.
    let b = item.as_bytes();
    let start = skip_step_trivia(b, 0)?;
    if b.get(start) != Some(&b'#') {
        return None;
    }
    let mut end = start + 1;
    while b.get(end).is_some_and(u8::is_ascii_digit) {
        end += 1;
    }
    if skip_step_trivia(b, end)? != b.len() {
        return None;
    }
    parse_ref(&b[start..end])
}

/// `splitTopLevelListItems`.
fn list_items(text: &str) -> Vec<String> {
    // Every delimiter is ASCII, so byte offsets are char boundaries.
    let bytes = text.as_bytes();
    let mut parts = Vec::new();
    let (mut depth, mut start, mut i) = (0i32, 0usize, 0usize);
    while i < bytes.len() {
        match bytes[i] {
            // A comment moves on whole, its commas and parentheses with it.
            b'/' if bytes.get(i + 1) == Some(&b'*') => {
                i = skip_step_comment(bytes, i).unwrap_or(bytes.len());
                continue;
            }
            // A literal moves on whole; where it ends is the shared rule, so a
            // `\S\'` operand stays inside it (#7589). Unterminated: the rest.
            b'\'' => {
                i = step_string_literal_end(bytes, i).unwrap_or(bytes.len());
                continue;
            }
            b'(' => depth += 1,
            b')' => depth -= 1,
            b',' if depth == 0 => {
                parts.push(text[start..i].trim().to_string());
                start = i + 1;
            }
            _ => {}
        }
        i += 1;
    }
    if !text[start..].trim().is_empty() {
        parts.push(text[start..].trim().to_string());
    }
    parts
}

/// `unwrapStepListSlot`: unwrap a single top-level STEP list slot `( ... )`,
/// preserving surrounding STEP trivia (whitespace and `/* ... */` comments).
/// Returns `(leading, body, trailing)` or `None` for non-lists and malformed slots.
pub(crate) fn unwrap_list_slot(raw: &str) -> Option<ListSlot<'_>> {
    let b = raw.as_bytes();
    let start = skip_step_trivia(b, 0)?;
    if b.get(start) != Some(&b'(') {
        return None;
    }
    let mut depth = 0usize;
    let mut i = start;
    while i < b.len() {
        match b[i] {
            b'/' if b.get(i + 1) == Some(&b'*') => {
                i = skip_step_comment(b, i)?;
                continue;
            }
            b'\'' => {
                i = step_string_literal_end(b, i)?;
                continue;
            }
            b'(' => depth += 1,
            b')' => {
                depth -= 1;
                if depth == 0 {
                    return (skip_step_trivia(b, i + 1) == Some(b.len()))
                        .then_some((&raw[..start], &raw[start + 1..i], &raw[i + 1..]));
                }
            }
            _ => {}
        }
        i += 1;
    }
    None
}

/// `splitStepListBody`: split an unwrapped STEP list body, treating
/// trivia-only bodies (`()`, `(/* empty */)`) as empty.
pub(crate) fn split_list_body(body: &str) -> Vec<String> {
    if skip_step_trivia(body.as_bytes(), 0) == Some(body.len()) {
        Vec::new()
    } else {
        list_items(body)
    }
}

/// `unwrapReferenceListSlot`: the list a slot holds, bare or as a typed
/// definition set. For the typed form the leading and trailing text carry the
/// wrapper, so `leading(body)trailing` is the slot in its own spelling.
pub(crate) fn unwrap_reference_list(slot: &str) -> Option<ListSlot<'_>> {
    if let Some(list) = unwrap_list_slot(slot) {
        return Some(list);
    }
    let start = skip_step_trivia(slot.as_bytes(), 0)?;
    let end = start + DEFINITION_SET.len();
    if !slot.get(start..end)?.eq_ignore_ascii_case(DEFINITION_SET) {
        return None;
    }
    let (lead, body, trail) = unwrap_list_slot(&slot[end..])?;
    // `IFCPROPERTYSETDEFINITIONSET(#a)`: the arguments themselves are the members.
    let Some((inner_lead, inner, _)) = unwrap_list_slot(body) else {
        return Some((&slot[..end + lead.len()], body, trail));
    };
    let open = end + lead.len() + 1 + inner_lead.len();
    Some((&slot[..open], inner, &slot[open + 1 + inner.len() + 1..]))
}

/// `slotReferences`: every entity a slot references, its one `#id` or the
/// members of its list. A member that is no reference is skipped.
pub(crate) fn slot_references(slot: &str) -> Vec<u32> {
    match unwrap_reference_list(slot) {
        Some((_, body, _)) => split_list_body(body).iter().filter_map(|m| bare_ref(m)).collect(),
        None => bare_ref(slot).into_iter().collect(),
    }
}

/// `ids` in order, each once.
pub(crate) fn unique(ids: &[u32]) -> Vec<u32> {
    let mut seen = rustc_hash::FxHashSet::default();
    ids.iter().copied().filter(|&id| seen.insert(id)).collect()
}

/// `(#a,#b)`.
pub(crate) fn reference_list(ids: &[u32]) -> String {
    format!("({})", ids.iter().map(|id| format!("#{id}")).collect::<Vec<_>>().join(","))
}

/// `withPropertyDefinitions`: `RelatingPropertyDefinition` naming `ids`, each
/// once, in place of what `slot` names: one as a plain reference, several as
/// the typed set IFC4 and IFC4X3 require. IFC2X3 has no such set; there each
/// relation names one (`step_log/relation_splits.rs`).
pub(crate) fn with_property_definitions(slot: &str, ids: &[u32]) -> String {
    let ids = unique(ids);
    if let [only] = ids[..] {
        return format!("#{only}");
    }
    let members = reference_list(&ids);
    let typed = unwrap_list_slot(slot).is_none();
    match unwrap_reference_list(slot) {
        Some((lead, _, trail)) if typed => format!("{lead}{members}{trail}"),
        list => {
            let (lead, _, trail) = list.unwrap_or_default();
            format!("{lead}{DEFINITION_SET}({members}){trail}")
        }
    }
}

/// `typedPropertyDefinitions`: `slot` with a list of definitions, bare or
/// typed, as [`with_property_definitions`] writes it; `None` for any other value.
pub(crate) fn typed_property_definitions(slot: &str) -> Option<String> {
    set_members(slot).map(|ids| with_property_definitions(slot, &ids))
}

/// The members of a list of references, bare or typed, each once; `None` for
/// any other value, an empty list and a list holding anything else.
pub(crate) fn set_members(slot: &str) -> Option<Vec<u32>> {
    let (_, body, _) = unwrap_reference_list(slot)?;
    let ids = slot_references(slot);
    (!ids.is_empty() && ids.len() == split_list_body(body).len()).then(|| unique(&ids))
}

#[cfg(test)]
#[path = "step_reference_list_tests.rs"]
mod tests;

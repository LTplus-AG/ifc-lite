// SPDX-License-Identifier: MPL-2.0
//! A repeated product's `ObjectPlacement` and `Representation`, compared by
//! the content of the records they reach (#13040). The twin of
//! `packages/export/src/merged-content-shape.ts`.
//!
//! [`content_key`] reads both slots as positions, so a later copy whose only
//! edit was a moved placement point or a deeper extrusion keyed equal and was
//! unified onto the earlier record: the edit was lost. Each slot is now a
//! digest of the record graph it names:
//!
//! - each record in the graph is normalised by [`content_key`], then joined
//!   with what its references are, in order: the digest of a referenced
//!   record, or `$`;
//! - a reference to a rooted entity is a position: it is matched by its own
//!   GlobalId. Representation contexts are followed, as a shape in a context
//!   the merge keeps apart sits in another frame;
//! - a digest depends only on the record, so it is memoised per model: a
//!   model's geometry is read at most once however many products share it.
//!   The walk is iterative, so a long chain needs no depth cap. A cycle, or a
//!   number [`content_key`] cannot verify, leaves the product unverified, and
//!   an unverified product is kept apart.
//!
//! An unset slot (`$`) matches any digest, so a kept product without a shape
//! can still adopt the repeat's (#12265).

use std::collections::{HashMap, HashSet};

use ifc_lite_core::guid::deterministic;
use ifc_lite_core::parser::{skip_step_trivia, StepRecord};
use ifc_lite_core::step_encoding::step_string_literal_end;
use ifc_lite_core::{slot, IfcType};

use super::content_key::content_key;
use crate::rooted_type::is_rooted_type;

/// Digests by record id, for one model; `None` when the record's graph could
/// not be verified.
pub(super) type Digests = HashMap<u32, Option<String>>;

/// The placement and representation digests; `None` for an unset slot.
pub(super) type Slots = [Option<String>; 2];

const SLOTS: [usize; 2] = [slot::IfcProduct::OBJECT_PLACEMENT.index(), slot::IfcProduct::REPRESENTATION.index()];
/// What a reference the walk does not follow becomes.
const POSITION: &str = "#";
/// What a reference with no record becomes.
const MISSING: &str = "#?";

/// `record`'s placement and representation digests (both `None` for anything
/// but a product), or `None` when a graph could not be verified. `line`
/// resolves an id to its record in the same model; `memo` is that model's.
pub(super) fn shape_slots<'m>(record: &[u8], line: &dyn Fn(u32) -> Option<&'m [u8]>, memo: &mut Digests) -> Option<Slots> {
    let mut slots: Slots = [None, None];
    let Some(parsed) = StepRecord::parse(record) else { return Some(slots) };
    if !parsed.keyword().is_some_and(|kw| IfcType::from_str(kw).is_subtype_of(IfcType::IfcProduct)) {
        return Some(slots);
    }
    for (out, index) in slots.iter_mut().zip(SLOTS) {
        if let Some(id) = parsed.ref_at(index) {
            *out = Some(digest(id, line, memo)?);
        }
    }
    Some(slots)
}

/// Whether every slot set on both sides has the same digest.
pub(super) fn slots_agree(a: &Slots, b: &Slots) -> bool {
    a.iter().zip(b).all(|(x, y)| x.is_none() || y.is_none() || x == y)
}

/// A record being digested: its own key, what it references in order (`None`
/// for `$`), and the parts read so far.
struct Frame {
    id: u32,
    text: String,
    refs: Vec<Option<u32>>,
    parts: Vec<String>,
}

/// The digest of `id`'s record graph, walked depth-first with an explicit stack.
fn digest<'m>(root: u32, line: &dyn Fn(u32) -> Option<&'m [u8]>, memo: &mut Digests) -> Option<String> {
    let mut stack: Vec<Frame> = Vec::new();
    let mut on_path: HashSet<u32> = HashSet::new();
    let mut last = enter(root, line, memo, &mut stack, &mut on_path);
    loop {
        let Some(top) = stack.last_mut() else { return last.flatten() };
        let mut failed = false;
        match last.take() {
            Some(Some(part)) => top.parts.push(part),
            Some(None) => failed = true,
            None => {}
        }
        match top.refs.get(top.parts.len()).copied().filter(|_| !failed) {
            Some(None) => last = Some(Some("$".into())),
            Some(Some(id)) => last = enter(id, line, memo, &mut stack, &mut on_path),
            None => {
                let Some(frame) = stack.pop() else { unreachable!("the loop reads the top frame first") };
                on_path.remove(&frame.id);
                let result = (!failed).then(|| deterministic(&format!("{}|{}", frame.text, frame.parts.join(","))));
                memo.insert(frame.id, result.clone());
                last = Some(result);
            }
        }
    }
}

/// `id`'s digest when it is settled without a walk (memoised, missing, a
/// position, a cycle, unverified); otherwise its frame is pushed and `None`.
fn enter<'m>(id: u32, line: &dyn Fn(u32) -> Option<&'m [u8]>, memo: &mut Digests, stack: &mut Vec<Frame>, on_path: &mut HashSet<u32>) -> Option<Option<String>> {
    if let Some(known) = memo.get(&id) {
        return Some(known.clone());
    }
    if on_path.contains(&id) {
        return Some(None); // a cycle
    }
    let Some(bytes) = line(id) else {
        return Some(Some(MISSING.into()));
    };
    let keyword = StepRecord::parse(bytes).and_then(|r| r.keyword()).unwrap_or("");
    if is_rooted_type(&keyword.to_ascii_uppercase()) {
        memo.insert(id, Some(POSITION.into()));
        return Some(Some(POSITION.into()));
    }
    let Some(text) = content_key(bytes, &|_| None) else {
        memo.insert(id, None);
        return Some(None);
    };
    on_path.insert(id);
    stack.push(Frame { id, text, refs: refs_of(bytes), parts: Vec::new() });
    None
}

/// The references and unset values inside a record's attribute list, in
/// order: the positions [`content_key`] writes as placeholders.
fn refs_of(record: &[u8]) -> Vec<Option<u32>> {
    let (mut refs, mut depth, mut i) = (Vec::new(), 0usize, 0usize);
    while i < record.len() {
        let past = skip_step_trivia(record, i).unwrap_or(record.len());
        if past != i {
            i = past;
            continue;
        }
        match record[i] {
            b'\'' => {
                i = step_string_literal_end(record, i).unwrap_or(record.len());
                continue;
            }
            b'(' => depth += 1,
            b')' => depth = depth.saturating_sub(1),
            b'$' if depth > 0 => refs.push(None),
            b'#' if depth > 0 => {
                let digits = record[i + 1..].iter().take_while(|b| b.is_ascii_digit()).count();
                if digits > 0 {
                    // An id past u32 names no record.
                    refs.push(Some(std::str::from_utf8(&record[i + 1..i + 1 + digits]).ok().and_then(|d| d.parse().ok()).unwrap_or(u32::MAX)));
                    i += digits;
                }
            }
            _ => {}
        }
        i += 1;
    }
    refs
}

#[cfg(test)]
#[path = "content_shape_tests.rs"]
mod content_shape_tests;

// SPDX-License-Identifier: MPL-2.0
//! Withhold the placement and shape records only a merge-dropped product
//! reached (#12738, Rust twin of `packages/export/src/merged-orphan-shape.ts`).
//!
//! When a product unifies onto an earlier model's record by GlobalId, the
//! later model's product line is skipped, while its `IfcProductDefinitionShape`,
//! representations, items and `IfcLocalPlacement` were still emitted with
//! nothing owning them.
//!
//! [`withhold_orphaned_shapes`] runs once on the finished DATA section:
//! 1. The forward closure of the dropped products' placement and representation
//!    roots forms `candidates`.
//! 2. Any non-pointer record outside `candidates` that names a candidate keeps
//!    that candidate and its closure within `candidates`.
//! 3. Pointer records (styled items, layer assignments, shape aspects,
//!    colour/texture maps, `IfcRel*`) do not keep candidates alive; once the
//!    withheld set is known, they lose their withheld targets (narrowing list
//!    slots, or dropping the record when a list empties or a single-valued slot
//!    points to a withheld record), cascading to anything naming a record that
//!    dropped this way.

use std::collections::{HashMap, HashSet};
use std::ops::Range;

use ifc_lite_core::parser::{is_step_value, parse_ref, StepRecord};
use ifc_lite_core::{slot, EntityScanner, IfcType, StepListItems};

use super::guid::{GuidRecord, KeptApart};
use super::line_edit::arg_refs;
use super::plan::{ModelIndex, ModelPlan};
use crate::step_text::ref_spans;

const PLACEMENT_SLOT: usize = slot::IfcProduct::OBJECT_PLACEMENT.index();
const REPRESENTATION_SLOT: usize = slot::IfcProduct::REPRESENTATION.index();

fn is_product_record(bytes: &[u8]) -> bool {
    StepRecord::parse(bytes).is_some_and(|record| {
        record.keyword().is_some_and(|kw| IfcType::from_str(kw).is_subtype_of(IfcType::IfcProduct))
            && record.attrs().count() > REPRESENTATION_SLOT
    })
}

/// Record the final placement and representation ids of products in this model
/// that unified onto an earlier model's product by GlobalId.
pub(super) fn collect_dropped_roots<'a>(
    index: &ModelIndex<'a>,
    plan: &ModelPlan,
    included: &HashSet<u32>,
    guid_to_final: &HashMap<String, GuidRecord<'a>>,
    kept_apart: &KeptApart,
    offset: u32,
    dropped: &mut HashSet<u32>,
) {
    for (&id, guid) in &plan.local_guids {
        let Some(&remapped) = plan.shared_remap.get(&id) else { continue };
        if !included.contains(&id) {
            continue;
        }
        let Some(prior) = kept_apart.copies_of(guid, guid_to_final).find(|r| r.final_id == remapped) else {
            continue;
        };
        if !is_product_record(prior.source.line) {
            continue;
        }
        let Some(bytes) = index.line_bytes(id) else { continue };
        let Some(record) = StepRecord::parse(bytes) else { continue };
        if !record.keyword().is_some_and(|kw| IfcType::from_str(kw).is_subtype_of(IfcType::IfcProduct)) {
            continue;
        }
        let attrs: Vec<&[u8]> = record.attrs().collect();
        if attrs.len() <= REPRESENTATION_SLOT {
            continue;
        }
        for slot_idx in [PLACEMENT_SLOT, REPRESENTATION_SLOT] {
            if let Some(target) = parse_ref(attrs[slot_idx]) {
                dropped.insert(target.saturating_add(offset));
            }
        }
    }
}

/// Records that name other records without owning them (1:1 with TS `pointsInto`).
fn points_into(keyword: &str) -> bool {
    (keyword.len() >= 6 && keyword[..6].eq_ignore_ascii_case("IFCREL"))
        || matches!(
            keyword.to_ascii_uppercase().as_str(),
            "IFCSTYLEDITEM"
                | "IFCPRESENTATIONLAYERASSIGNMENT"
                | "IFCPRESENTATIONLAYERWITHSTYLE"
                | "IFCSHAPEASPECT"
                | "IFCINDEXEDCOLOURMAP"
                | "IFCINDEXEDTEXTUREMAP"
                | "IFCINDEXEDPOLYGONALTEXTUREMAP"
                | "IFCINDEXEDTRIANGLETEXTUREMAP"
                | "IFCTEXTUREMAP"
        )
}

fn closed_items<'a>(mut items: StepListItems<'a>) -> Option<Vec<&'a [u8]>> {
    let values = items.by_ref().collect();
    items.closed().then_some(values)
}

fn value_range(line: &str, value: &[u8]) -> Range<usize> {
    let start = value.as_ptr() as usize - line.as_ptr() as usize;
    start..start + value.len()
}

fn mentions_any(bytes: &[u8], set: &HashSet<u32>) -> bool {
    ref_spans(bytes).any(|span| span.id.is_some_and(|id| set.contains(&id)))
}

/// Return `Some(None)` if `line` names nothing in `gone`, `Some(Some(rewritten))`
/// if list slots were narrowed, or `None` if the record itself must be dropped.
fn without_targets(line: &str, gone: &HashSet<u32>) -> Option<Option<String>> {
    let mut refs = Vec::new();
    arg_refs(line.as_bytes(), &mut refs);
    if !refs.iter().any(|id| gone.contains(id)) {
        return Some(None);
    }
    let record = StepRecord::parse(line.as_bytes())?;
    let attrs = closed_items(record.attrs())?;
    let mut edits: Vec<(Range<usize>, String)> = Vec::new();
    for arg in attrs {
        if !mentions_any(arg, gone) {
            continue;
        }
        if !(arg.len() >= 2 && arg.starts_with(b"(") && arg.ends_with(b")") && is_step_value(arg)) {
            return None;
        }
        let items = closed_items(StepListItems::of_list(arg)?)?;
        let kept: Vec<&[u8]> = items.into_iter().filter(|item| !mentions_any(item, gone)).collect();
        if kept.is_empty() {
            return None;
        }
        let joined = kept.iter().map(|item| String::from_utf8_lossy(item)).collect::<Vec<_>>().join(",");
        edits.push((value_range(line, arg), format!("({joined})")));
    }
    if edits.is_empty() {
        return Some(None);
    }
    edits.sort_unstable_by_key(|(range, _)| range.start);
    let mut out = String::with_capacity(line.len());
    let mut copied = 0;
    for (range, replacement) in edits {
        out.push_str(&line[copied..range.start]);
        out.push_str(&replacement);
        copied = range.end;
    }
    out.push_str(&line[copied..]);
    Some(Some(out))
}

struct Scanned {
    id: u32,
    keyword: String,
    start: usize,
    end: usize,
    refs: Vec<u32>,
}

fn closure<'a>(
    records: &[Scanned],
    at: &HashMap<u32, usize>,
    from: impl IntoIterator<Item = &'a u32>,
    within: Option<&HashSet<u32>>,
) -> HashSet<u32> {
    let mut seen = HashSet::new();
    let mut stack = Vec::new();
    for &id in from {
        if at.contains_key(&id) && seen.insert(id) {
            stack.push(id);
        }
    }
    while let Some(id) = stack.pop() {
        for &next in &records[at[&id]].refs {
            if !at.contains_key(&next) || within.is_some_and(|w| !w.contains(&next)) {
                continue;
            }
            if seen.insert(next) {
                stack.push(next);
            }
        }
    }
    seen
}

/// Remove, in place, the records in `&out[data..]` only dropped products
/// reached, and repair pointer records naming them. Returns the count of
/// removed records (pointers that dropped included).
pub(super) fn withhold_orphaned_shapes(out: &mut String, data: usize, roots: &HashSet<u32>) -> usize {
    if roots.is_empty() {
        return 0;
    }
    let mut records: Vec<Scanned> = Vec::new();
    let mut at: HashMap<u32, usize> = HashMap::new();
    {
        let mut scanner = EntityScanner::new_at(out.as_bytes(), data);
        while let Some((id, keyword, start, end)) = scanner.next_entity() {
            let mut refs = Vec::new();
            arg_refs(&out.as_bytes()[start..end], &mut refs);
            let idx = records.len();
            at.insert(id, idx);
            records.push(Scanned { id, keyword: keyword.to_owned(), start, end, refs });
        }
    }

    let candidates = closure(&records, &at, roots, None);
    if candidates.is_empty() {
        return 0;
    }

    let mut named: HashSet<u32> = HashSet::new();
    let mut pointers: Vec<usize> = Vec::new();
    for (idx, rec) in records.iter().enumerate() {
        if candidates.contains(&rec.id) {
            continue;
        }
        if points_into(&rec.keyword) {
            if rec.refs.iter().any(|id| candidates.contains(id)) {
                pointers.push(idx);
            }
        } else {
            for &id in &rec.refs {
                if candidates.contains(&id) {
                    named.insert(id);
                }
            }
        }
    }

    let kept = closure(&records, &at, &named, Some(&candidates));
    let gone: HashSet<u32> = candidates.difference(&kept).copied().collect();
    if gone.is_empty() {
        return 0;
    }

    let mut removed: HashSet<u32> = gone.clone();
    let mut alive: Vec<bool> = vec![true; records.len()];
    let mut rewrites: Vec<Option<String>> = vec![None; records.len()];

    let mut pending = pointers;
    loop {
        let mut newly_removed: HashSet<u32> = HashSet::new();
        for idx in pending {
            if !alive[idx] {
                continue;
            }
            let current = rewrites[idx].as_deref().unwrap_or(&out[records[idx].start..records[idx].end]);
            match without_targets(current, &removed) {
                None => {
                    alive[idx] = false;
                    removed.insert(records[idx].id);
                    newly_removed.insert(records[idx].id);
                }
                Some(Some(next)) => {
                    records[idx].refs.clear();
                    arg_refs(next.as_bytes(), &mut records[idx].refs);
                    rewrites[idx] = Some(next);
                }
                Some(None) => {}
            }
        }
        if newly_removed.is_empty() {
            break;
        }
        pending = (0..records.len())
            .filter(|&i| {
                alive[i]
                    && !removed.contains(&records[i].id)
                    && records[i].refs.iter().any(|id| newly_removed.contains(id))
            })
            .collect();
    }

    for &id in &gone {
        alive[at[&id]] = false;
    }

    let bytes = out.as_bytes();
    let mut rebuilt = String::with_capacity(out.len());
    rebuilt.push_str(&out[..data]);
    let mut copied = data;
    let mut count = 0usize;
    for (idx, rec) in records.iter().enumerate() {
        if !alive[idx] {
            count += 1;
            let mut drop_start = rec.start;
            while drop_start > copied && matches!(bytes[drop_start - 1], b' ' | b'\t') {
                drop_start -= 1;
            }
            rebuilt.push_str(&out[copied..drop_start]);
            let mut drop_end = rec.end;
            if bytes.get(drop_end) == Some(&b'\r') && bytes.get(drop_end + 1) == Some(&b'\n') {
                drop_end += 2;
            } else if bytes.get(drop_end) == Some(&b'\n') {
                drop_end += 1;
            }
            copied = drop_end;
        } else if let Some(text) = &rewrites[idx] {
            rebuilt.push_str(&out[copied..rec.start]);
            rebuilt.push_str(text);
            copied = rec.end;
        } else {
            rebuilt.push_str(&out[copied..rec.end]);
            copied = rec.end;
        }
    }
    rebuilt.push_str(&out[copied..]);
    *out = rebuilt;
    count
}

#[cfg(test)]
#[path = "orphan_shape_tests.rs"]
mod tests;

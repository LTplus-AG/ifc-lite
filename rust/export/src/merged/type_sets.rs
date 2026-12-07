// SPDX-License-Identifier: MPL-2.0

//! The property sets a later model's type leaves behind when it unifies by
//! GlobalId (#12648). A type's key leaves its sets' own GlobalIds out
//! ([`super::guid`]'s content key), so a type whose sets only got new
//! GlobalIds on re-export unifies. The later type is not written, but its sets
//! repeat no GlobalId and were, with nothing naming them. They equal the
//! earlier type's sets when the content was compared; across a schema or unit
//! they unify by GlobalId alone and are left unreachable all the same.
//!
//! [`withheld_type_sets`] finds them for the plan to skip:
//! - the roots are the property set definitions a skipped type object names in
//!   `HasPropertySets`;
//! - the candidates are the roots and what they name, through records that are
//!   neither skipped nor rooted: an object a property names is kept as is;
//! - a candidate is withheld when every record naming it is skipped, outside
//!   the included closure or withheld, so a set another written record names
//!   is still written. A cycle among candidates keeps them.
//!
//! The drop planner (`PlannerGuids`) cannot see what is skipped, so it records
//! the GlobalId of every set a repeating type names as unknown
//! ([`type_set_ids`]). The TypeScript twin is `merged-type-sets.ts`.

use std::collections::{HashMap, HashSet};

use ifc_lite_core::{parser::StepRecord, IfcType};

use super::guid::content_key::HAS_PROPERTY_SETS;
use super::guid::SourceRecord;
use super::line_edit::arg_refs;
use super::plan::ModelIndex;
use crate::step_text::ref_spans;

/// What a type object's source record names in `HasPropertySets`.
pub(super) fn type_set_ids(record: &[u8]) -> Vec<u32> {
    StepRecord::parse(record)
        .and_then(|r| r.attrs().nth(HAS_PROPERTY_SETS))
        .map(|slot| ref_spans(slot).filter_map(|span| span.id).collect())
        .unwrap_or_default()
}

/// Attribute index of the member-list slot for property/quantity containers.
fn member_list_slot(ty: IfcType) -> Option<usize> {
    if ty.is_subtype_of(IfcType::IfcPropertySet) {
        Some(4) // HasProperties
    } else if ty.is_subtype_of(IfcType::IfcQuantitySet) {
        Some(5) // Quantities (IfcElementQuantity)
    } else if ty.is_subtype_of(IfcType::IfcComplexProperty) {
        Some(3) // HasProperties
    } else if ty.is_subtype_of(IfcType::IfcPhysicalComplexQuantity) {
        Some(2) // HasQuantities
    } else {
        None
    }
}

/// True when a type object's `HasPropertySets` contains an `IfcPropertyReferenceValue` with a non-`$` reference.
fn record_has_uncompared_ref(record: &SourceRecord<'_>) -> bool {
    let Some(kw) = StepRecord::parse(record.line).and_then(|r| r.keyword()) else { return false };
    if !IfcType::from_str(kw).is_subtype_of(IfcType::IfcTypeObject) { return false; }
    let mut queue = type_set_ids(record.line);
    let mut visited: HashSet<u32> = queue.iter().copied().collect();
    let mut i = 0;
    while let Some(&id) = queue.get(i) {
        i += 1;
        let Some(bytes) = record.origin.line(id) else { continue };
        let Some(parsed) = StepRecord::parse(bytes) else { return true };
        let Some(member_kw) = parsed.keyword() else { continue };
        let ty = IfcType::from_str(member_kw);
        if ty.is_subtype_of(IfcType::IfcPropertyReferenceValue) {
            let Some(slot) = parsed.attrs().nth(3) else { return true };
            if ref_spans(slot).next().is_some() { return true; }
            continue;
        }
        let Some(list_idx) = member_list_slot(ty) else { continue };
        let Some(slot) = parsed.attrs().nth(list_idx) else { return true };
        for next in ref_spans(slot).filter_map(|span| span.id) {
            if visited.insert(next) { queue.push(next); }
        }
    }
    false
}

/// Whether either unified type carries an uncompared `IfcPropertyReferenceValue` reference (#12648).
pub(super) fn has_uncompared_ref(earlier: &SourceRecord<'_>, later: &SourceRecord<'_>) -> bool {
    record_has_uncompared_ref(earlier) || record_has_uncompared_ref(later)
}

/// The local ids of one later model that no written record would name: see
/// the module doc.
pub(super) fn withheld_type_sets(
    index: &ModelIndex,
    skipped: &HashSet<u32>,
    prunable_types: &HashSet<u32>,
    rooted: &HashMap<u32, String>,
    included: &HashSet<u32>,
    selected: Option<&[u32]>,
) -> Vec<u32> {
    if prunable_types.is_empty() { return Vec::new(); } // no content-verified type unified
    let pinned: HashSet<u32> = selected.into_iter().flatten().copied().collect();
    let line = |id: u32| index.line_bytes(id).unwrap_or_default();
    let is = |id: u32, ty: IfcType| index.type_of.get(&id).is_some_and(|t| IfcType::from_str(t).is_subtype_of(ty));
    let (mut candidates, mut seen) = (Vec::new(), HashSet::new());
    for &id in index.order.iter().filter(|id| rooted.contains_key(id) && prunable_types.contains(id)) {
        if !included.contains(&id) || !is(id, IfcType::IfcTypeObject) { continue; }
        for set in type_set_ids(line(id)) {
            if !skipped.contains(&set) && !pinned.contains(&set) && is(set, IfcType::IfcPropertySetDefinition) && seen.insert(set) {
                candidates.push(set);
            }
        }
    }
    if candidates.is_empty() { return Vec::new(); }
    let mut refs = Vec::new();
    let mut walked = 0; // a breadth-first walk
    while let Some(&id) = candidates.get(walked) {
        refs.clear();
        arg_refs(line(id), &mut refs);
        for &next in &refs {
            let open = index.line_bytes(next).is_some()
                && !skipped.contains(&next)
                && !rooted.contains_key(&next)
                && !pinned.contains(&next);
            if open && seen.insert(next) {
                candidates.push(next);
            }
        }
        walked += 1;
    }
    let mut named_by: HashMap<u32, Vec<u32>> = HashMap::new();
    // A skipped record, or one outside the included closure, names nothing in the output.
    for &id in index.order.iter().filter(|id| !skipped.contains(id) && included.contains(id)) {
        refs.clear();
        arg_refs(line(id), &mut refs);
        // A record naming itself does not keep itself.
        for &named in refs.iter().filter(|&&named| named != id && seen.contains(&named)) {
            named_by.entry(named).or_default().push(id);
        }
    }
    let mut withheld = HashSet::new();
    let mut grew = true;
    while grew {
        grew = false;
        for &id in &candidates {
            if !withheld.contains(&id) && named_by.get(&id).into_iter().flatten().all(|by| withheld.contains(by)) {
                withheld.insert(id);
                grew = true;
            }
        }
    }
    candidates.retain(|id| withheld.contains(id));
    candidates
}

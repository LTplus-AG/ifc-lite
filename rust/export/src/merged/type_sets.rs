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
//!   `HasPropertySets`, and the non-rooted member targets (attributes past the
//!   `IfcRoot` header) of any skipped property/quantity set definition (#12718);
//! - the candidates are the roots and what they name, through records that are
//!   neither skipped, rooted, nor explicitly selected: an object a property
//!   names is kept as is. A skipped product's `ObjectPlacement` and
//!   `Representation` are not candidates: the TypeScript writer may adopt them
//!   onto the kept product (`SharedProductShapes`, #12265), so both walks
//!   leave them out. What happens to them afterwards still differs: TS adopts
//!   or withholds them (#12290), Rust writes them as they are;
//! - a candidate is withheld unless a record naming it is neither skipped,
//!   outside the included closure, nor withheld. A set another written record
//!   names is still written, and so is what it names; a cycle among candidates
//!   that nothing written names is withheld.
//!
//! The drop planner (`PlannerGuids`) cannot see what is skipped, so it records
//! the GlobalId of every set a repeating type names as unknown
//! ([`type_set_ids`]). The TypeScript twin is `merged-type-sets.ts`.

use std::collections::{HashMap, HashSet};

use ifc_lite_core::{parser::StepRecord, IfcType};

use super::guid::content_key::HAS_PROPERTY_SETS;
use super::line_edit::arg_refs;
use super::plan::ModelIndex;
use crate::step_text::ref_spans;

/// `IfcRoot` has 4 attributes (`GlobalId, OwnerHistory, Name, Description`);
/// property-set members (`HasProperties`, `Quantities`, ...) start at slot 4.
const PSET_MEMBER_START: usize = 4;

/// `IfcProduct`'s `ObjectPlacement` and `Representation` slots.
const PRODUCT_SHAPE_SLOTS: [usize; 2] = [5, 6];

/// What a type object's source record names in `HasPropertySets`.
pub(super) fn type_set_ids(record: &[u8]) -> Vec<u32> {
    StepRecord::parse(record)
        .and_then(|r| r.attrs().nth(HAS_PROPERTY_SETS))
        .map(|slot| ref_spans(slot).filter_map(|span| span.id).collect())
        .unwrap_or_default()
}

/// What a property/quantity set definition's source record names past its
/// `IfcRoot` header (#12718).
fn pset_member_ids(record: &[u8]) -> Vec<u32> {
    StepRecord::parse(record)
        .map(|r| {
            r.attrs()
                .skip(PSET_MEMBER_START)
                .flat_map(ref_spans)
                .filter_map(|span| span.id)
                .collect()
        })
        .unwrap_or_default()
}

/// What a product's source record names as its placement or shape.
fn product_shape_ids(record: &[u8]) -> Vec<u32> {
    StepRecord::parse(record)
        .map(|r| {
            r.attrs()
                .enumerate()
                .filter(|(slot, _)| PRODUCT_SHAPE_SLOTS.contains(slot))
                .flat_map(|(_, attr)| ref_spans(attr))
                .filter_map(|span| span.id)
                .collect()
        })
        .unwrap_or_default()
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
    let open = |id: u32| index.line_bytes(id).is_some() && !skipped.contains(&id) && !rooted.contains_key(&id) && !pinned.contains(&id);
    let (mut candidates, mut seen) = (Vec::new(), HashSet::new());
    for &id in index.order.iter().filter(|id| rooted.contains_key(id) && prunable_types.contains(id)) {
        if !included.contains(&id) { continue; }
        if is(id, IfcType::IfcTypeObject) {
            for set in type_set_ids(line(id)) {
                if !skipped.contains(&set) && !pinned.contains(&set) && is(set, IfcType::IfcPropertySetDefinition) && seen.insert(set) {
                    candidates.push(set);
                }
            }
        } else if is(id, IfcType::IfcPropertySetDefinition) {
            for member in pset_member_ids(line(id)) {
                if open(member) && seen.insert(member) {
                    candidates.push(member);
                }
            }
        }
    }
    if candidates.is_empty() { return Vec::new(); }
    // What a skipped product in the closure names as its placement or shape (the TypeScript twin's `adoptable`).
    let adoptable: HashSet<u32> = index.order.iter()
        .filter(|&&id| skipped.contains(&id) && rooted.contains_key(&id) && included.contains(&id) && is(id, IfcType::IfcProduct))
        .flat_map(|&id| product_shape_ids(line(id)))
        .collect();
    candidates.retain(|id| !adoptable.contains(id));
    seen.retain(|id| !adoptable.contains(id));
    let mut refs = Vec::new();
    let mut walked = 0; // a breadth-first walk
    while let Some(&id) = candidates.get(walked) {
        refs.clear();
        arg_refs(line(id), &mut refs);
        for &next in &refs {
            if open(next) && !adoptable.contains(&next) && seen.insert(next) {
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
    // The greatest fixed point: start from every candidate, give back one a kept record names (#12718).
    let mut withheld = seen; // exactly the candidates
    let mut shrank = true;
    while shrank {
        shrank = false;
        for &id in &candidates {
            if withheld.contains(&id) && !named_by.get(&id).into_iter().flatten().all(|by| withheld.contains(by)) {
                withheld.remove(&id);
                shrank = true;
            }
        }
    }
    candidates.retain(|id| withheld.contains(id));
    candidates
}

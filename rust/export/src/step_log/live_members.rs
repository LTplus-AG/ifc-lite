// SPDX-License-Identifier: MPL-2.0
//! The live members of each source property set an export regenerates
//! (#12585, `step-pset-live-members.ts`): every member the session did not
//! delete, in set order, under the name the session gives it (a Name edit, by
//! name or by position, renames it; one that clears the Name leaves the source
//! name on a member that is no longer the property it names). Base rows carry
//! no member ids, so the rows of a set the session renamed or deleted a member
//! of are rebuilt from these members by id, and the reused atoms, enumerations
//! and units are collected from the same list.

use std::collections::HashMap;

use super::base::{BaseSets, PSet};
use super::cow::attribute_edit;
use super::jsval::JsVal;
use super::pass::Pass;
use super::readers;

/// `IfcProperty.Name`: a positional edit of this slot renames the member.
const PROPERTY_NAME_SLOT: usize = 0;

/// A live source member of a set: its express id, the name its regenerated
/// row carries, and whether the session cleared its Name.
pub(crate) struct LiveMember {
    pub(crate) id: u32,
    pub(crate) name: String,
    pub(crate) cleared: bool,
}

/// Set name -> its live members in set order. A set name left out reuses nothing from its source.
pub(crate) type LiveMembers = HashMap<String, Vec<LiveMember>>;

/// `liveSetMembers`: the live members of each set name one source set carries
/// among `offers`, and `base` with the rows of every set the session renamed
/// or deleted a member of rebuilt from those members. A set whose name the
/// base lists twice is left out, so it reuses nothing.
pub(crate) fn live_set_members(pass: &Pass<'_, '_>, reader: &BaseSets<'_, '_>, mut base: Vec<PSet>, offers: &[(String, u32)]) -> (Vec<PSet>, LiveMembers) {
    let mut live = LiveMembers::new();
    let mut sets: Vec<(&str, Option<u32>)> = Vec::new();
    for (name, id) in offers {
        match sets.iter_mut().find(|(n, _)| n == name) {
            Some(entry) => entry.1 = entry.1.filter(|seen| seen == id),
            None => sets.push((name, Some(*id))),
        }
    }
    for (set_name, set) in sets {
        let Some(set) = set else { continue };
        let Some(line) = pass.src.line(set) else { continue };
        let mut members = Vec::new();
        let mut touched = false;
        for id in readers::property_ids_in_set(&line) {
            let Some((_, attrs)) = pass.src.entity(id) else { continue };
            let edit = attribute_edit(pass, id, PROPERTY_NAME_SLOT, "Name");
            let cleared = edit.is_some_and(|e| e.is_none_or(str::is_empty));
            let name = match edit {
                Some(Some(new)) if !new.is_empty() => Some(new),
                _ => attrs.first().and_then(JsVal::as_str),
            };
            touched |= edit.is_some() || pass.is_deleted(id);
            if let Some(name) = name.filter(|n| !n.is_empty() && !pass.is_deleted(id)) {
                members.push(LiveMember { id, name: name.to_string(), cleared });
            }
        }
        if touched {
            let Some(at) = base.iter().position(|s| s.name == set_name) else { continue };
            if base[at + 1..].iter().any(|s| s.name == set_name) {
                continue;
            }
            base[at].properties = reader.member_rows(set, &members);
        }
        live.insert(set_name.to_string(), members);
    }
    (base, live)
}

// SPDX-License-Identifier: MPL-2.0
//! Source property members the session RENAMED or DELETED (#12585,
//! `step-pset-member-renames.ts`). A Name edit on an `IfcProperty` record
//! (named `Name`, or positional slot 0) changes which property the member is:
//! the regenerated set lists it under its new name, an edit under its old name
//! is a different property, and an edit under its new name is this one. A
//! deleted member is not listed at all, so the set's rows follow the live
//! members its reused atoms and units are collected from.

use std::collections::HashMap;

use super::base::PSet;
use super::cow::{attribute_edit, PROPERTY_NAME_SLOT};
use super::pass::Pass;
use super::readers;

/// Set name -> source member id -> the Name the session gave it.
pub(crate) type MemberRenames = HashMap<String, HashMap<u32, String>>;

/// `renamedTo`: the Name the session gave member `id`, when its Name edit is a non-empty string.
fn renamed_to(pass: &Pass<'_, '_>, id: u32) -> Option<String> {
    attribute_edit(pass, id, PROPERTY_NAME_SLOT, "Name").flatten().filter(|v| !v.is_empty()).map(str::to_string)
}

/// `renameBaseMembers`: `base` with the renamed members of each edited set
/// listed under their new names and the deleted ones left out, and the renames
/// that applied. Only a set name one source set carries among `offers` is
/// changed, and only when the base lists that set's readable, named members in
/// set order, each under its source name or its new one; any other set keeps
/// its rows as the base lists them.
pub(crate) fn rename_base_members(pass: &Pass<'_, '_>, mut base: Vec<PSet>, offers: &[(String, u32)]) -> (Vec<PSet>, MemberRenames) {
    let mut renames = MemberRenames::new();
    let mut sets: Vec<(&str, Option<u32>)> = Vec::new();
    for (name, id) in offers {
        match sets.iter_mut().find(|(n, _)| n == name) {
            Some(entry) => entry.1 = entry.1.filter(|seen| seen == id),
            None => sets.push((name, Some(*id))),
        }
    }
    for (set_name, set) in sets {
        let Some(line) = set.and_then(|set| pass.src.line(set)) else { continue };
        let ids = readers::property_ids_in_set(&line);
        let new_names: Vec<Option<String>> = ids.iter().map(|&id| renamed_to(pass, id)).collect();
        if ids.iter().zip(&new_names).all(|(&id, name)| name.is_none() && !pass.is_deleted(id)) {
            continue;
        }
        let mut members: Vec<(u32, String, Option<String>)> = Vec::new();
        for (member, name) in ids.into_iter().zip(new_names) {
            let Some((_, attrs)) = pass.src.entity(member) else { continue };
            let Some(source) = attrs.first().and_then(|v| v.as_str()).filter(|s| !s.is_empty()) else { continue };
            members.push((member, source.to_string(), name));
        }
        let Some(at) = base.iter().position(|s| s.name == set_name) else { continue };
        let props = &base[at].properties;
        if base[at + 1..].iter().any(|s| s.name == set_name)
            || props.len() != members.len()
            || props.iter().zip(&members).any(|(p, (_, source, name))| p.name != *source && Some(&p.name) != name.as_ref())
        {
            continue;
        }
        let rows = std::mem::take(&mut base[at].properties).into_iter().zip(&members);
        base[at].properties = rows
            .filter(|(_, (id, ..))| !pass.is_deleted(*id))
            .map(|(mut p, (_, source, name))| {
                p.name.clone_from(name.as_ref().unwrap_or(source));
                p
            })
            .collect();
        let renamed: HashMap<u32, String> = members.into_iter().filter(|(id, ..)| !pass.is_deleted(*id)).filter_map(|(id, _, name)| Some((id, name?))).collect();
        if !renamed.is_empty() {
            renames.insert(set_name.to_string(), renamed);
        }
    }
    (base, renames)
}

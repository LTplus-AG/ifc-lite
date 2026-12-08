// SPDX-License-Identifier: MPL-2.0
//! The live members of each source property set an export regenerates
//! (#12585, `step-pset-live-members.ts`): every member the set lists once the
//! session's edits apply (`set_member_ids`), less the ones it deleted, each read
//! from the record the export writes for it (a created member's included), so its name, class,
//! value, data type and unit are the edited ones. A member with no Name is not
//! a property and is left out. Base rows carry no member ids and the base reads
//! the source, so the rows of a set whose membership or members the session
//! edited are rebuilt from these records by id, and the reused atoms,
//! enumerations and units are collected from the same list.

use std::borrow::Cow;
use std::collections::HashMap;

use super::base::{BaseSets, PSet, HAS_PROPERTIES_SLOT};
use super::cow::attribute_edit;
use super::extract::extract_entity;
use super::jsval::JsVal;
use super::pass::Pass;
use super::readers::property_ids_in_set;
use super::values::attribute_slot;

/// A live member of a set: its express id, its Name and its record
/// (UPPER class, attributes) as the export writes it.
pub(crate) struct LiveMember {
    pub(crate) id: u32,
    pub(crate) name: String,
    pub(crate) ty: String,
    pub(crate) attrs: Vec<JsVal>,
}

/// Set name -> its live members in set order. A set name left out reuses nothing from its source.
pub(crate) type LiveMembers = HashMap<String, Vec<LiveMember>>;

/// Member `id` as the export writes it, as `nativeSetLine` reads a set: a
/// created member's authored record or a source one, with the session's
/// edits applied when `edited`; `None` when it is unreadable. A source member
/// whose edits cannot be written reads as its source record, so it stays
/// referenced and the writer reports the edit.
fn member_record(pass: &Pass<'_, '_>, id: u32, edited: bool) -> Option<(String, Vec<JsVal>)> {
    let line = match pass.overlay.created(id) {
        Some(e) => {
            let upper = e.entity_type.to_uppercase();
            let args: Result<Vec<String>, _> = e.attributes.iter().enumerate().map(|(i, v)| attribute_slot(&upper, i, v, pass.schema)).collect();
            Cow::Owned(format!("#{id}={upper}({});", args.ok()?.join(",")))
        }
        None => pass.src.line(id)?,
    };
    let text = match edited.then(|| pass.mutated_line(id, &line, &mut Vec::new())) {
        Some(Ok((text, _))) => Cow::Owned(text),
        Some(Err(_)) if pass.is_overlay_created(id) => return None,
        _ => line,
    };
    extract_entity(&text).map(|(_, ty, attrs)| (ty, attrs))
}

/// `getPropertyIdsInSet`: the members of source set `set`'s closing list, read
/// off its line with the session's named or positional edits applied, as
/// `currentSetLine` renders it; `None` when those edits cannot be written.
fn set_member_ids(pass: &Pass<'_, '_>, set: u32) -> Option<Vec<u32>> {
    let line = pass.src.line(set)?;
    if pass.attribute_edits(set).is_some_and(|e| !e.is_empty()) || !pass.overlay.positionals(set).is_empty() {
        return pass.mutated_line(set, &line, &mut Vec::new()).ok().map(|(text, _)| property_ids_in_set(&text));
    }
    Some(property_ids_in_set(&line))
}

/// `liveSetMembers`: the live members of each set name one source set carries
/// among `offers`, and `base` with the rows of every set whose membership, or
/// one of whose members, the session edited or deleted rebuilt from those
/// members. A set whose name the base lists twice is left out, so it reuses
/// nothing.
pub(crate) fn live_set_members(pass: &Pass<'_, '_>, reader: &BaseSets<'_, '_>, mut base: Vec<PSet>, offers: &[(String, u32)]) -> (Vec<PSet>, LiveMembers) {
    let mut live = LiveMembers::new();
    let mut sets: Vec<(&str, Option<u32>)> = Vec::new();
    for (name, id) in offers {
        match sets.iter_mut().find(|(n, _)| n == name) {
            Some(entry) => entry.1 = entry.1.filter(|seen| seen == id),
            None => sets.push((name, Some(*id))),
        }
    }
    // A created member, or one the session retyped or edited by name or position.
    let edited = |id: u32| {
        pass.is_overlay_created(id)
            || pass.overlay.retypes.contains_key(&id)
            || pass.attribute_edits(id).is_some_and(|e| !e.is_empty())
            || !pass.overlay.positionals(id).is_empty()
    };
    for (set_name, set) in sets {
        let Some(set) = set else { continue };
        let mut members = Vec::new();
        let mut touched = attribute_edit(pass, set, HAS_PROPERTIES_SLOT, "HasProperties").is_some();
        // A set whose own edits cannot be written is left as the base lists it.
        let Some(ids) = set_member_ids(pass, set) else { continue };
        for id in ids {
            let gone = pass.is_deleted(id);
            let changed = !gone && edited(id);
            touched |= gone || changed;
            let Some((ty, attrs)) = (!gone).then(|| member_record(pass, id, changed)).flatten() else { continue };
            if let Some(name) = attrs.first().and_then(JsVal::as_str).filter(|n| !n.is_empty()) {
                members.push(LiveMember { id, name: name.to_string(), ty, attrs });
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

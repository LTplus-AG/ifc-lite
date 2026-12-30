// SPDX-License-Identifier: MPL-2.0
//! The live members of each source property set an export regenerates
//! (#12585, `step-pset-live-members.ts`): every member the set lists once the
//! session's edits apply (`set_member_ids`), less the ones it deleted, each
//! read from the record the export writes for it (a created member's
//! included), so its name, class, value, data type and unit are the edited
//! ones. A member with no Name is not a property and is left out. Base rows
//! carry no member ids and the base reads the source, so the rows of a set
//! whose membership or members the session edited are rebuilt from these
//! records by id, and the reused atoms, enumerations and units are collected
//! from the same list.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

use super::base::{BaseSets, PSet, HAS_PROPERTIES_SLOT};
use super::cow::{attribute_edit, is_deleted_self_set};
use super::extract::extract_entity;
use super::jsval::JsVal;
use super::overlay::Op;
use super::pass::Pass;
use super::readers::{property_ids_in_set, property_set_name};
use super::values::Unwritable;

/// `IfcProperty.Name`: the slot a rename edits.
const PROPERTY_NAME_SLOT: usize = 0;

/// A live member of a set: its express id, its Name and its record
/// (UPPER class, attributes) as the export writes it.
pub(crate) struct LiveMember {
    pub(crate) id: u32,
    pub(crate) name: String,
    pub(crate) ty: String,
    pub(crate) attrs: Vec<JsVal>,
}

/// A set or member whose overlay edit the writer cannot serialize, retained so
/// regeneration validates and refuses it whenever still needed.
pub(crate) struct UnwritableMember {
    pub(crate) name: String,
    pub(crate) set_level: bool,
    pub(crate) error: Unwritable,
}

enum MemberRead {
    Ok(String, Vec<JsVal>),
    Unwritable { record: Option<(String, Vec<JsVal>)>, name: String, error: Unwritable },
    Missing,
}

/// Set name -> its live members in set order. A set name left out reuses nothing from its source.
pub(crate) type LiveMembers = HashMap<String, Vec<LiveMember>>;

/// Per-set list of member records whose overlay edit the writer could not serialize.
pub(crate) type UnwritableMembers = Vec<(String, Vec<UnwritableMember>)>;

/// `currentSetLine`: collection, reuse and type rewrites must read the same
/// STEP slots, even for created records and retypes (#14048).
pub(crate) fn current_line<'a>(pass: &Pass<'_, 'a>, id: u32) -> Result<Option<Cow<'a, str>>, Unwritable> {
    if !pass.overlay.has_record_edits(id) {
        return Ok(pass.src.line(id));
    }
    let (line, authored) = if let Some(e) = pass.overlay.created(id) {
        let (line, authored) = e.authored_line(pass.write_as());
        (Cow::Owned(line), authored)
    } else if let Some(line) = pass.src.line(id) {
        (line, Default::default())
    } else {
        return Ok(None);
    };
    Ok(Some(Cow::Owned(pass.mutated_line(id, &line, authored, &mut Vec::new())?.0)))
}

/// An unwritable member list must not hide the set from a deletion. Defer
/// its error to `refuse_unwritable_members` if regeneration still needs it.
pub(crate) fn current_set_name(pass: &Pass<'_, '_>, id: u32) -> Option<String> {
    current_name(pass, id, property_set_name)
}

/// [`current_set_name`] of the set class `read` takes the Name from; `Name` is slot 2 of a quantity set too.
pub(crate) fn current_name(pass: &Pass<'_, '_>, id: u32, read: fn(&str) -> Option<String>) -> Option<String> {
    match current_line(pass, id) {
        Ok(line) => line.and_then(|text| read(&text)),
        Err(_) => {
            let slot = ifc_lite_core::slot::IfcPropertySet::NAME.index();
            if let Some(name) = attribute_edit(pass, id, slot, "Name") {
                return name.map(str::to_owned);
            }
            pass.overlay.created(id).and_then(|e| e.attributes.get(slot)?.as_str().map(str::to_owned))
                .or_else(|| pass.src.line(id).and_then(|text| read(&text)))
        }
    }
}

/// Member `id` as the export writes it, as `nativeSetLine` reads a set: a
/// created member's authored record or a source one, with the session's
/// edits applied; `Missing` when it has no readable record. A
/// member with an edit the writer cannot spell returns `Unwritable` with its
/// fallback record under the Name the session gives it, so regeneration keeps
/// the row aligned and refuses the unwritable edit unless deleted.
fn member_record(pass: &Pass<'_, '_>, id: u32) -> MemberRead {
    let fallback_name = |record: Option<&(String, Vec<JsVal>)>| -> String {
        if let Some(name) = attribute_edit(pass, id, PROPERTY_NAME_SLOT, "Name") {
            return name.unwrap_or_default().to_string();
        }
        if let Some(name) = record.and_then(|(_, attrs)| attrs.first().and_then(JsVal::as_str)) {
            return name.to_string();
        }
        if let Some(name) = pass.overlay.created(id).and_then(|e| e.attributes.first()).and_then(|v| v.as_str()) {
            return name.to_string();
        }
        String::new()
    };
    let text = match current_line(pass, id) {
        Ok(Some(text)) => text,
        Ok(None) => return MemberRead::Missing,
        Err(error) => {
            let mut record = pass.src.entity(id);
            let edit_name = attribute_edit(pass, id, PROPERTY_NAME_SLOT, "Name");
            let name = fallback_name(record.as_ref());
            if let (Some(_), Some((_, attrs))) = (edit_name, record.as_mut()) {
                if let Some(slot) = attrs.first_mut() {
                    *slot = JsVal::Str(name.clone());
                }
            }
            return MemberRead::Unwritable { record, name, error };
        }
    };
    match extract_entity(&text) {
        Some((_, ty, attrs)) => MemberRead::Ok(ty, attrs),
        None => MemberRead::Missing,
    }
}

/// Refuse unwritable edits on a regenerated property set whose host will be
/// emitted: set-level errors refuse whenever the set is regenerated (including
/// deleted then recreated), whereas member-level errors are skipped for a
/// deleted self set or a property deleted in the overlay.
pub(crate) fn refuse_unwritable_members(
    pass: &Pass<'_, '_>,
    entity: u32,
    regenerated: &HashSet<String>,
    unwritable: UnwritableMembers,
) -> Result<(), Unwritable> {
    if !pass.will_be_emitted(entity) || unwritable.is_empty() {
        return Ok(());
    }
    for (set_name, entries) in unwritable {
        if !regenerated.contains(&set_name) {
            continue;
        }
        let deleted_self = is_deleted_self_set(pass, entity, &set_name, None);
        for UnwritableMember { name, set_level, error } in entries {
            if !set_level && deleted_self {
                continue;
            }
            if !name.is_empty() && pass.overlay.props.get(&(entity, set_name.clone(), name)).is_some_and(|m| m.op == Op::Delete) {
                continue;
            }
            return Err(error);
        }
    }
    Ok(())
}

/// `getPropertyIdsInSet`: the members of source set `set`'s closing list, read
/// off its line with the session's named or positional edits applied, as
/// `currentSetLine` renders it; an error when those edits cannot be written.
pub(crate) fn set_member_ids(pass: &Pass<'_, '_>, set: u32) -> Result<Vec<u32>, Unwritable> {
    Ok(current_line(pass, set)?.map(|line| property_ids_in_set(&line)).unwrap_or_default())
}

/// `liveSetMembers`: the live members of each set name one source set carries
/// among `offers`, `base` with the rows of every set whose membership or
/// members the session edited or deleted rebuilt from those members (or, when
/// `base` has no row for a touched active set because its source members all
/// had empty names before rename, pushing a rebuilt base row from all live
/// members so rename-only siblings are kept while deleted sets remain absent),
/// and any unwritable member or `HasProperties` errors deferred until regeneration
/// confirms the set is still written for an emitted host. A set whose name the
/// base lists twice is left out, so it reuses nothing.
pub(crate) fn live_set_members(
    pass: &Pass<'_, '_>,
    reader: &BaseSets<'_, '_>,
    entity: u32,
    mut base: Vec<PSet>,
    offers: &[(String, u32, Option<u32>)],
) -> (Vec<PSet>, LiveMembers, UnwritableMembers) {
    let mut live = LiveMembers::new();
    let mut unwritable = Vec::new();
    let mut sets: Vec<(&str, Vec<u32>)> = Vec::new();
    for (name, id, _) in offers {
        match sets.iter_mut().find(|(n, _)| n == name) {
            Some(entry) => {
                if !entry.1.contains(id) {
                    entry.1.push(*id);
                }
            }
            None => sets.push((name, vec![*id])),
        }
    }
    for (set_name, set_ids) in sets {
        if set_ids.len() > 1 {
            // Conflicting set names disable reuse, yet every offered set and edited member still collects deferred errors (#12585).
            let mut conflict_unwritable = Vec::new();
            for offer in set_ids {
                let offer_ids = match set_member_ids(pass, offer) {
                    Ok(ids) => ids,
                    Err(error) => {
                        conflict_unwritable.push(UnwritableMember { name: String::new(), set_level: true, error });
                        continue;
                    }
                };
                for prop_id in offer_ids {
                    if pass.is_deleted(prop_id) || !pass.overlay.has_record_edits(prop_id) {
                        continue;
                    }
                    if let MemberRead::Unwritable { name, error, .. } = member_record(pass, prop_id) {
                        conflict_unwritable.push(UnwritableMember { name, set_level: false, error });
                    }
                }
            }
            if !conflict_unwritable.is_empty() {
                unwritable.push((set_name.to_string(), conflict_unwritable));
            }
            continue;
        }
        let set = set_ids[0];
        let mut members = Vec::new();
        let mut set_unwritable = Vec::new();
        let mut touched = attribute_edit(pass, set, HAS_PROPERTIES_SLOT, "HasProperties").is_some();
        let ids = match set_member_ids(pass, set) {
            Ok(ids) => ids,
            Err(error) => {
                unwritable.push((set_name.to_string(), vec![UnwritableMember { name: String::new(), set_level: true, error }]));
                continue;
            }
        };
        for id in ids {
            if pass.is_deleted(id) {
                touched = true;
                continue;
            }
            touched |= pass.overlay.has_record_edits(id);
            let (ty, attrs) = match member_record(pass, id) {
                MemberRead::Ok(ty, attrs) => (ty, attrs),
                MemberRead::Unwritable { record, name, error } => {
                    set_unwritable.push(UnwritableMember { name, set_level: false, error });
                    let Some(pair) = record else { continue };
                    pair
                }
                MemberRead::Missing => continue,
            };
            if let Some(name) = attrs.first().and_then(JsVal::as_str).filter(|n| !n.is_empty()) {
                members.push(LiveMember { id, name: name.to_string(), ty, attrs });
            }
        }
        if !set_unwritable.is_empty() {
            unwritable.push((set_name.to_string(), set_unwritable));
        }
        if touched {
            let matches_live = |s: &PSet| s.name == set_name && !pass.overlay.is_pset_deleted(entity, &s.name, s.source);
            if let Some(at) = base.iter().position(matches_live) {
                if base[at + 1..].iter().any(matches_live) {
                    continue;
                }
                base[at].properties = reader.member_rows(&pass.overlay, set, &members);
            } else if !members.is_empty()
                && pass.overlay.new_psets.get(&entity).is_some_and(|sets| sets.iter().any(|s| s.name == set_name))
            {
                let global_id = pass
                    .src
                    .entity(set)
                    .and_then(|(_, attrs)| attrs.first().and_then(JsVal::as_str).map(str::to_string))
                    .unwrap_or_default();
                base.push(PSet { name: set_name.to_string(), global_id, source: Some(set), properties: reader.member_rows(&pass.overlay, set, &members) });
            } else {
                continue;
            }
        }
        live.insert(set_name.to_string(), members);
    }
    (base, live, unwritable)
}

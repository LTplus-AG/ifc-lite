// SPDX-License-Identifier: MPL-2.0
//! Migrate pending property and quantity edits when an `IfcPropertySet` or
//! `IfcElementQuantity` record's `Name` changes during mutation-log replay (#15089).

use ifc_lite_core::slot;

use super::base::BaseSets;
use super::jsval::JsVal;
use super::overlay::Overlay;

struct LiveSet {
    id: u32,
    name: String,
    members: Vec<String>,
}

struct PendingMember {
    name: String,
    is_new: bool,
}

struct OwnerCapture {
    owner: u32,
    target_index: usize,
    live_sets: Vec<LiveSet>,
    members: Vec<PendingMember>,
}

/// Snapshot of owners and pending edits captured right before a set's `Name` changes.
pub(crate) struct RenameCapture {
    set_id: u32,
    old_name: String,
    is_qset: bool,
    owners: Vec<OwnerCapture>,
}

fn member_owned_by_target(live_sets: &[LiveSet], target_name: &str, set_id: u32, member: &str) -> bool {
    let mut same_old = live_sets.iter().filter(|s| s.name == target_name);
    let Some(first) = same_old.next() else { return false };
    let rest: Vec<&LiveSet> = same_old.collect();
    if rest.is_empty() {
        return first.id == set_id;
    }
    if let Some(holder) = std::iter::once(first)
        .chain(rest)
        .find(|s| s.members.iter().any(|m| m == member))
    {
        return holder.id == set_id;
    }
    first.id == set_id
}

/// Capture all owners (occurrences and types) with pending edits on `set_id` before its `Name` is written.
pub(crate) fn capture_before_name_write(
    o: &Overlay,
    base: &mut BaseSets<'_, '_>,
    set_id: u32,
) -> Option<RenameCapture> {
    let (ty, attrs) = base.live(o, set_id)?;
    let is_qset = match ty.as_str() {
        "IFCPROPERTYSET" => false,
        "IFCELEMENTQUANTITY" => true,
        _ => return None,
    };
    let name_slot = if is_qset {
        slot::IfcElementQuantity::NAME.index()
    } else {
        slot::IfcPropertySet::NAME.index()
    };
    let old_name = attrs.get(name_slot).and_then(JsVal::as_str).unwrap_or("").to_string();
    // An empty Name is still an intermediate address on a later restore.
    // Walk attachments only for owners with edits at this address, in stable order.
    let keys = if is_qset { &o.quant_keys } else { &o.prop_keys };
    let mut candidate_owners: Vec<u32> = keys
        .iter()
        .filter(|(_, rows)| rows.iter().any(|(name, _)| name == &old_name))
        .map(|(&owner, _)| owner)
        .collect();
    candidate_owners.sort_unstable();
    let mut owners = Vec::new();
    for owner in candidate_owners {
        let raw_sets = base.live_sets_for_rename(o, owner, is_qset);
        let live_sets: Vec<LiveSet> = raw_sets
            .into_iter()
            .filter(|(id, name, _)| {
                if is_qset {
                    !o.is_qset_deleted(owner, name, Some(*id))
                } else {
                    !o.is_pset_deleted(owner, name, Some(*id))
                }
            })
            .map(|(id, name, members)| LiveSet { id, name, members })
            .collect();
        let Some(target_index) = live_sets.iter().position(|s| s.id == set_id) else {
            continue;
        };
        let target_set = &live_sets[target_index];
        let keys = if is_qset { o.quant_keys.get(&owner) } else { o.prop_keys.get(&owner) };
        let mut members = Vec::new();
        for (set_name, member_name) in keys.into_iter().flatten() {
            if set_name != &old_name {
                continue;
            }
            if !member_owned_by_target(&live_sets, &target_set.name, set_id, member_name) {
                continue;
            }
            let is_new = !target_set.members.iter().any(|m| m == member_name);
            members.push(PendingMember { name: member_name.clone(), is_new });
        }
        if !members.is_empty() {
            owners.push(OwnerCapture { owner, target_index, live_sets, members });
        }
    }
    (!owners.is_empty()).then_some(RenameCapture { set_id, old_name, is_qset, owners })
}

fn has_member_conflict(
    o: &Overlay,
    owner: &OwnerCapture,
    member: &PendingMember,
    set_id: u32,
    new_name: &str,
    is_qset: bool,
) -> bool {
    if owner
        .live_sets
        .iter()
        .any(|s| s.id != set_id && s.name == new_name && s.members.iter().any(|m| m == &member.name))
    {
        return true;
    }
    if member.is_new
        && owner
            .live_sets
            .iter()
            .take(owner.target_index)
            .any(|s| s.id != set_id && s.name == new_name)
    {
        return true;
    }
    let key = (owner.owner, new_name.to_string(), member.name.clone());
    if is_qset {
        if o.quants.contains_key(&key) {
            return true;
        }
        o.new_qsets
            .get(&owner.owner)
            .and_then(|sets| sets.iter().find(|s| s.name == new_name))
            .is_some_and(|s| s.quantities.iter().any(|q| q.name == member.name))
    } else {
        if o.props.contains_key(&key) {
            return true;
        }
        o.new_psets
            .get(&owner.owner)
            .and_then(|sets| sets.iter().find(|s| s.name == new_name))
            .is_some_and(|s| s.properties.iter().any(|p| p.name == member.name))
    }
}

fn drop_moved_from_new_set(o: &mut Overlay, owner: u32, old_name: &str, member: &str, is_qset: bool) {
    if is_qset {
        let emptied = o
            .new_qsets
            .get_mut(&owner)
            .and_then(|sets| sets.iter_mut().find(|s| s.name == old_name))
            .is_some_and(|s| {
                s.quantities.retain(|q| q.name != member);
                s.quantities.is_empty()
            });
        if emptied {
            o.remove_new_qset(owner, old_name);
        }
    } else {
        let emptied = o
            .new_psets
            .get_mut(&owner)
            .and_then(|sets| sets.iter_mut().find(|s| s.name == old_name))
            .is_some_and(|s| {
                s.properties.retain(|p| p.name != member);
                s.properties.is_empty()
            });
        if emptied {
            if let Some(sets) = o.new_psets.get_mut(&owner) {
                sets.retain(|s| s.name != old_name);
                if sets.is_empty() {
                    o.new_psets.remove(&owner);
                }
            }
        }
    }
}

/// Move non-conflicting pending edits from `old_name` to the set's new live `Name`.
pub(crate) fn migrate_after_name_write(o: &mut Overlay, base: &BaseSets<'_, '_>, capture: RenameCapture) {
    let Some((_, attrs)) = base.live(o, capture.set_id) else { return };
    let name_slot = if capture.is_qset {
        slot::IfcElementQuantity::NAME.index()
    } else {
        slot::IfcPropertySet::NAME.index()
    };
    let new_name = attrs.get(name_slot).and_then(JsVal::as_str).unwrap_or("").to_string();
    if new_name == capture.old_name {
        return;
    }
    let first_warning = o.rename_warnings.len();
    for owner_cap in &capture.owners {
        let mut moved_any = false;
        for member in &owner_cap.members {
            if has_member_conflict(o, owner_cap, member, capture.set_id, &new_name, capture.is_qset) {
                let kind = if capture.is_qset { "quantity" } else { "property" };
                o.rename_warnings.push(format!(
                    "Set rename of {kind} set #{} ({:?} -> {new_name:?}) left edit {:?} on #{} under {:?} because it would conflict in {new_name:?}.",
                    capture.set_id, capture.old_name, member.name, owner_cap.owner, capture.old_name,
                ));
                continue;
            }
            if capture.is_qset {
                let old_key = (owner_cap.owner, capture.old_name.clone(), member.name.clone());
                if let Some(row) = o.quants.get(&old_key).cloned() {
                    o.drop_quant(owner_cap.owner, &capture.old_name, &member.name);
                    drop_moved_from_new_set(o, owner_cap.owner, &capture.old_name, &member.name, true);
                    o.set_quant(owner_cap.owner, &new_name, &member.name, row);
                    o.migrated_qsets.insert((owner_cap.owner, capture.set_id));
                    moved_any = true;
                }
            } else {
                let old_key = (owner_cap.owner, capture.old_name.clone(), member.name.clone());
                if let Some(row) = o.props.get(&old_key).cloned() {
                    o.drop_prop(owner_cap.owner, &capture.old_name, &member.name);
                    drop_moved_from_new_set(o, owner_cap.owner, &capture.old_name, &member.name, false);
                    o.set_prop(owner_cap.owner, &new_name, &member.name, row);
                    moved_any = true;
                }
            }
        }
        if moved_any {
            let old_still_pending = if capture.is_qset {
                o.quant_keys.get(&owner_cap.owner).is_some_and(|k| k.iter().any(|(s, _)| s == &capture.old_name))
                    || o.deleted_qsets.contains(&(owner_cap.owner, capture.old_name.clone()))
            } else {
                o.prop_keys.get(&owner_cap.owner).is_some_and(|k| k.iter().any(|(s, _)| s == &capture.old_name))
                    || o.deleted_psets.contains(&(owner_cap.owner, capture.old_name.clone()))
            };
            if !old_still_pending {
                o.history.retain(|t| {
                    !(t.entity == owner_cap.owner && t.set_name == capture.old_name && t.quantity == capture.is_qset)
                });
            }
            o.touch(owner_cap.owner, &new_name, capture.is_qset);
        }
    }
    // Keep journal order across renames and hide hash-map owner order within one rename.
    o.rename_warnings[first_warning..].sort_unstable();
}

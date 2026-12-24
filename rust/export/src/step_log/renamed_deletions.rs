// SPDX-License-Identifier: MPL-2.0
//! Keeps a whole-set deletion with the sets it was about (#15076): the port of
//! `renamed-deleted-sets.ts` and `collectDetachedSets`.
//!
//! The overlay keeps such a deletion by element and set name, and compares it
//! with the name a set has now. A rename would therefore bring the deleted set
//! back, or drag another set into the deletion. So when a set gets another
//! name, the deletions by its old and its new name are turned into detachments
//! of the records they hide, which follow a record whatever it is called.

use std::collections::{HashMap, HashSet};

use ifc_lite_core::slot;

use super::base::BaseSets;
use super::collect::{is_type_class, type_owned_ids, RelsByEntity};
use super::cow::SharedSetDetachments;
use super::ledger::Kind;
use super::live_members::{current_line, current_name};
use super::overlay::{Op, Overlay};
use super::pass::Pass;
use super::readers::element_quantity_name;
use super::values::Unwritable;

/// `Name` is the third attribute of every set.
pub(crate) const NAME_SLOT: usize = slot::IfcPropertySet::NAME.index();

/// A source set the session took off an element.
#[derive(Clone, Copy, PartialEq)]
pub(crate) struct Detached {
    pub(crate) entity: u32,
    pub(crate) set: u32,
    pub(crate) quantity: bool,
}

/// A source set of an element under the name it has now.
pub(crate) struct SetRecord {
    pub(crate) id: u32,
    pub(crate) name: String,
    /// Without a GlobalId a record cannot be detached.
    pub(crate) identified: bool,
}

/// Which elements with a deletion have a set record. Read again after an edit
/// that is not a mere name, so that many renames do not read the sets of every
/// such element each time.
#[derive(Default)]
pub(crate) struct DeletionOwners {
    shape: u64,
    read: HashSet<u32>,
    by_record: HashMap<u32, Vec<u32>>,
}

impl Overlay {
    pub(crate) fn is_detached(&self, entity: u32, set: u32) -> bool {
        self.detached.iter().any(|d| d.entity == entity && d.set == set)
    }

    /// `deletionOwners`: the elements with a deletion that have the set `record`.
    fn deletion_owners(&mut self, base: &mut BaseSets<'_, '_>, record: u32) -> Vec<u32> {
        let mut owners = std::mem::take(&mut self.deletion_owners);
        if owners.shape != self.shape_revision {
            owners = DeletionOwners { shape: self.shape_revision, ..DeletionOwners::default() };
        }
        let mut entities: Vec<u32> = self.deleted_psets.iter().chain(&self.deleted_qsets).map(|(e, _)| *e).collect();
        entities.sort_unstable();
        entities.dedup();
        for entity in entities {
            if !owners.read.insert(entity) {
                continue;
            }
            for quantity in [false, true] {
                for set in base.set_records(self, entity, quantity) {
                    let ids = owners.by_record.entry(set.id).or_default();
                    if !ids.contains(&entity) {
                        ids.push(entity);
                    }
                }
            }
        }
        let found = owners.by_record.get(&record).cloned().unwrap_or_default();
        self.deletion_owners = owners;
        found
    }

    /// `renameBesideDeletions`: runs `edit`, which may give the record another name.
    pub(crate) fn rename(&mut self, base: &mut BaseSets<'_, '_>, record: u32, edit: impl FnOnce(&mut Self)) {
        if self.deleted_psets.is_empty() && self.deleted_qsets.is_empty() {
            return edit(self);
        }
        let mut concerned = Vec::new();
        for entity in self.deletion_owners(base, record) {
            for quantity in [false, true] {
                let sets = base.set_records(self, entity, quantity);
                if let Some(before) = sets.iter().find(|s| s.id == record).map(|s| s.name.clone()) {
                    concerned.push((entity, quantity, sets, before));
                }
            }
        }
        edit(self);
        for (entity, quantity, sets, before) in concerned {
            let after = base.set_records(self, entity, quantity).into_iter().find(|s| s.id == record).map(|s| s.name);
            if after.as_ref() == Some(&before) {
                continue;
            }
            for name in std::iter::once(before).chain(after) {
                self.follow_records(entity, quantity, &name, &sets);
            }
        }
    }

    /// `followRecords`: turns the deletion of `name` into detachments of the `sets` that had it.
    fn follow_records(&mut self, entity: u32, quantity: bool, name: &str, sets: &[SetRecord]) {
        let key = (entity, name.to_string());
        let deletions = if quantity { &mut self.deleted_qsets } else { &mut self.deleted_psets };
        let hidden = || sets.iter().filter(|s| s.name == name);
        // A record without a GlobalId cannot be detached, so the deletion stays with the name.
        if !deletions.contains(&key) || hidden().any(|s| !s.identified) {
            return;
        }
        deletions.remove(&key);
        for set in hidden() {
            let row = Detached { entity, set: set.id, quantity };
            if !self.detached.contains(&row) {
                self.detached.push(row);
            }
        }
        // The deletion also stands on every member name, where it would hide those of the set that takes the name.
        let keys = if quantity { &self.quant_keys } else { &self.prop_keys };
        let members: Vec<String> = keys.get(&entity).into_iter().flatten().filter(|(set, _)| set == name).map(|(_, m)| m.clone()).collect();
        for member in members {
            let member_key = (entity, name.to_string(), member);
            if quantity && self.quants.get(&member_key).is_some_and(|m| m.op == Op::Delete) {
                self.drop_quant(entity, name, &member_key.2);
            } else if !quantity && self.props.get(&member_key).is_some_and(|m| m.op == Op::Delete) {
                self.drop_prop(entity, name, &member_key.2);
            }
        }
    }
}

/// The quantity sets a type owns that are deleted by name (`collectTypeQuantitySources`):
/// the collection of quantity sets reaches those of a relation only.
fn deleted_type_quantity_sets(pass: &Pass<'_, '_>) -> Result<Vec<Detached>, Unwritable> {
    let mut rows = Vec::new();
    let mut types: Vec<u32> = pass.overlay.deleted_qsets.iter().map(|(entity, _)| *entity).collect();
    types.sort_unstable();
    types.dedup();
    for entity in types.into_iter().filter(|&id| !pass.is_deleted(id) && pass.type_of(id).is_some_and(|t| is_type_class(&t))) {
        for set in type_owned_ids(pass, entity)? {
            let name = if pass.type_of(set).is_some_and(|t| t == "IFCELEMENTQUANTITY") { current_name(pass, set, element_quantity_name) } else { None };
            if name.is_some_and(|name| pass.overlay.deleted_qsets.contains(&(entity, name))) {
                rows.push(Detached { entity, set, quantity: true });
            }
        }
    }
    Ok(rows)
}

/// `collectDetachedSets`: takes each detached set off its element, and gives the relations that are left.
pub(crate) fn collect_detached(
    pass: &mut Pass<'_, '_>,
    rels: &RelsByEntity,
    detachments: &mut SharedSetDetachments,
) -> Result<Option<RelsByEntity>, Unwritable> {
    let mut rows = pass.overlay.detached.clone();
    rows.extend(deleted_type_quantity_sets(pass)?);
    if rows.is_empty() {
        return Ok(None);
    }
    let mut attached = rels.clone();
    for Detached { entity, set, quantity } in rows {
        if pass.is_deleted(entity) || pass.is_deleted(set) {
            continue;
        }
        let kind = if quantity { Kind::QuantitySet } else { Kind::PropertySet };
        let mut changed = false;
        if let Some(own) = attached.get_mut(&entity) {
            own.retain(|&(rel, id)| {
                if id == set {
                    detachments.detach(rel, set, entity);
                    changed = true;
                }
                id != set
            });
        }
        if changed {
            pass.ledger.record_withheld(entity, kind);
        }
        if pass.type_of(entity).is_some_and(|t| is_type_class(&t)) {
            let ids = match pass.type_owned_ids.get(&entity) {
                Some(ids) => ids.clone(),
                None => type_owned_ids(pass, entity)?,
            };
            if ids.contains(&set) {
                detachments.withhold_type_owned(set, entity);
                pass.type_owned_ids.insert(entity, ids.into_iter().filter(|id| *id != set).collect());
                if !pass.type_owned_names.iter().any(|(e, _)| *e == entity) {
                    pass.type_owned_names.push((entity, Vec::new()));
                }
                pass.rewritten.insert(entity);
                // The rewritten line of the type counts as a change of its property sets only.
                if quantity {
                    pass.ledger.record_withheld(entity, kind);
                }
                changed = true;
            }
        }
        if changed && !pass.is_overlay_created(entity) && pass.has_emittable_host_bytes(entity) {
            pass.ledger.nominate(entity, kind);
        }
    }
    Ok(Some(attached))
}

/// `retainDetachedReferences`: a detached set may still be named outside
/// ownership, e.g. by `IfcRelDefinesByTemplate`; it stays then, with its members.
/// Sets withheld by name only are looked for in the relations, as every edited
/// export has some.
pub(crate) fn retain_detached_references(pass: &mut Pass<'_, '_>) {
    if pass.skip.is_empty() {
        return;
    }
    let selective = !pass.overlay.detached.is_empty();
    let is_seed = |id: u32| {
        selective || pass.type_of(id).is_some_and(|ty| ty.starts_with("IFCREL") && ty != "IFCRELDEFINESBYPROPERTIES")
    };
    let mut pending: Vec<u32> = pass
        .src
        .order
        .iter()
        .copied()
        .chain(pass.overlay.new_entities.iter().map(|e| e.express_id))
        // The source HasPropertySets still lists the removed ids.
        .filter(|id| !pass.skip.contains(id) && !pass.is_omitted(*id) && !pass.type_owned_ids.contains_key(id))
        .filter(|id| is_seed(*id))
        .collect();
    while let Some(id) = pending.pop() {
        let Ok(Some(line)) = current_line(pass, id) else { continue };
        let named: Vec<u32> = crate::step_text::ref_spans(line.as_bytes()).filter_map(|span| span.id).filter(|r| *r != id)
            .filter(|r| pass.skip.contains(r) && pass.type_of(*r).is_none_or(|ty| ty != "IFCRELDEFINESBYPROPERTIES")).collect();
        pending.extend(named.into_iter().filter(|r| pass.skip.remove(r)));
    }
}

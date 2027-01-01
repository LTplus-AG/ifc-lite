// SPDX-License-Identifier: MPL-2.0
//! The source records an edited quantity set of an element is written from
//! (`step-quantity-set-sources.ts`, `step-renamed-quantity-sets.ts`).
//!
//! The rows of the base are flat numbers, so a set written from them alone
//! loses what a number cannot say: the record of every quantity nobody
//! touched, and whole `IfcPhysicalComplexQuantity` groups (#15056). Each
//! regenerated set is therefore tied to the ONE source set it replaces, by
//! record id, and names that set's own members except the ones the log
//! changed. A set the log renamed is one set, under its new name (#14842).

use std::collections::HashSet;

use super::base::{BaseSets, QSet, Quantity};
use super::cow::{attribute_edit, SharedSetDetachments};
use super::effective::qsets_for;
use super::extract::{extract_entity, is_unrepresentable_numeric};
use super::generate::quantity_entity;
use super::jsval::JsVal;
use super::ledger::Kind;
use super::lines::read_slots;
use super::live_members::{current_line, current_name, set_member_ids};
use super::overlay::{Op, Overlay, QuantMut};
use super::pass::Pass;
use super::quantity_values::{refused_quantity_edit, writable_quantity_sets};
use super::readers::{element_quantity_name, has_empty_source_members, property_ids_in_set};
use super::values::Unwritable;

#[path = "quantity_order.rs"]
mod order;
use order::{claimant, pair, renamed_claimant};

/// `IfcPhysicalQuantity.Name`, `IfcPhysicalSimpleQuantity.Unit`, and the value of every simple quantity.
const NAME_SLOT: usize = 0;
const UNIT_SLOT: usize = 2;
const VALUE_SLOT: usize = 3;

/// One member of a regenerated set: a source record that stays (`id`), a row
/// to write, or a record with the row that stands in when it is not written.
pub(crate) struct QuantityMember {
    pub(crate) id: Option<u32>,
    pub(crate) row: Option<Quantity>,
}

/// A quantity set to write, and the source set and relations it replaces.
pub(crate) struct QuantityCopy {
    pub(crate) name: String,
    /// Its Description and MethodOfMeasurement, as the source has them.
    pub(crate) text: Option<String>,
    pub(crate) members: Vec<QuantityMember>,
    pub(crate) preserve_empty_source: bool,
    pub(crate) replaces: Option<(u32, Vec<u32>)>,
    /// Source set id for preserving edited quantities' `Unit` (`None` when recreated over a deleted set).
    pub(crate) source_units_set: Option<u32>,
    /// Original file name when the source set was renamed in the session.
    pub(crate) source_file_name: Option<String>,
    /// Source relation and whether to emit before its first surviving set (#15056).
    pub(crate) anchor_rel: Option<(u32, bool)>,
}

struct SourceSet {
    id: u32,
    rels: Vec<u32>,
    /// Its name in the file, which the rows of the base carry, and its name now.
    file_name: String,
    name: String,
    /// What its quantities are called now.
    members: Vec<String>,
    /// The base gives it, under another name than it has now.
    renamed: bool,
    deleted: bool,
    empty: bool,
}

/// `sourceSetsOf`: the quantity sets of the file the element reaches, one entry per record.
fn source_sets(pass: &Pass<'_, '_>, entity: u32, rels: &[(u32, u32)], sets: &[QSet]) -> Vec<SourceSet> {
    let mut found: Vec<SourceSet> = Vec::new();
    for &(rel, id) in rels {
        if let Some(known) = found.iter_mut().find(|s| s.id == id) {
            known.rels.push(rel);
            continue;
        }
        let Some(line) = pass.src.line(id) else { continue };
        let file_name = element_quantity_name(&line).unwrap_or_default();
        let name = current_name(pass, id, element_quantity_name).filter(|n| !n.is_empty());
        let record_deleted = name.is_none() && pass.overlay.is_qset_deleted(entity, "", Some(id));
        if name.is_none() && !record_deleted { continue; }
        let name = name.unwrap_or_default();
        let renamed = !name.is_empty() && name != file_name && sets.iter().any(|s| s.source == Some(id));
        // An edit that cannot be written is refused where it is written.
        let ids = if renamed { set_member_ids(pass, id).unwrap_or_default() } else { Vec::new() };
        let members = ids.iter().map(|&m| name_of(current_record(pass, m).as_ref()).to_string()).collect();
        let slot = ifc_lite_core::slot::IfcElementQuantity::QUANTITIES.index();
        let empty = has_empty_source_members(&line, "IFCELEMENTQUANTITY", slot) && attribute_edit(pass, id, slot, "Quantities").is_none();
        found.push(SourceSet { id, rels: vec![rel], file_name, name, members, renamed, deleted: false, empty });
    }
    found
}

/// `withCurrentSetNames`: the base reads the file, so a renamed set still has
/// its old name there and the edits under the new name stand in a second set.
fn bring_together(pass: &Pass<'_, '_>, entity: u32, base: &[QSet], sources: &[SourceSet], sets: &mut Vec<QSet>, names: &mut Vec<String>) {
    let member_edits = pass.overlay.quant_keys.get(&entity).map(Vec::as_slice).unwrap_or(&[]);
    for source in sources.iter().filter(|s| s.name != s.file_name) {
        let Some(at) = sets.iter().position(|s| s.source == Some(source.id)) else { continue };
        // The base gives the edits under the new name to a live set that has it in the file.
        let namesake = sources.iter().any(|s| {
            s.file_name == source.name && !pass.overlay.is_qset_deleted(entity, &s.file_name, Some(s.id))
        });
        if !namesake && pass.overlay.is_qset_deleted(entity, &source.name, Some(source.id)) {
            sets.remove(at);
            continue;
        }
        let deleted = |q: &Quantity| {
            let owned = |s: &QSet| {
                s.name == source.name
                    && !pass.overlay.is_qset_deleted(entity, &s.name, s.source)
                    && s.quantities.iter().any(|x| x.name == q.name)
            };
            !base.iter().any(owned)
                && renamed_claimant(&pass.overlay, entity, sources, &source.name, &q.name) == Some(source.id)
                && pass.overlay.quants.get(&(entity, source.name.clone(), q.name.clone())).is_some_and(|m| m.op == Op::Delete)
        };
        sets[at].name.clone_from(&source.name);
        sets[at].quantities.retain(|q| !deleted(q));
        if let Some(edits) = sets.iter().position(|s| !namesake && s.source.is_none() && s.name == source.name) {
            let last = sources.iter().rfind(|s| s.renamed && s.name == source.name).is_some_and(|s| s.id == source.id);
            let edits = if last { sets.remove(edits) } else { sets[edits].clone() };
            let rows = &mut sets.iter_mut().find(|s| s.source == Some(source.id)).expect("found above").quantities;
            for q in edits.quantities.into_iter().filter(|q| renamed_claimant(&pass.overlay, entity, sources, &source.name, &q.name) == Some(source.id)) {
                match rows.iter_mut().find(|r| r.name == q.name) {
                    Some(row) => *row = q,
                    None => rows.push(q),
                }
            }
        }
        // Only member edits follow the rename. Deleting a namesake also touches the old name (#15076).
        if !names.contains(&source.name) && member_edits.iter().any(|(name, _)| name == &source.file_name) {
            names.push(source.name.clone());
        }
    }
}

/// `quantityRecord`: class and attributes of a simple quantity.
fn quantity_record(line: Option<&str>) -> Option<(String, Vec<JsVal>)> {
    let (_, ty, attrs) = extract_entity(line?)?;
    (ty != "IFCPHYSICALCOMPLEXQUANTITY").then_some((ty, attrs))
}

fn current_record(pass: &Pass<'_, '_>, id: u32) -> Option<(String, Vec<JsVal>)> {
    current_line(pass, id).ok().flatten().and_then(|line| quantity_record(Some(&line)))
}

fn name_of(record: Option<&(String, Vec<JsVal>)>) -> &str {
    record.and_then(|(_, attrs)| attrs.get(NAME_SLOT)?.as_str()).unwrap_or("")
}

/// `valueOf`: the number the base gives for the record, 0 where there is
/// none, `None` for one it cannot use.
fn value_of(record: Option<&(String, Vec<JsVal>)>) -> Option<f64> {
    let value = record?.1.get(VALUE_SLOT);
    if value.is_some_and(is_unrepresentable_numeric) {
        return None;
    }
    Some(value.and_then(JsVal::as_num).unwrap_or(0.0))
}

/// The rows of a set that no member has taken yet, in order.
type Rows<'q> = Vec<Option<&'q Quantity>>;

fn peek<'q>(rows: &Rows<'q>, name: &str) -> Option<&'q Quantity> {
    rows.iter().flatten().copied().find(|q| q.name == name)
}

fn take<'q>(rows: &mut Rows<'q>, name: &str) -> Option<&'q Quantity> {
    rows.iter_mut().find(|r| r.is_some_and(|q| q.name == name)).and_then(Option::take)
}

/// `membersOf`: the members of `set` as its source has them, with the log's
/// changes, and whether there are any.
fn members_of(
    pass: &Pass<'_, '_>,
    entity: u32,
    base: &[QSet],
    sources: &[SourceSet],
    set: &QSet,
    source: &SourceSet,
) -> Result<(Vec<QuantityMember>, bool), Unwritable> {
    let mut rows: Rows<'_> = set.quantities.iter().map(Some).collect();
    // An edit made before the rename stands under the old name (#14842).
    let edit_of = |quantity: &str| -> Option<&QuantMut> {
        [&set.name, &source.file_name]
            .into_iter()
            .filter(|name| claimant(&pass.overlay, entity, base, sources, name, quantity).is_none_or(|id| id == source.id))
            .find_map(|name| pass.overlay.quants.get(&(entity, name.clone(), quantity.to_string())))
            // A refused value must not replace the native record just because the edit named a unit.
            .filter(|m| !refused_quantity_edit(m, set.quantities.iter().find(|q| q.name == quantity)))
    };
    let in_file_set = pass.src.line(source.id).map(|line| property_ids_in_set(&line)).unwrap_or_default();
    let ids = set_member_ids(pass, source.id)?;
    let names: HashSet<String> = ids.iter().map(|&id| name_of(current_record(pass, id).as_ref()).to_string()).collect();
    let mut members = Vec::new();
    let mut changed = false;
    for &id in &ids {
        let record = current_record(pass, id);
        let name = name_of(record.as_ref());
        let Some((ty, _)) = record.as_ref().filter(|_| !name.is_empty()) else {
            members.push(QuantityMember { id: Some(id), row: None });
            continue;
        };
        // The base has the name and value of the file also for a member whose record the log edited.
        let in_file = quantity_record(pass.src.line(id).as_deref());
        let value = value_of(record.as_ref());
        // It has no row for a member the log put into the set; one of that name is about a member taken out.
        let added = !in_file_set.contains(&id) && edit_of(name).is_none();
        let own = if added && peek(&rows, name).map(|q| q.value) != value { None } else { take(&mut rows, name) };
        // The row under its old name is this member's too, unless another one has that name now.
        let old_name = name_of(in_file.as_ref());
        let stale = if added || (own.is_some() && names.contains(old_name)) { None } else { take(&mut rows, old_name) };
        let row = own.or(stale);
        if pass.is_deleted(id) {
            changed = true;
            continue;
        }
        let Some(row) = row else {
            // A value the base cannot use never gets a row, and is still the file's. Any other one is gone from the set.
            if (value.is_some() && !added) || edit_of(name).is_some_and(|m| m.op == Op::Delete) {
                changed = true;
            } else {
                members.push(QuantityMember { id: Some(id), row: None });
            }
            continue;
        };
        let numeric = record.as_ref().and_then(|(_, attrs)| attrs.get(VALUE_SLOT)).and_then(JsVal::as_num);
        let unit_deleted = record
            .as_ref()
            .and_then(|(_, attrs)| attrs.get(UNIT_SLOT))
            .and_then(JsVal::as_num)
            .filter(|&n| n.is_finite() && n >= 1.0 && n.fract() == 0.0 && n <= u32::MAX as f64)
            .is_some_and(|n| pass.is_deleted(n as u32));
        let untouched = !unit_deleted
            && match edit_of(&row.name) {
                Some(edit) => edit.unit.is_none() && !edit.unit_removed && ty == quantity_entity(row.ty) && value.is_some() && numeric == Some(row.value),
                None => value == Some(row.value) || value_of(in_file.as_ref()) == Some(row.value),
            };
        changed |= !untouched;
        members.push(QuantityMember { id: untouched.then_some(id), row: Some(row.clone()) });
    }
    // The base also still has the rows of members the log took out of the set.
    for &id in in_file_set.iter().filter(|id| !ids.contains(id)) {
        let record = quantity_record(pass.src.line(id).as_deref());
        let name = name_of(record.as_ref());
        if !name.is_empty() && edit_of(name).is_none() {
            take(&mut rows, name);
        }
    }
    for row in rows.into_iter().flatten() {
        changed = true;
        members.push(QuantityMember { id: None, row: Some(row.clone()) });
    }
    Ok((members, changed))
}

/// `sourceSetText`: the raw Description and MethodOfMeasurement of a set, session edits included.
fn set_text(pass: &Pass<'_, '_>, id: u32) -> Result<Option<String>, Unwritable> {
    let slots = current_line(pass, id)?.and_then(|line| read_slots(&line)).map(|(_, slots)| slots);
    let slot = |slots: &[String], at: usize| slots.get(at).cloned().unwrap_or_else(|| "$".to_string());
    Ok(slots.map(|s| format!("{},{}", slot(&s, 3), slot(&s, 4))))
}

fn rows_alone(set: &QSet) -> Vec<QuantityMember> {
    set.quantities.iter().map(|q| QuantityMember { id: None, row: Some(q.clone()) }).collect()
}

/// `collectElementQuantitySets`: what is written for the quantity sets
/// `names` of `entity`, which leaves every source set that is replaced or deleted.
pub(crate) fn collect_quantity_sets(
    pass: &mut Pass<'_, '_>,
    base: &mut BaseSets<'_, '_>,
    entity: u32,
    mut names: Vec<String>,
    rels: &[(u32, u32)],
    detachments: &mut SharedSetDetachments,
) -> Result<Vec<QuantityCopy>, Unwritable> {
    let mut in_file = base.attached_qsets(entity, rels);
    let created = pass.overlay.new_qsets.get(&entity).into_iter().flatten();
    let present: HashSet<_> = in_file.iter().chain(created).map(|s| s.name.as_str()).collect();
    let mut missing = HashSet::new();
    for (set, name) in pass.overlay.quant_keys.get(&entity).into_iter().flatten() {
        if present.contains(set.as_str()) {
            continue;
        }
        let key = (entity, set.clone(), name.clone());
        if pass.overlay.quants.get(&key).is_some_and(|edit| edit.op == Op::Set) {
            missing.insert(set.as_str());
        }
    }
    if !missing.is_empty() { in_file.extend(base.qsets(entity).into_iter().filter(|s| missing.contains(s.name.as_str()))); }
    for set in in_file.iter_mut().filter(|s| s.source.is_some_and(|id| pass.overlay.migrated_qsets.contains(&(entity, id)))) {
        if let Some(name) = set.source.and_then(|id| current_name(pass, id, element_quantity_name)).filter(|n| !n.is_empty()) { set.name = name; }
    }
    let mut sets = qsets_for(&pass.overlay, &in_file, entity);
    let mut sources = source_sets(pass, entity, rels, &sets);
    bring_together(pass, entity, &in_file, &sources, &mut sets, &mut names);
    let current: HashSet<String> = sources.iter().map(|s| s.name.clone()).collect();
    let is_deleted = |name: &str, id: u32| pass.overlay.is_qset_deleted(entity, name, Some(id));
    for source in &mut sources {
        // `quantitySetDeleted`: a deletion under the old name holds while the element does not have the
        // set again, unless the deletion came after the rename and another set has the old name.
        let given = sets.iter().any(|s| s.source == Some(source.id));
        source.deleted = if source.name.is_empty() {
            is_deleted("", source.id)
        } else if source.name == source.file_name {
            is_deleted(&source.name, source.id)
        } else {
            let before = pass.overlay.deleted_before_rename.contains(&(entity, source.id));
            (is_deleted(&source.name, source.id) && !given)
                || (is_deleted(&source.file_name, source.id) && (before || (!given && !current.contains(&source.file_name))))
        };
    }
    sets.retain(|s| names.contains(&s.name));
    // Checked under the names the sets have now, so that each has its rows of the file (#14820).
    let (sets, refusals) = writable_quantity_sets(pass, base, entity, &in_file, sets);
    pass.warnings.extend(refusals);
    let pairs = pair(&sets, &sources);

    // A set of an element that is not written has nothing to refuse.
    let written = pass.will_be_emitted(entity);
    let text_of = |id: u32| set_text(pass, id).or_else(|error| if written { Err(error) } else { Ok(None) });
    let mut copies = Vec::new();
    let mut copy_sources: Vec<Option<usize>> = Vec::new();
    let mut replaced: HashSet<usize> = (0..sources.len()).filter(|&s| sources[s].deleted).collect();
    for (set, paired) in sets.iter().zip(&pairs) {
        let same_name = (0..sources.len()).filter(|&s| sources[s].name == set.name);
        let Some(at) = *paired else {
            // Nothing says which source this one replaces, so they all go.
            // Only a text they share stays.
            let unpaired: Vec<usize> = same_name.filter(|s| !pairs.contains(&Some(*s))).collect();
            if set.quantities.is_empty() && unpaired.iter().all(|&s| sources[s].empty) { continue; }
            let populated = sources.iter().any(|source| source.name == set.name && !source.empty);
            let unpaired: Vec<_> = unpaired.into_iter().filter(|&s| !populated || !sources[s].empty).collect();
            let mut texts = unpaired.iter().map(|&s| text_of(sources[s].id)).collect::<Result<Vec<_>, _>>()?;
            texts.dedup();
            let text = if texts.len() == 1 { texts.remove(0) } else { None };
            replaced.extend(unpaired);
            copies.push(QuantityCopy {
                name: set.name.clone(), text, members: rows_alone(set), preserve_empty_source: false,
                replaces: None, source_units_set: None, source_file_name: None, anchor_rel: None,
            });
            copy_sources.push(None);
            continue;
        };
        let source = &sources[at];
        if source.empty && !source.deleted && set.quantities.is_empty() { continue; }
        // A set created anew under the name of a deleted one owes the old one no member.
        let plan = if source.deleted {
            None
        } else {
            match members_of(pass, entity, &in_file, &sources, set, source) {
                Ok(plan) => Some(plan),
                Err(error) if written => return Err(error),
                Err(_) => None,
            }
        };
        if plan.as_ref().is_some_and(|(_, changed)| !changed) && same_name.count() > 1 && !order::sandwiched(&sources, at, &replaced) {
            continue;
        }
        replaced.insert(at);
        let members = plan.map_or_else(|| rows_alone(set), |(members, _)| members);
        let text = text_of(source.id)?;
        copies.push(QuantityCopy {
            name: set.name.clone(), text, members, preserve_empty_source: false,
            replaces: Some((source.id, source.rels.clone())),
            source_units_set: (!source.deleted).then_some(source.id),
            source_file_name: (!source.deleted && source.file_name != set.name).then(|| source.file_name.clone()),
            anchor_rel: None,
        });
        copy_sources.push(Some(at));
    }
    order::place_copies(&sources, &mut replaced, &mut copies, copy_sources, text_of)?;
    for (_, source) in sources.iter().enumerate().filter(|(s, _)| replaced.contains(s)) {
        for &rel in &source.rels {
            detachments.detach(rel, source.id, entity);
        }
        pass.ledger.record_withheld(entity, Kind::QuantitySet);
    }
    Ok(copies)
}

/// `retainQuantityMembers`: a replaced set is withheld with all of its
/// members, so the ones its copy names are written after all.
pub(crate) fn retain_quantity_members(pass: &mut Pass<'_, '_>, copies: &[QuantityCopy]) {
    for id in copies.iter().flat_map(|copy| &copy.members).filter_map(|m| m.id) {
        pass.skip.remove(&id);
    }
}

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
use super::collect::is_type_class;
use super::cow::{attribute_edit, SharedSetDetachments};
use super::effective::qsets_for;
use super::extract::{extract_entity, is_unrepresentable_numeric};
use super::generate::quantity_entity;
use super::jsval::JsVal;
use super::ledger::Kind;
use super::lines::read_slots;
use super::live_members::{current_line, current_name, set_member_ids};
use super::overlay::{Op, QuantMut};
use super::pass::Pass;
use super::readers::{element_quantity_name, has_empty_source_members, property_ids_in_set};
use super::values::Unwritable;

#[path = "quantity_order.rs"]
mod order;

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
fn source_sets(pass: &Pass<'_, '_>, rels: &[(u32, u32)], sets: &[QSet]) -> Vec<SourceSet> {
    let mut found: Vec<SourceSet> = Vec::new();
    for &(rel, id) in rels {
        if let Some(known) = found.iter_mut().find(|s| s.id == id) {
            known.rels.push(rel);
            continue;
        }
        let Some(line) = pass.src.line(id) else { continue };
        let file_name = element_quantity_name(&line).unwrap_or_default();
        let Some(name) = current_name(pass, id, element_quantity_name).filter(|n| !n.is_empty()) else { continue };
        let renamed = name != file_name && sets.iter().any(|s| s.source == Some(id));
        // An edit that cannot be written is refused where it is written.
        let ids = if renamed { set_member_ids(pass, id).unwrap_or_default() } else { Vec::new() };
        let members = ids.iter().map(|&m| name_of(current_record(pass, m).as_ref()).to_string()).collect();
        let slot = ifc_lite_core::slot::IfcElementQuantity::QUANTITIES.index();
        let empty = has_empty_source_members(&line, "IFCELEMENTQUANTITY", slot) && attribute_edit(pass, id, slot, "Quantities").is_none();
        found.push(SourceSet { id, rels: vec![rel], file_name, name, members, renamed, deleted: false, empty });
    }
    found
}

/// Which of the sets the log gave `name` an edit under it is about, where no set of
/// the file claims it: the first one with the quantity, or else the first one.
fn renamed_claimant(sources: &[SourceSet], name: &str, quantity: &str) -> Option<u32> {
    let mut named = sources.iter().filter(|s| s.renamed && s.name == name);
    let first = named.clone().next()?;
    Some(named.find(|s| s.members.iter().any(|m| m == quantity)).unwrap_or(first).id)
}

/// The set an edit under `name` is about: the base has file names,
/// and gives a member to the first set of that name that has it.
fn claimant(base: &[QSet], sources: &[SourceSet], name: &str, quantity: &str) -> Option<u32> {
    let mut named = base.iter().filter(|s| s.name == name);
    let Some(first) = named.clone().next() else { return renamed_claimant(sources, name, quantity) };
    named.find(|s| s.quantities.iter().any(|q| q.name == quantity)).unwrap_or(first).source
}

/// `withCurrentSetNames`: the base reads the file, so a renamed set still has
/// its old name there and the edits under the new name stand in a second set.
fn bring_together(pass: &Pass<'_, '_>, entity: u32, base: &[QSet], sources: &[SourceSet], sets: &mut Vec<QSet>, names: &mut Vec<String>) {
    for source in sources.iter().filter(|s| s.name != s.file_name) {
        let Some(at) = sets.iter().position(|s| s.source == Some(source.id)) else { continue };
        // The base gives the edits under the new name to a set that has it in the file.
        let namesake = sources.iter().any(|s| s.file_name == source.name);
        if !namesake && pass.overlay.deleted_qsets.contains(&(entity, source.name.clone())) {
            sets.remove(at);
            continue;
        }
        let deleted = |q: &Quantity| {
            let owned = |s: &QSet| s.name == source.name && s.quantities.iter().any(|x| x.name == q.name);
            !base.iter().any(owned)
                && renamed_claimant(sources, &source.name, &q.name) == Some(source.id)
                && pass.overlay.quants.get(&(entity, source.name.clone(), q.name.clone())).is_some_and(|m| m.op == Op::Delete)
        };
        sets[at].name.clone_from(&source.name);
        sets[at].quantities.retain(|q| !deleted(q));
        if let Some(edits) = sets.iter().position(|s| !namesake && s.source.is_none() && s.name == source.name) {
            let last = sources.iter().rfind(|s| s.renamed && s.name == source.name).is_some_and(|s| s.id == source.id);
            let edits = if last { sets.remove(edits) } else { sets[edits].clone() };
            let rows = &mut sets.iter_mut().find(|s| s.source == Some(source.id)).expect("found above").quantities;
            for q in edits.quantities.into_iter().filter(|q| renamed_claimant(sources, &source.name, &q.name) == Some(source.id)) {
                match rows.iter_mut().find(|r| r.name == q.name) {
                    Some(row) => *row = q,
                    None => rows.push(q),
                }
            }
        }
        if names.contains(&source.file_name) && !names.contains(&source.name) {
            names.push(source.name.clone());
        }
    }
}

/// `pairSources`: the source of each set, by its record, and by name where
/// that leaves one set and one source of the name.
fn pair(sets: &[QSet], sources: &[SourceSet]) -> Vec<Option<usize>> {
    let mut pairs: Vec<Option<usize>> =
        sets.iter().map(|set| sources.iter().position(|s| set.source == Some(s.id) && s.name == set.name)).collect();
    for (at, set) in sets.iter().enumerate() {
        if pairs[at].is_some() || sets.iter().zip(&pairs).filter(|(other, paired)| paired.is_none() && other.name == set.name).count() > 1 {
            continue;
        }
        let mut free = (0..sources.len()).filter(|&s| sources[s].name == set.name && !pairs.contains(&Some(s)));
        if let (Some(only), None) = (free.next(), free.next()) {
            pairs[at] = Some(only);
        }
    }
    pairs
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
            .filter(|name| claimant(base, sources, name, quantity).is_none_or(|id| id == source.id))
            .find_map(|name| pass.overlay.quants.get(&(entity, name.clone(), quantity.to_string())))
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
                Some(edit) => !edit.names_unit && ty == quantity_entity(row.ty) && value.is_some() && numeric == Some(row.value),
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
    if !missing.is_empty() {
        // Recover the replay rows for writes that lost their last link (#15532).
        in_file.extend(base.qsets(entity).into_iter().filter(|s| missing.contains(s.name.as_str())));
    }
    let mut sets = qsets_for(&pass.overlay, &in_file, entity);
    let mut sources = source_sets(pass, rels, &sets);
    bring_together(pass, entity, &in_file, &sources, &mut sets, &mut names);
    let current: HashSet<String> = sources.iter().map(|s| s.name.clone()).collect();
    let is_deleted = |name: &str| pass.overlay.deleted_qsets.contains(&(entity, name.to_string()));
    for source in &mut sources {
        // `quantitySetDeleted`: a deletion under the old name holds while the element does not have the
        // set again, unless the deletion came after the rename and another set has the old name.
        let given = sets.iter().any(|s| s.source == Some(source.id));
        source.deleted = if source.name == source.file_name {
            is_deleted(&source.name)
        } else {
            let before = pass.overlay.deleted_before_rename.contains(&(entity, source.id));
            (is_deleted(&source.name) && !given)
                || (is_deleted(&source.file_name) && (before || (!given && !current.contains(&source.file_name))))
        };
    }
    sets.retain(|s| names.contains(&s.name));
    // TypeScript refuses an active edit that reaches a type object's related
    // quantity set, so nothing of the source is kept for one here either.
    let typed = pass.type_of(entity).is_some_and(|t| is_type_class(&t));
    let pairs = if typed { vec![None; sets.len()] } else { pair(&sets, &sources) };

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
            let mut texts = unpaired.iter().filter(|_| !typed).map(|&s| text_of(sources[s].id)).collect::<Result<Vec<_>, _>>()?;
            texts.dedup();
            let text = if texts.len() == 1 { texts.remove(0) } else { None };
            replaced.extend(unpaired);
            copies.push(QuantityCopy { name: set.name.clone(), text, members: rows_alone(set), replaces: None, anchor_rel: None, preserve_empty_source: false });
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
        copies.push(QuantityCopy { name: set.name.clone(), text, members, replaces: Some((source.id, source.rels.clone())), anchor_rel: None, preserve_empty_source: false });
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
pub(crate) fn retain_quantity_members(pass: &mut Pass<'_, '_>, sets: &[(u32, Vec<QuantityCopy>)]) {
    for id in sets.iter().flat_map(|(_, copies)| copies).flat_map(|copy| &copy.members).filter_map(|m| m.id) {
        pass.skip.remove(&id);
    }
}

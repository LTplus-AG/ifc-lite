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
use super::cow::SharedSetDetachments;
use super::effective::qsets_for;
use super::extract::{extract_entity, is_unrepresentable_numeric};
use super::generate::quantity_entity;
use super::jsval::JsVal;
use super::ledger::Kind;
use super::lines::read_slots;
use super::live_members::{current_line, current_name, set_member_ids};
use super::overlay::{Op, QuantMut};
use super::pass::Pass;
use super::readers::element_quantity_name;
use super::values::Unwritable;

/// `IfcPhysicalQuantity.Name`, and the value of every simple quantity.
const NAME_SLOT: usize = 0;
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
    pub(crate) replaces: Option<(u32, Vec<u32>)>,
}

struct SourceSet {
    id: u32,
    rels: Vec<u32>,
    /// Its name in the file, which the rows of the base carry, and its name now.
    file_name: String,
    name: String,
    deleted: bool,
}

/// `sourceSetsOf`: the quantity sets of the file the element reaches, one entry per record.
fn source_sets(pass: &Pass<'_, '_>, rels: &[(u32, u32)]) -> Vec<SourceSet> {
    let mut found: Vec<SourceSet> = Vec::new();
    for &(rel, id) in rels {
        if let Some(known) = found.iter_mut().find(|s| s.id == id) {
            known.rels.push(rel);
            continue;
        }
        let Some(file_name) = pass.src.line(id).map(|l| element_quantity_name(&l).unwrap_or_default()) else { continue };
        let Some(name) = current_name(pass, id, element_quantity_name).filter(|n| !n.is_empty()) else { continue };
        found.push(SourceSet { id, rels: vec![rel], file_name, name, deleted: false });
    }
    found
}

/// `withCurrentSetNames`: the base reads the file, so a renamed set still has
/// its old name there and the edits under the new name stand in a second set.
fn bring_together(pass: &Pass<'_, '_>, entity: u32, sources: &[SourceSet], sets: &mut Vec<QSet>, names: &mut Vec<String>) {
    for source in sources.iter().filter(|s| s.name != s.file_name) {
        let Some(at) = sets.iter().position(|s| s.source == Some(source.id)) else { continue };
        if pass.overlay.deleted_qsets.contains(&(entity, source.name.clone())) {
            sets.remove(at);
            continue;
        }
        let deleted = |q: &Quantity| {
            pass.overlay.quants.get(&(entity, source.name.clone(), q.name.clone())).is_some_and(|m| m.op == Op::Delete)
        };
        sets[at].name.clone_from(&source.name);
        sets[at].quantities.retain(|q| !deleted(q));
        if let Some(edits) = sets.iter().position(|s| s.source.is_none() && s.name == source.name) {
            let edits = sets.remove(edits);
            let rows = &mut sets.iter_mut().find(|s| s.source == Some(source.id)).expect("found above").quantities;
            for q in edits.quantities {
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

/// `membersOf`: the members of `set` as its source has them, with the log's
/// changes, and whether there are any.
fn members_of(pass: &Pass<'_, '_>, entity: u32, set: &QSet, source: &SourceSet) -> Result<(Vec<QuantityMember>, bool), Unwritable> {
    let mut rows: Vec<Option<&Quantity>> = set.quantities.iter().map(Some).collect();
    let mut take = |name: &str| -> Option<&Quantity> {
        rows.iter_mut().find(|r| r.is_some_and(|q| q.name == name)).and_then(Option::take)
    };
    // An edit made before the rename stands under the old name (#14842).
    let edit_of = |quantity: &str| -> Option<&QuantMut> {
        [&set.name, &source.file_name].into_iter().find_map(|name| pass.overlay.quants.get(&(entity, name.clone(), quantity.to_string())))
    };
    let mut members = Vec::new();
    let mut changed = false;
    for id in set_member_ids(pass, source.id)? {
        let record = current_line(pass, id).ok().flatten().and_then(|line| quantity_record(Some(&line)));
        let name = name_of(record.as_ref());
        let Some((ty, _)) = record.as_ref().filter(|_| !name.is_empty()) else {
            members.push(QuantityMember { id: Some(id), row: None });
            continue;
        };
        // The base has the name and value of the file also for a member whose record the log edited.
        let in_file = quantity_record(pass.src.line(id).as_deref());
        let row = take(name).or_else(|| take(name_of(in_file.as_ref())));
        if pass.is_deleted(id) {
            changed = true;
            continue;
        }
        let value = value_of(record.as_ref());
        let Some(row) = row else {
            // A value the base cannot use never gets a row, and is still the file's. Any other one is gone from the set.
            if value.is_some() || edit_of(name).is_some_and(|m| m.op == Op::Delete) {
                changed = true;
            } else {
                members.push(QuantityMember { id: Some(id), row: None });
            }
            continue;
        };
        // A mutation is keyed by name, so with two sets of one name it need not be about this one.
        let untouched = match edit_of(&row.name) {
            Some(edit) => !edit.names_unit && ty == quantity_entity(row.ty) && value == Some(row.value),
            None => value == Some(row.value) || value_of(in_file.as_ref()) == Some(row.value),
        };
        changed |= !untouched;
        members.push(QuantityMember { id: untouched.then_some(id), row: Some(row.clone()) });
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
    let mut sources = source_sets(pass, rels);
    let mut sets = qsets_for(&pass.overlay, base, entity);
    bring_together(pass, entity, &sources, &mut sets, &mut names);
    let is_deleted = |name: &str| pass.overlay.deleted_qsets.contains(&(entity, name.to_string()));
    for source in &mut sources {
        // `quantitySetDeleted`: a deletion under the old name holds while the element does not have the set again.
        source.deleted = is_deleted(&source.name) || (is_deleted(&source.file_name) && !sets.iter().any(|s| s.source == Some(source.id)));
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
    let mut replaced: HashSet<usize> = (0..sources.len()).filter(|&s| sources[s].deleted).collect();
    for (set, paired) in sets.iter().zip(&pairs) {
        let same_name = (0..sources.len()).filter(|&s| sources[s].name == set.name);
        let Some(at) = *paired else {
            // Nothing says which source this one replaces, so they all go.
            // Only a text they share stays.
            let unpaired: Vec<usize> = same_name.filter(|s| !pairs.contains(&Some(*s))).collect();
            let mut texts = unpaired.iter().filter(|_| !typed).map(|&s| text_of(sources[s].id)).collect::<Result<Vec<_>, _>>()?;
            texts.dedup();
            let text = if texts.len() == 1 { texts.remove(0) } else { None };
            replaced.extend(unpaired);
            copies.push(QuantityCopy { name: set.name.clone(), text, members: rows_alone(set), replaces: None });
            continue;
        };
        let source = &sources[at];
        // A set created anew under the name of a deleted one owes the old one no member.
        let plan = if is_deleted(&set.name) {
            None
        } else {
            match members_of(pass, entity, set, source) {
                Ok(plan) => Some(plan),
                Err(error) if written => return Err(error),
                Err(_) => None,
            }
        };
        // The edit was about the other set of this name.
        if plan.as_ref().is_some_and(|(_, changed)| !changed) && same_name.count() > 1 && !source.deleted {
            continue;
        }
        replaced.insert(at);
        let members = plan.map_or_else(|| rows_alone(set), |(members, _)| members);
        let text = text_of(source.id)?;
        copies.push(QuantityCopy { name: set.name.clone(), text, members, replaces: Some((source.id, source.rels.clone())) });
    }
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

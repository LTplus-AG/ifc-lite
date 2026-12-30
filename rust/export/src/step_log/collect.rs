// SPDX-License-Identifier: MPL-2.0
//! The collection phase (`step-collection.ts`,
//! `step-property-set-collection.ts`, `step-property-set-index.ts`): which
//! sets to regenerate, which source records to withhold, which type objects
//! get their `HasPropertySets` repointed, and which hosts' attribute edits
//! may be counted.

use std::collections::{HashMap, HashSet};

use ifc_lite_core::slot;

use crate::generated::step_log_tables::TYPE_OBJECT_CLASSES;

use super::base::{BaseSets, PSet};
use super::cow::{attribute_edit, namesake_sources, retain_reused_source_members, ReuseByName, SharedSetDetachments};
use super::unit_kind::edited_psets;
use super::extract::extract_entity;
use super::jsval::JsVal;
use super::ledger::Kind;
use super::live_members::{current_line, live_set_members, refuse_unwritable_members};
use super::pass::Pass;
use super::quantity_sources::{collect_quantity_sets, retain_quantity_members, QuantityCopy};
use super::readers;
use super::reattach::Offers;
use super::record::effective_record;
use super::refs::authored_refs;
use super::relation_splits::{split_for_ifc2x3, RelationIndex};
use super::type_owned_quantities::{collect_type_quantity_sets, retain_type_quantity_members, TypeQuantityPlan};
use super::values::Unwritable;

/// Collected quantity sets for one entity, split between occurrence relations
/// and direct `HasPropertySets` type ownership (#15104).
pub(crate) enum CollectedQSets {
    Occurrence(Vec<QuantityCopy>),
    TypeOwned(Vec<TypeQuantityPlan>),
}

/// One host's regenerated property sets, reusable source atoms, and preserved set Descriptions.
pub(crate) type RegeneratedPSetEntry = (u32, Vec<PSet>, ReuseByName, HashMap<String, String>);

/// What the generation phase consumes.
#[derive(Default)]
pub(crate) struct Collected {
    /// Each host's regenerated sets, with the source atoms they may reuse, the
    /// source sets they replace (#12616), and preserved set Descriptions (#14673).
    pub(crate) new_psets: Vec<RegeneratedPSetEntry>,
    /// Each host's regenerated quantity sets, each with the source set it replaces (#12656).
    pub(crate) new_qsets: Vec<(u32, CollectedQSets)>,
}

/// `isTypeClass`.
pub(crate) fn is_type_class(upper: &str) -> bool {
    TYPE_OBJECT_CLASSES.binary_search(&upper).is_ok()
}

/// `(set name, entity)` groupings off the replayed history, entities and
/// names each in first-seen order.
fn groups(pass: &Pass<'_, '_>, quantity: bool) -> Vec<(u32, Vec<String>)> {
    let mut out: Vec<(u32, Vec<String>)> = Vec::new();
    let mut at: HashMap<u32, usize> = HashMap::new();
    for t in pass.overlay.history.iter().filter(|t| t.quantity == quantity) {
        let slot = *at.entry(t.entity).or_insert_with(|| {
            out.push((t.entity, Vec::new()));
            out.len() - 1
        });
        if !out[slot].1.contains(&t.set_name) {
            out[slot].1.push(t.set_name.clone());
        }
    }
    out
}

/// An edit of a regenerated set that the writer cannot spell is an error, as
/// `getPropertyIdsInSet` throws on it.
pub(crate) fn collect(pass: &mut Pass<'_, '_>, base: &mut BaseSets<'_, '_>) -> Result<Collected, Unwritable> {
    let mut out = Collected::default();
    let attributes: Vec<(u32, Vec<(String, String)>)> =
        pass.overlay.attribute_order.iter()
            .filter_map(|id| pass.overlay.attributes.get(id).map(|edits| (*id, edits.clone())))
            .collect();
    for (entity, edits) in &attributes {
        pass.queue_attributes(*entity, edits);
    }

    let prop_groups = groups(pass, false);
    let quant_groups = groups(pass, true);
    let index = RelationIndex::build(pass);
    for (rel, relation) in index.iter() {
        if !relation.related.is_empty() && relation.related.iter().all(|&id| pass.is_deleted(id)) {
            pass.skip.insert(*rel);
        }
    }
    // A shared set reached by an edit is only withheld once nothing else is
    // left on it (#5794).
    let mut detachments = SharedSetDetachments::default();

    for (entity, mut names) in prop_groups {
        if pass.is_deleted(entity) {
            continue;
        }
        if !pass.is_overlay_created(entity) && pass.has_emittable_host_bytes(entity) {
            pass.ledger.nominate(entity, Kind::PropertySet);
        }
        names.retain(|name| {
            !pass.overlay.empty_only_pset_deletions.contains(&(entity, name.clone()))
                || pass.overlay.deleted_psets.contains(&(entity, name.clone()))
                || pass.overlay.prop_keys.get(&entity).is_some_and(|keys| keys.iter().any(|(set, _)| set == name))
                || pass.overlay.new_psets.get(&entity).is_some_and(|sets| sets.iter().any(|set| &set.name == name))
        });
        let type_owner = pass.type_of(entity).is_some_and(|t| is_type_class(&t));
        let owned = if type_owner { type_owned_ids(pass, entity)? } else { Vec::new() };
        let mut sorted = Offers::sort(pass, &index, entity, &names, &owned);
        let sets: Vec<PSet> = base
            .psets(&pass.overlay, entity)
            .into_iter()
            .filter(|set| set.source.is_none_or(|id| !sorted.is_kept_restored(id)))
            .collect();
        let (base_sets, live, unwritable) = live_set_members(pass, base, entity, sets, &sorted.sources);
        let namesakes = namesake_sources(pass, entity, &sorted.sources, &base_sets);
        let relevant: Vec<PSet> =
            edited_psets(&pass.overlay, base_sets, entity).into_iter().filter(|s| names.contains(&s.name)).collect();
        let regenerated: HashSet<String> = relevant.iter().map(|s| s.name.clone()).collect();
        sorted.settle(&relevant);
        let Offers { sources: offers, detached, removed_empty_owned, retained_empty_owned, rel_defined, .. } = sorted;
        for (set, rel) in detached {
            if let Some(rel) = rel {
                detachments.detach(rel, set, entity);
                pass.ledger.record_withheld(entity, Kind::PropertySet);
            } else {
                detachments.withhold_type_owned(set, entity);
            }
        }
        if type_owner {
            let mut affected = Vec::new();
            for (name, _, rel) in &offers {
                if rel.is_none() && !affected.contains(name) { affected.push(name.clone()); }
            }
            for name in &names {
                if !rel_defined.contains(name) && !affected.contains(name) { affected.push(name.clone()); }
            }
            if !affected.is_empty() || !removed_empty_owned.is_empty() {
                pass.type_owned_names.push((entity, affected));
                pass.type_owned_ids.insert(entity, owned.into_iter().filter(|id| !removed_empty_owned.contains(id)).collect());
                pass.retained_empty_type_psets.insert(entity, retained_empty_owned);
                pass.rewritten.insert(entity);
            }
        }
        refuse_unwritable_members(pass, entity, &regenerated, unwritable)?;
        let mut reuse = ReuseByName::with_namesakes(namesakes);
        for (name, set, rel) in offers.iter().filter(|(name, ..)| regenerated.contains(name)) {
            reuse.offer(pass, entity, name, *set, *rel, live.get(name).map_or(&[], Vec::as_slice));
        }
        let descriptions = super::units::collect_pset_descriptions(pass, entity, &offers, &regenerated);
        if !relevant.is_empty() {
            out.new_psets.push((entity, relevant, reuse, descriptions));
        }
    }

    out.new_qsets = collect_host_qsets(pass, base, &index, quant_groups, &mut detachments)?;

    detachments.settle(pass, &index)?;
    split_for_ifc2x3(pass, &index);
    retain_collected_qset_members(pass, &out.new_qsets);

    for (entity, _) in &attributes {
        if pass.is_overlay_created(*entity) || !pass.has_emittable_host_bytes(*entity) {
            continue;
        }
        pass.nominees.attribute.insert(*entity);
    }
    Ok(out)
}

fn collect_host_qsets(
    pass: &mut Pass<'_, '_>,
    base: &mut BaseSets<'_, '_>,
    index: &RelationIndex,
    quant_groups: Vec<(u32, Vec<String>)>,
    detachments: &mut SharedSetDetachments,
) -> Result<Vec<(u32, CollectedQSets)>, Unwritable> {
    let mut out = Vec::new();
    for (entity, names) in quant_groups {
        if pass.is_deleted(entity) {
            continue;
        }
        if !pass.is_overlay_created(entity) && pass.has_emittable_host_bytes(entity) {
            pass.ledger.nominate(entity, Kind::QuantitySet);
        }
        let attachments: Vec<_> = index.attachments(entity).collect();
        if pass.type_of(entity).is_some_and(|t| is_type_class(&t)) {
            let plans = collect_type_quantity_sets(pass, entity, &names, &attachments, detachments)?;
            if !plans.is_empty() {
                out.push((entity, CollectedQSets::TypeOwned(plans)));
            }
        } else {
            let copies = collect_quantity_sets(pass, base, entity, names, &attachments, detachments)?;
            if !copies.is_empty() {
                out.push((entity, CollectedQSets::Occurrence(copies)));
            }
        }
    }
    Ok(out)
}

fn retain_collected_qset_members(pass: &mut Pass<'_, '_>, new_qsets: &[(u32, CollectedQSets)]) {
    for (_, qsets) in new_qsets {
        match qsets {
            CollectedQSets::Occurrence(copies) => retain_quantity_members(pass, copies),
            CollectedQSets::TypeOwned(plans) => retain_type_quantity_members(pass, plans),
        }
    }
}

/// `getTypeOwnedHasPropertySetIds`: use the same list for replacement and
/// for the surviving-owner check. Never restore a removed owner on rewrite.
pub(crate) fn type_owned_ids(pass: &Pass<'_, '_>, entity: u32) -> Result<Vec<u32>, Unwritable> {
    let slot = slot::IfcTypeObject::HAS_PROPERTY_SETS.index();
    if attribute_edit(pass, entity, slot, "HasPropertySets").is_some() {
        let unreadable = || Unwritable("Current native HasPropertySets references are unreadable".into());
        let (_, _, attrs) = current_line(pass, entity)?.and_then(|line| extract_entity(&line)).ok_or_else(unreadable)?;
        return match attrs.get(slot) {
            Some(JsVal::Null) => Ok(Vec::new()),
            Some(JsVal::Arr(items)) => items.iter().map(|item| {
                let id = item.as_num().ok_or_else(unreadable)?;
                if id.fract() != 0.0 || !(1.0..=u32::MAX as f64).contains(&id) {
                    return Err(unreadable());
                }
                Ok(id as u32)
            }).collect(),
            _ => Err(unreadable()),
        };
    }
    if let Some(created) = pass.overlay.created(entity) {
        return Ok(created.attributes.get(slot).map(authored_refs).unwrap_or_default());
    }
    let Some((_, attrs)) = pass.src.entity(entity) else { return Ok(Vec::new()) };
    Ok(match attrs.get(slot) {
        Some(JsVal::Arr(items)) => items.iter().filter_map(|v| v.as_num().map(|n| n as u32)).collect(),
        _ => Vec::new(),
    })
}

/// Container classes whose member-list attribute can hold withheld property
/// or quantity atoms, including nested complex property/quantity records.
const SHARED_ATOM_CONTAINERS: &[(&str, &str, usize)] = &[
    ("IFCPROPERTYSET", "HasProperties", 4),
    ("IFCELEMENTQUANTITY", "Quantities", 5),
    ("IFCCOMPLEXPROPERTY", "HasProperties", 3),
    ("IFCPHYSICALCOMPLEXQUANTITY", "HasQuantities", 2),
];

fn container_member_attr(ty: &str) -> Option<(&'static str, usize)> {
    SHARED_ATOM_CONTAINERS
        .iter()
        .find(|&&(kind, _, _)| kind == ty)
        .map(|&(_, name, slot)| (name, slot))
}

/// The members a KEPT container names, as `retainSharedAtoms`' `memberIds`
/// reads them: a created container's effective record, a source container's
/// positional or named override of its member slot, else its own line.
fn member_ids(pass: &Pass<'_, '_>, container: u32, ty: &str) -> Vec<u32> {
    let Some((name, slot)) = container_member_attr(ty) else {
        return Vec::new();
    };
    if pass.is_overlay_created(container) {
        return effective_record(pass, container).and_then(|record| record.named(name).map(authored_refs)).unwrap_or_default();
    }
    if let Some((_, v)) = pass.overlay.positionals(container).iter().find(|(i, _)| *i == slot) {
        return authored_refs(v);
    }
    if let Some((_, v)) = pass.attribute_edits(container).unwrap_or(&[]).iter().rev().find(|(n, _)| n == name) {
        return readers::authored_entity_refs(v);
    }
    if pass.src.type_of(container).as_deref() != Some(ty) {
        return Vec::new();
    }
    pass.src
        .line(container)
        .map(|l| {
            if ty == "IFCPHYSICALCOMPLEXQUANTITY" {
                readers::member_ids_at_slot(&l, slot)
            } else {
                readers::property_ids_in_set(&l)
            }
        })
        .unwrap_or_default()
}

/// Keep the source members the regenerated sets reuse. The writer calls this once
/// the georeferencing edits are applied, which can withhold members too.
pub(crate) fn retain_regenerated_sources(pass: &mut Pass<'_, '_>, collected: &Collected) {
    retain_reused_source_members(pass, collected.new_psets.iter().map(|(_, _, reuse, _)| reuse));
}

/// `retainSharedAtoms`: a withheld member that a KEPT property set, quantity
/// set, complex property, or complex quantity still reaches (directly or
/// through nested complex members) is written after all.
pub(crate) fn retain_shared_atoms(pass: &mut Pass<'_, '_>) {
    if pass.skip.is_empty() {
        return;
    }
    let mut pending: Vec<(u32, &'static str)> = Vec::new();
    let mut queued: HashSet<u32> = HashSet::new();
    for &(ty, _, _) in SHARED_ATOM_CONTAINERS {
        for container in pass.of_type(ty) {
            if !pass.skip.contains(&container) && queued.insert(container) {
                pending.push((container, ty));
            }
        }
    }
    let mut read = 0;
    while read < pending.len() {
        let (container, ty) = pending[read];
        read += 1;
        for id in member_ids(pass, container, ty) {
            pass.skip.remove(&id);
            if queued.contains(&id) {
                continue;
            }
            let Some(member_ty) = pass.type_of(id) else {
                continue;
            };
            if let Some(&(kind, _, _)) = SHARED_ATOM_CONTAINERS.iter().find(|&&(kind, _, _)| kind == member_ty.as_str()) {
                queued.insert(id);
                pending.push((id, kind));
            }
        }
    }
}

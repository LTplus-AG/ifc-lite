// SPDX-License-Identifier: MPL-2.0
//! The collection phase (`step-collection.ts`,
//! `step-property-set-collection.ts`, `step-property-set-index.ts`): which
//! sets to regenerate, which source records to withhold, which type objects
//! get their `HasPropertySets` repointed, and which hosts' attribute edits
//! may be counted.

use std::collections::{HashMap, HashSet};

use ifc_lite_core::slot;

use crate::generated::step_log_tables::TYPE_OBJECT_CLASSES;

use super::base::{BaseSets, PSet, QSet};
use super::cow::{attribute_edit, retain_reused_source_members, ReuseByName, SharedSetDetachments, SourceSets};
use super::effective::{psets_for, qsets_for};
use super::extract::extract_entity;
use super::jsval::JsVal;
use super::ledger::Kind;
use super::live_members::{current_line, current_set_name, live_set_members, refuse_unwritable_members};
use super::pass::Pass;
use super::readers;
use super::record::effective_record;
use super::refs::{authored_refs, record_refs, Slot};
use super::set_text::source_set_text;
use super::values::Unwritable;

/// What the generation phase consumes.
#[derive(Default)]
pub(crate) struct Collected {
    /// Each host's regenerated sets, with the source atoms they may reuse and
    /// the source sets they replace (#12616).
    pub(crate) new_psets: Vec<(u32, Vec<PSet>, ReuseByName)>,
    /// Each host's regenerated quantity sets, with the source sets they replace (#12656).
    pub(crate) new_qsets: Vec<(u32, Vec<QSet>, SourceSets<()>)>,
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

/// entity -> `(relationship, set)` pairs.
type RelsByEntity = HashMap<u32, Vec<(u32, u32)>>;

/// `buildRelDefinesByPropertiesIndex`: entity -> (rel, set) pairs, and each
/// rel's related entities.
fn rel_index(pass: &Pass<'_, '_>) -> (RelsByEntity, Vec<(u32, Vec<u32>)>) {
    let mut by_entity: HashMap<u32, Vec<(u32, u32)>> = HashMap::new();
    let mut related_by_rel = Vec::new();
    for rel in pass.of_type("IFCRELDEFINESBYPROPERTIES") {
        let (set, related) = if pass.overlay.has_record_edits(rel) {
            let Some(record) = effective_record(pass, rel) else { continue };
            let (Some(related), Some(set)) = (record.named("RelatedObjects"), record.named("RelatingPropertyDefinition")) else {
                continue;
            };
            (record_refs(set).first().copied(), record_refs(related))
        } else {
            let Some(line) = pass.src.line(rel) else { continue };
            (readers::related_property_set(&line), readers::related_entities(&line))
        };
        let Some(set) = set else { continue };
        for &entity in &related {
            by_entity.entry(entity).or_default().push((rel, set));
        }
        related_by_rel.push((rel, related));
    }
    (by_entity, related_by_rel)
}

/// An edit of a regenerated set that the writer cannot spell is an error, as
/// `getPropertyIdsInSet` throws on it.
pub(crate) fn collect(pass: &mut Pass<'_, '_>, base: &mut BaseSets<'_, '_>) -> Result<Collected, Unwritable> {
    let mut out = Collected::default();
    let attributes: Vec<(u32, Vec<(String, String)>)> =
        pass.overlay.attribute_order.iter().map(|e| (*e, pass.overlay.attributes[e].clone())).collect();
    for (entity, edits) in &attributes {
        pass.queue_attributes(*entity, edits);
    }

    let prop_groups = groups(pass, false);
    let quant_groups = groups(pass, true);
    let (rels, related_by_rel) = rel_index(pass);
    for (rel, related) in &related_by_rel {
        if !related.is_empty() && related.iter().all(|&id| pass.is_deleted(id)) {
            pass.skip.insert(*rel);
        }
    }
    let related_by_rel: HashMap<u32, Vec<u32>> = related_by_rel.into_iter().collect();
    // A shared set reached by an edit is only withheld once nothing else is
    // left on it (#5794).
    let mut detachments = SharedSetDetachments::default();

    for (entity, names) in prop_groups {
        if pass.is_deleted(entity) {
            continue;
        }
        if !pass.is_overlay_created(entity) && pass.has_emittable_host_bytes(entity) {
            pass.ledger.nominate(entity, Kind::PropertySet);
        }
        let mut rel_defined: HashSet<String> = HashSet::new();
        // Each edited set name's source sets and the relations that reach them, in the order the reuse below reads them.
        let mut offers: Vec<(String, u32, Option<u32>)> = Vec::new();
        for &(rel, set) in rels.get(&entity).map(Vec::as_slice).unwrap_or(&[]) {
            let name = current_set_name(pass, set);
            let Some(name) = name.filter(|n| !n.is_empty()) else { continue };
            rel_defined.insert(name.clone());
            if names.contains(&name) {
                detachments.detach(rel, set, entity);
                offers.push((name.clone(), set, Some(rel)));
                pass.ledger.record_withheld(entity, Kind::PropertySet);
            }
        }
        if pass.type_of(entity).is_some_and(|t| is_type_class(&t)) {
            let owned = type_owned_ids(pass, entity)?;
            let mut affected: Vec<String> = Vec::new();
            for &set in &owned {
                let name = current_set_name(pass, set);
                let Some(name) = name.filter(|n| !n.is_empty()) else { continue };
                if !names.contains(&name) {
                    continue;
                }
                offers.push((name.clone(), set, None));
                if !affected.contains(&name) {
                    affected.push(name);
                }
                detachments.withhold_type_owned(set, entity);
            }
            for name in &names {
                if !rel_defined.contains(name) && !affected.contains(name) {
                    affected.push(name.clone());
                }
            }
            if !affected.is_empty() {
                pass.type_owned_names.push((entity, affected));
                pass.type_owned_ids.insert(entity, owned);
                pass.rewritten.insert(entity);
            }
        }
        // Each regenerated row and what it reuses come from one live source member, by id (#12585).
        let sets = base.psets(&pass.overlay, entity);
        let (base_sets, live, unwritable) = live_set_members(pass, base, entity, sets, &offers);
        let relevant: Vec<PSet> =
            psets_for(&pass.overlay, base_sets, entity).into_iter().filter(|s| names.contains(&s.name)).collect();
        let regenerated: HashSet<String> = relevant.iter().map(|s| s.name.clone()).collect();
        refuse_unwritable_members(pass, entity, &regenerated, unwritable)?;
        let mut reuse = ReuseByName::default();
        for (name, set, rel) in offers.iter().filter(|(name, ..)| regenerated.contains(name)) {
            // An unwritable member edit is refused above, where the set still needs it, so its text is only left out here.
            reuse.note_text(name, source_set_text(pass, *set, false).unwrap_or_default());
            reuse.offer(pass, entity, name, *set, *rel, live.get(name).map_or(&[], Vec::as_slice));
        }
        if !relevant.is_empty() {
            out.new_psets.push((entity, relevant, reuse));
        }
    }

    for (entity, names) in quant_groups {
        if pass.is_deleted(entity) {
            continue;
        }
        if !pass.is_overlay_created(entity) && pass.has_emittable_host_bytes(entity) {
            pass.ledger.nominate(entity, Kind::QuantitySet);
        }
        let relevant: Vec<QSet> =
            qsets_for(&pass.overlay, base, entity).into_iter().filter(|s| names.contains(&s.name)).collect();
        let regenerated: HashSet<String> = relevant.iter().map(|s| s.name.clone()).collect();
        let mut replaces = SourceSets::<()>::default();
        // TypeScript refuses an active edit that reaches a type object's
        // related quantity set, so no GlobalId is kept for one here either.
        let keeps_global_ids = !pass.type_of(entity).is_some_and(|t| is_type_class(&t));
        for &(rel, set) in rels.get(&entity).map(Vec::as_slice).unwrap_or(&[]) {
            let Some(name) = pass.src.line(set).and_then(|l| readers::element_quantity_name(&l)) else { continue };
            let deleted = pass.overlay.deleted_qsets.contains(&(entity, name.clone()));
            let replaced = regenerated.contains(&name);
            if !name.is_empty() && (replaced || deleted) {
                detachments.detach(rel, set, entity);
                if replaced && keeps_global_ids {
                    let _ = replaces.note(&name, set, Some(rel));
                    let text = source_set_text(pass, set, true);
                    // An element the export leaves out gets no copy, so a text it cannot write stops nothing.
                    replaces.note_text(&name, if pass.will_be_emitted(entity) { text? } else { text.unwrap_or_default() });
                }
                pass.ledger.record_withheld(entity, Kind::QuantitySet);
            }
        }
        if !relevant.is_empty() {
            out.new_qsets.push((entity, relevant, replaces));
        }
    }

    detachments.settle(pass, &related_by_rel, &rels)?;
    retain_reused_source_members(pass, out.new_psets.iter().map(|(_, _, reuse)| reuse));

    for (entity, _) in &attributes {
        if pass.is_overlay_created(*entity) || !pass.has_emittable_host_bytes(*entity) {
            continue;
        }
        pass.nominees.attribute.insert(*entity);
    }
    Ok(out)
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

/// The members a KEPT container names, as `retainSharedAtoms`' `memberIds`
/// reads them: a created container's effective record, a source container's
/// positional or named override of its member slot, else its own line.
fn member_ids(pass: &Pass<'_, '_>, container: u32, ty: &str) -> Vec<u32> {
    let (name, slot) = if ty == "IFCPROPERTYSET" { ("HasProperties", 4) } else { ("Quantities", 5) };
    if pass.is_overlay_created(container) {
        let Some(record) = effective_record(pass, container) else { return Vec::new() };
        return match record.named(name) {
            Some(Slot::Authored(v)) => authored_refs(v),
            _ => Vec::new(),
        };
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
    pass.src.line(container).map(|l| readers::property_ids_in_set(&l)).unwrap_or_default()
}

/// `retainSharedAtoms`: a withheld member that a KEPT property set or
/// quantity set still names is written after all.
pub(crate) fn retain_shared_atoms(pass: &mut Pass<'_, '_>) {
    if pass.skip.is_empty() {
        return;
    }
    let mut keep = Vec::new();
    for ty in ["IFCPROPERTYSET", "IFCELEMENTQUANTITY"] {
        for container in pass.of_type(ty) {
            if pass.skip.contains(&container) {
                continue;
            }
            keep.extend(member_ids(pass, container, ty));
        }
    }
    for id in keep {
        pass.skip.remove(&id);
    }
}

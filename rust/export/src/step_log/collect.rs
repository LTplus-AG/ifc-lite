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
use super::cow::{attribute_edit, retain_reused_source_members, ReuseByName, SharedSetDetachments};
use super::effective::psets_for;
use super::extract::extract_entity;
use super::jsval::JsVal;
use super::ledger::Kind;
use super::live_members::{current_line, current_set_name, live_set_members, refuse_unwritable_members};
use super::pass::Pass;
use super::quantity_sources::{collect_quantity_sets, retain_quantity_members, QuantityCopy};
use super::readers;
use super::chronological_sets::{collect_scoped_sets, ScopedPset};
use super::record::effective_record;
use super::refs::{authored_refs, record_refs, Slot};
use super::values::Unwritable;

/// What the generation phase consumes.
#[derive(Default)]
pub(crate) struct Collected {
    /// Each host's regenerated sets, with the source atoms they may reuse and
    /// the source sets they replace (#12616).
    pub(crate) new_psets: Vec<(u32, Vec<PSet>, ReuseByName)>,
    pub(crate) scoped_psets: Vec<ScopedPset>,
    /// Each host's regenerated quantity sets, each with the source set it replaces (#12656).
    pub(crate) new_qsets: Vec<(u32, Vec<QuantityCopy>)>,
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

#[derive(Default)]
struct RelationIndex {
    by_entity: RelsByEntity,
    related_by_rel: HashMap<u32, Vec<u32>>,
    /// Definitions that also need to be checked before withholding a set.
    aggregate_definitions: HashMap<u32, Vec<u32>>,
}

fn rel_index(pass: &Pass<'_, '_>) -> RelationIndex {
    let mut index = RelationIndex::default();
    for rel in pass.of_type("IFCRELDEFINESBYPROPERTIES") {
        let edited = pass.overlay.has_record_edits(rel);
        let direct = if edited { None } else {
            pass.src.line(rel).and_then(|line| {
                readers::related_property_set(&line).map(|set| (set, readers::related_entities(&line)))
            })
        };
        let (set, related) = match direct {
            Some((set, related)) => (Some(set), related),
            None => {
                let Some(record) = effective_record(pass, rel) else { continue };
                let (Some(related), Some(definition)) = (record.named("RelatedObjects"), record.named("RelatingPropertyDefinition")) else {
                    continue;
                };
                let sets = record_refs(definition);
                let set = sets.first().copied();
                if set.is_none() { continue; }
                // Collection edits to a relationship with multiple definitions
                // need to split the relationship (#14625). Here the full list
                // is used to retain sets the relationship still names.
                if !edited || sets.len() > 1 {
                    index.aggregate_definitions.insert(rel, sets);
                }
                (set.filter(|_| edited), record_refs(related))
            }
        };
        if let Some(set) = set {
            for &entity in &related {
                index.by_entity.entry(entity).or_default().push((rel, set));
            }
        }
        index.related_by_rel.insert(rel, related);
    }
    index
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
    let RelationIndex { by_entity: rels, related_by_rel, aggregate_definitions } = rel_index(pass);
    for (&rel, related) in &related_by_rel {
        if !related.is_empty() && related.iter().all(|&id| pass.is_deleted(id)) {
            pass.skip.insert(rel);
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
        let empty_deletions = pass.overlay.deleted_empty_pset_attachments.get(&entity);
        let ownership = pass.overlay.attachment_ownership.get(&entity);
        let mut scope_names: Vec<_> = ownership.into_iter().flat_map(|scopes| scopes.iter())
            .filter(|(_, scope)| scope.enabled).map(|(name, _)| name.clone()).collect();
        scope_names.sort_unstable_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
        names.retain(|name| !scope_names.contains(name));
        let mut retained_source_owned = HashSet::new();
        let mut scoped_set_ids = HashSet::new();
        let mut rel_defined = HashSet::new();
        let mut offers: Vec<(String, u32, Option<u32>)> = Vec::new();
        let mut preserved_offers = Vec::new();
        let mut removed_empty_owned = HashSet::new();
        let mut detached = Vec::new();
        let related = rels.get(&entity).into_iter().flatten().map(|&(rel, set)| (set, Some(rel)));
        for (set, rel) in related.chain(owned.iter().copied().map(|set| (set, None))) {
            if empty_deletions.is_some_and(|attachments| attachments.contains(&(set, rel))) {
                detached.push((set, rel));
                if rel.is_none() { removed_empty_owned.insert(set); }
                continue;
            }
            let Some(name) = current_set_name(pass, set).filter(|n| !n.is_empty()) else { continue };
            if rel.is_some() { rel_defined.insert(name.clone()); }
            if let Some(scope) = ownership.and_then(|scopes| scopes.get(&name)).filter(|scope| scope.enabled) {
                let current = scope.attached.get(&set).filter(|attached| attached.relationships.contains(&rel));
                if current.is_some() { scoped_set_ids.insert(set); }
                if current.is_none_or(|attached| !attached.edits.is_empty()) {
                    detached.push((set, rel));
                }
                if rel.is_none() {
                    if current.is_some() { retained_source_owned.insert(set); }
                    else { removed_empty_owned.insert(set); }
                }
                continue;
            }
            if !names.contains(&name) { continue; }
            let slot = slot::IfcPropertySet::HAS_PROPERTIES.index();
            let empty = |line: &str| readers::has_empty_source_members(line, "IFCPROPERTYSET", slot);
            if pass.src.line(set).as_deref().is_some_and(empty)
                && (!pass.overlay.has_record_edits(set) || current_line(pass, set).ok().flatten().as_deref().is_some_and(empty))
            {
                preserved_offers.push((name, set, rel));
            } else {
                detached.push((set, rel));
                offers.push((name, set, rel));
            }
        }
        let scoped_types = collect_scoped_sets(pass, base, entity, type_owner, &scope_names, &scoped_set_ids, &mut out.scoped_psets)?;
        let sets = base.psets(&pass.overlay, entity);
        let (base_sets, live, unwritable) = live_set_members(pass, base, entity, sets, &offers);
        let relevant: Vec<PSet> =
            psets_for(&pass.overlay, base_sets, entity).into_iter().filter(|s| names.contains(&s.name)).collect();
        let regenerated: HashSet<String> = relevant.iter().map(|s| s.name.clone()).collect();
        let populated: HashSet<String> = offers.iter().map(|(name, ..)| name.clone()).collect();
        let filled: HashSet<&str> = relevant.iter().filter(|s| !s.properties.is_empty()).map(|s| s.name.as_str()).collect();
        for (name, set, rel) in preserved_offers {
            if filled.contains(name.as_str()) && !populated.contains(&name) {
                detached.push((set, rel));
                offers.push((name, set, rel));
            } else if rel.is_none() {
                retained_source_owned.insert(set);
            }
        }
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
            if scoped_types || !affected.is_empty() || !removed_empty_owned.is_empty() {
                pass.type_owned_names.push((entity, affected));
                pass.type_owned_ids.insert(entity, owned.into_iter().filter(|id| !removed_empty_owned.contains(id)).collect());
                pass.retained_source_type_psets.insert(entity, retained_source_owned);
                pass.rewritten.insert(entity);
            }
        }
        refuse_unwritable_members(pass, entity, &regenerated, unwritable)?;
        let mut reuse = ReuseByName::default();
        for (name, set, rel) in offers.iter().filter(|(name, ..)| regenerated.contains(name)) {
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
        let copies = collect_quantity_sets(pass, base, entity, names, rels.get(&entity).map_or(&[], Vec::as_slice), &mut detachments)?;
        if !copies.is_empty() {
            out.new_qsets.push((entity, copies));
        }
    }

    detachments.settle(pass, &related_by_rel, &rels, &aggregate_definitions)?;
    retain_reused_source_members(pass, out.new_psets.iter().map(|(_, _, reuse)| reuse).chain(out.scoped_psets.iter().map(|set| &set.reuse)));
    retain_quantity_members(pass, &out.new_qsets);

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

/// Withhold a set and its member atoms.
pub(super) fn withhold(pass: &mut Pass<'_, '_>, set: u32) {
    pass.skip.insert(set);
    if pass.is_overlay_created(set) && pass.type_of(set).as_deref() == Some("IFCPROPERTYSET") {
        // This set has no source line. Withhold its authored members too,
        // then retain_shared_atoms and retain_reused_source_members rescue
        // any that another definition or replacement still uses.
        let members = member_ids(pass, set, "IFCPROPERTYSET");
        pass.skip.extend(members);
    } else if let Some(line) = pass.src.line(set) {
        pass.skip.extend(readers::property_ids_in_set(&line));
    }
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

// SPDX-License-Identifier: MPL-2.0
//! Type-owned quantity sets (`HasPropertySets` on `IfcTypeObject` subtypes,
//! `step-type-owned-quantities.ts`, #15104).
//!
//! A type object owns quantity sets directly through `HasPropertySets` rather
//! than `IfcRelDefinesByProperties`. Editing a quantity on a type copies the
//! owned set with its untouched members preserved, withholds the replaced set
//! when no other owner still names it, and repoints `HasPropertySets`.

use std::collections::{HashMap, HashSet};

use ifc_lite_core::{slot, IfcType};

use super::base::{refs, QSet, Quantity};
use super::collect::{is_type_class, type_owned_ids};
use super::cow::SharedSetDetachments;
use super::extract::extract_entity;
use super::jsval::JsVal;
use super::pass::Pass;
use super::quantity_values::writable_type_quantity_sets;
use super::source::Source;
use super::type_owned_quantities_base::{strict_ref_list, BaseUnitInfo, MAX_TYPE_QUANTITY_REFS};
use super::type_owned_quantities_units::{deleted_unit, edit_changes_unit, same_quantities, TypeQuantityEdit};
use super::type_quantity_projection::{project, sets_unchanged, type_set_line, Projection};
use super::units::live_record;
use super::values::Unwritable;

/// Per-type-owner quantity-set replacement map and newly added set IDs
/// (`pass.typeOwnedQuantityIdsByEntity` + `pass.addedTypeOwnedQuantityIds`).
#[derive(Default)]
pub(crate) struct TypeOwnedQuantities {
    /// Owners in first-seen collection order.
    pub(crate) owners: Vec<u32>,
    /// Type owner -> (source set ID -> replacement set ID, or `None` when removed).
    pub(crate) replacements: HashMap<u32, HashMap<u32, Option<u32>>>,
    /// Type owner -> newly created type-owned quantity set IDs to append.
    pub(crate) added: HashMap<u32, Vec<u32>>,
}

impl TypeOwnedQuantities {
    pub(crate) fn record_owner(&mut self, owner: u32, replacements: HashMap<u32, Option<u32>>) {
        if !self.owners.contains(&owner) {
            self.owners.push(owner);
        }
        self.replacements.insert(owner, replacements);
        self.added.entry(owner).or_default();
    }

    pub(crate) fn has_owner(&self, owner: u32) -> bool {
        self.replacements.contains_key(&owner)
    }

    pub(crate) fn apply_resolved(&self, owner: u32, prop_resolved: Vec<u32>) -> Vec<u32> {
        let mut resolved: Vec<u32> = match self.replacements.get(&owner) {
            Some(map) => prop_resolved
                .into_iter()
                .filter_map(|id| match map.get(&id) {
                    Some(replacement) => *replacement,
                    None => Some(id),
                })
                .collect(),
            None => prop_resolved,
        };
        if let Some(added) = self.added.get(&owner) {
            resolved.extend(added.iter().copied());
        }
        resolved
    }
}

/// A source `IfcElementQuantity` directly owned by a type object's `HasPropertySets`.
pub(crate) struct TypeQuantitySource {
    pub(crate) set_id: u32,
    pub(crate) line: String,
    pub(crate) members: Vec<u32>,
    pub(super) base_quantities: Vec<Quantity>,
    pub(super) base_units: HashMap<String, BaseUnitInfo>,
    pub(super) edits: HashMap<String, TypeQuantityEdit>,
}

/// One edited or newly added type-owned quantity set to emit.
pub(crate) struct TypeQuantityPlan {
    pub(crate) qset: QSet,
    /// `Some` when copying an existing `HasPropertySets` record; `None` for a brand-new set.
    pub(crate) source: Option<TypeQuantitySource>,
}

struct RawSource {
    set_id: u32,
    line: String,
    guid: String,
    name: String,
    members: Vec<u32>,
}

/// Seed `qsets_of` for wanted type objects from their source `HasPropertySets`,
/// placing direct sets ahead of any relationship-attached sets (#15104).
pub(crate) fn seed_type_qsets(
    src: &Source<'_>,
    wanted: &HashSet<u32>,
    qset_ids: &HashSet<u32>,
    qsets_of: &mut HashMap<u32, Vec<u32>>,
) {
    for &obj in wanted {
        let Some((ty, attrs)) = src.entity(obj) else { continue };
        if !is_type_class(&ty) {
            continue;
        }
        let own: Vec<u32> = refs(attrs.get(slot::IfcTypeObject::HAS_PROPERTY_SETS.index()))
            .into_iter()
            .filter(|id| qset_ids.contains(id))
            .collect();
        if own.is_empty() {
            continue;
        }
        let existing = qsets_of.remove(&obj).unwrap_or_default();
        let mut combined = Vec::with_capacity(own.len() + existing.len());
        for id in own.into_iter().chain(existing) {
            if !combined.contains(&id) {
                combined.push(id);
            }
        }
        qsets_of.insert(obj, combined);
    }
}

fn collect_raw_sources(
    pass: &mut Pass<'_, '_>,
    entity: u32,
    own_ids: &[u32],
    affected: &HashSet<&str>,
    detachments: &mut SharedSetDetachments,
    replacements: &mut HashMap<u32, Option<u32>>,
) -> Result<Vec<RawSource>, Unwritable> {
    let mut raw = Vec::new();
    for &id in own_ids {
        if pass.type_of(id).as_deref() != Some("IFCELEMENTQUANTITY") {
            continue;
        }
        let line = type_set_line(pass, id)?;
        let (_, _, attrs) =
            extract_entity(&line).ok_or_else(|| Unwritable(format!("Type quantity source #{id} cannot be decoded")))?;
        let name = attrs.get(slot::IfcElementQuantity::NAME.index()).and_then(JsVal::as_str);
        if pass.overlay.is_qset_deleted(entity, name.unwrap_or(""), Some(id)) {
            replacements.insert(id, None);
            detachments.withhold_type_owned(id, entity);
            continue;
        }
        let Some(name) = name else { continue };
        if !affected.contains(name) {
            continue;
        }
        let members = strict_ref_list(
            attrs.get(slot::IfcElementQuantity::QUANTITIES.index()),
            MAX_TYPE_QUANTITY_REFS,
            &format!("Type quantity set #{id} has unreadable native members"),
        )?;
        let guid = attrs.first().and_then(JsVal::as_str).unwrap_or("").to_string();
        raw.push(RawSource { set_id: id, line, guid, name: name.to_string(), members });
    }
    Ok(raw)
}

/// `projectTypeQuantityEdits` + `collectTypeQuantitySources` (#15104).
pub(crate) fn collect_type_quantity_sets(
    pass: &mut Pass<'_, '_>,
    entity: u32,
    names: &[String],
    rels: &[(u32, u32)],
    detachments: &mut SharedSetDetachments,
) -> Result<Vec<TypeQuantityPlan>, Unwritable> {
    let own_ids = match pass.type_owned_ids.get(&entity) {
        Some(ids) => ids.clone(),
        None => type_owned_ids(pass, entity)?,
    };
    pass.type_owned_ids.insert(entity, own_ids.clone());
    let affected: HashSet<&str> = names.iter().map(String::as_str).collect();
    let Projection { own_base, projected, mut resolved_edits } = project(pass, entity, &affected, &own_ids, rels)?;
    // Before a source is matched or withheld, as `step-property-set-collection.ts` does (#14820).
    let mut projected = writable_type_quantity_sets(pass, entity, &own_base, projected, &mut resolved_edits);

    let mut replacements: HashMap<u32, Option<u32>> = HashMap::new();
    let mut raw = collect_raw_sources(pass, entity, &own_ids, &affected, detachments, &mut replacements)?;
    let raw_names: HashSet<String> = raw.iter().map(|s| s.name.clone()).collect();
    let unchanged: HashSet<String> = raw_names
        .into_iter()
        .filter(|name| sets_unchanged(pass, entity, name, &own_base, &projected, &resolved_edits))
        .collect();
    raw.retain(|s| !unchanged.contains(&s.name));
    projected.retain(|s| !unchanged.contains(&s.name));

    let mut by_guid: HashMap<String, usize> = HashMap::new();
    for (idx, src) in raw.iter().enumerate() {
        if src.guid.is_empty() || by_guid.insert(src.guid.clone(), idx).is_some() {
            return Err(Unwritable("Native type quantity definition identity is missing or ambiguous".into()));
        }
    }
    let mut member_owner: HashMap<(String, String), usize> = HashMap::new();
    for (idx, qset) in projected.iter().enumerate() {
        for q in &qset.quantities {
            member_owner.entry((qset.name.clone(), q.name.clone())).or_insert(idx);
        }
    }
    let mut raw_slots: Vec<Option<RawSource>> = raw.into_iter().map(Some).collect();
    let mut seen_guids: HashSet<String> = HashSet::new();
    let mut plans = Vec::new();
    for (idx, qset) in projected.into_iter().enumerate() {
        let base_entry = qset.source.and_then(|id| own_base.iter().find(|b| b.id == id));
        let source = match base_entry {
            Some(base) => {
                if base.guid.is_empty() || !seen_guids.insert(base.guid.clone()) {
                    return Err(Unwritable("Native type quantity definition identity is missing or ambiguous".into()));
                }
                let Some(&slot_idx) = by_guid.get(&base.guid) else {
                    return Err(Unwritable(format!(
                        "Projected type quantity identity {} is missing or ambiguous",
                        base.guid
                    )));
                };
                raw_slots[slot_idx].take()
            }
            None => {
                let has_raw_name = raw_slots.iter().flatten().any(|s| s.name == qset.name);
                if has_raw_name && !pass.overlay.deleted_qsets.contains(&(entity, qset.name.clone())) {
                    return Err(Unwritable(
                        "Projected type quantity identity cannot be associated with its native definition".into(),
                    ));
                }
                None
            }
        };
        let mut edits = HashMap::new();
        for q in &qset.quantities {
            if member_owner.get(&(qset.name.clone(), q.name.clone())).is_none_or(|&owner| owner == idx) {
                if let Some(edit) = resolved_edits.get(&(qset.name.clone(), q.name.clone())) {
                    edits.insert(q.name.clone(), edit.clone());
                }
            }
        }
        if let Some(src) = source {
            let (base_quantities, base_units) = match base_entry {
                Some(b) => (b.qset.quantities.clone(), b.base_units.clone()),
                None => (Vec::new(), HashMap::new()),
            };
            let unit_changed = qset.quantities.iter().any(|q| {
                let Some(e) = edits.get(&q.name) else { return false };
                let same_kind = base_quantities.iter().find(|b| b.name == q.name).is_some_and(|b| b.ty == q.ty);
                edit_changes_unit(e, base_units.get(&q.name), same_kind)
            });
            if same_quantities(&base_quantities, &qset.quantities) && !unit_changed {
                continue;
            }
            replacements.insert(src.set_id, None);
            detachments.withhold_type_owned(src.set_id, entity);
            let opaque = src.members.iter().any(|&mid| {
                !pass
                    .type_of(mid)
                    .is_some_and(|t| IfcType::from_str(&t).is_subtype_of(IfcType::IfcPhysicalSimpleQuantity))
            });
            if qset.quantities.is_empty() && !opaque {
                continue;
            }
            plans.push(TypeQuantityPlan {
                qset,
                source: Some(TypeQuantitySource {
                    set_id: src.set_id,
                    line: src.line,
                    members: src.members,
                    base_quantities,
                    base_units,
                    edits,
                }),
            });
        } else if !qset.quantities.is_empty() {
            plans.push(TypeQuantityPlan { qset, source: None });
        }
    }
    // Preserve the original HasPropertySets spelling and delivery count on no-ops.
    // A deletion can still require a rewrite even when no copy will be emitted.
    if !plans.is_empty() || !replacements.is_empty() {
        pass.type_owned_quantities.record_owner(entity, replacements);
        pass.rewritten.insert(entity);
    }
    Ok(plans)
}

/// Retain every member atom of a copied type-owned set (`step-property-set-collection.ts`),
/// except one whose unit record is deleted: the copy has it without that unit.
pub(crate) fn retain_type_quantity_members(pass: &mut Pass<'_, '_>, plans: &[TypeQuantityPlan]) {
    for id in plans.iter().filter_map(|p| p.source.as_ref()).flat_map(|s| s.members.iter().copied()) {
        let stale = live_record(pass, id).is_some_and(|(_, attrs)| deleted_unit(pass, &attrs).is_some());
        if !stale {
            pass.skip.remove(&id);
        }
    }
}

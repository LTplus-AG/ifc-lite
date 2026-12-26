// SPDX-License-Identifier: MPL-2.0
//! Type-owned quantity sets (`step-type-owned-quantities.ts`, #15104).
//!
//! A type object owns its `IfcElementQuantity` definitions through
//! `IfcTypeObject.HasPropertySets` (slot 5) rather than through
//! `IfcRelDefinesByProperties`. Editing, adding, or deleting a quantity on a
//! type copies the affected set (retaining untouched member IDs), repoints
//! `HasPropertySets` to the copy, withholds the original set on copy-on-write,
//! and emits no `IfcRelDefinesByProperties`.

use std::collections::{HashMap, HashSet};

use super::base::{quantity_type_of, QSet, Quantity};
use super::collect::type_owned_ids;
use super::cow::SharedSetDetachments;
use super::effective::qsets_for_base;
use super::extract::{extract_entity, is_unrepresentable_numeric};
use super::jsval::JsVal;
use super::live_members::current_line;
use super::pass::Pass;
use super::values::Unwritable;

pub(super) const NAME_SLOT: usize = 0;
pub(super) const VALUE_SLOT: usize = 3;
pub(super) const SET_GUID_SLOT: usize = 0;
const SET_NAME_SLOT: usize = 2;
pub(super) const SET_MEMBERS_SLOT: usize = 5;

const REL_UNSUPPORTED: &str = "Relationship-attached Type quantity edits are unsupported";

/// Per-type `HasPropertySets` quantity replacements and newly added set IDs.
pub(crate) struct TypeQuantityRewrite {
    pub(crate) entity: u32,
    pub(crate) replacements: HashMap<u32, Option<u32>>,
    pub(crate) added: Vec<u32>,
}

struct RawTypeSet {
    id: u32,
    line: String,
    guid: String,
    members: Vec<u32>,
}

/// Source `IfcElementQuantity` metadata retained for native copy-on-write.
pub(crate) struct TypeQuantitySource {
    pub(crate) set_id: u32,
    pub(crate) line: String,
    pub(crate) members: Vec<u32>,
    pub(crate) base_quantities: Vec<Quantity>,
}

/// One type-owned quantity set to emit (either a copy of `source` or a new set).
pub(crate) struct TypeQuantityCopy {
    pub(crate) qset: QSet,
    pub(crate) source: Option<TypeQuantitySource>,
}

pub(super) fn is_simple_quantity(upper: &str) -> bool {
    matches!(
        upper,
        "IFCQUANTITYLENGTH"
            | "IFCQUANTITYAREA"
            | "IFCQUANTITYVOLUME"
            | "IFCQUANTITYCOUNT"
            | "IFCQUANTITYWEIGHT"
            | "IFCQUANTITYTIME"
            | "IFCQUANTITYNUMBER"
    )
}

fn parse_member_ids(val: Option<&JsVal>) -> Option<Vec<u32>> {
    let items = val?.as_arr()?;
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let n = item.as_num()?;
        if !n.is_finite() || n.fract() != 0.0 || !(1.0..=u32::MAX as f64).contains(&n) {
            return None;
        }
        out.push(n as u32);
    }
    Some(out)
}

fn read_member_quantities(pass: &Pass<'_, '_>, members: &[u32]) -> Result<(Vec<Quantity>, bool), Unwritable> {
    let mut quantities = Vec::new();
    let mut only_complex = true;
    for &id in members {
        let Some(line) = current_line(pass, id)? else { continue };
        let Some((_, ty, attrs)) = extract_entity(&line) else { continue };
        if ty == "IFCPHYSICALCOMPLEXQUANTITY" {
            continue;
        }
        only_complex = false;
        let Some(name) = attrs.get(NAME_SLOT).and_then(JsVal::as_str).filter(|s| !s.is_empty()) else {
            continue;
        };
        let raw = attrs.get(VALUE_SLOT);
        if raw.is_some_and(is_unrepresentable_numeric) {
            continue;
        }
        let value = raw.and_then(JsVal::as_num).unwrap_or(0.0);
        quantities.push(Quantity { name: name.to_string(), ty: quantity_type_of(&ty), value });
    }
    Ok((quantities, only_complex))
}

struct OwnTypeSets {
    ids: HashSet<u32>,
    guids: HashSet<String>,
    base: Vec<QSet>,
}

fn read_own_qsets(pass: &Pass<'_, '_>, ids: &[u32]) -> Result<OwnTypeSets, Unwritable> {
    let mut base = Vec::new();
    let mut guids = HashSet::new();
    for &id in ids {
        if pass.type_of(id).as_deref() != Some("IFCELEMENTQUANTITY") {
            continue;
        }
        let Some(line) = current_line(pass, id)? else { continue };
        let Some((_, _, attrs)) = extract_entity(&line) else { continue };
        if let Some(guid) = attrs.get(SET_GUID_SLOT).and_then(JsVal::as_str).filter(|g| !g.is_empty()) {
            guids.insert(guid.to_string());
        }
        let name = attrs.get(SET_NAME_SLOT).and_then(JsVal::as_str).unwrap_or("").to_string();
        let Some(members) = parse_member_ids(attrs.get(SET_MEMBERS_SLOT)) else { continue };
        let (quantities, only_complex) = read_member_quantities(pass, &members)?;
        if !quantities.is_empty() || (only_complex && !name.is_empty()) {
            base.push(QSet { name, source: Some(id), quantities });
        }
    }
    Ok(OwnTypeSets { ids: ids.iter().copied().collect(), guids, base })
}

fn has_active_edit(pass: &Pass<'_, '_>, entity: u32, set_name: &str) -> bool {
    pass.overlay.deleted_qsets.contains(&(entity, set_name.to_string()))
        || pass.overlay.quant_keys.get(&entity).is_some_and(|keys| {
            keys.iter()
                .any(|(s, q)| s == set_name && pass.overlay.quants.contains_key(&(entity, s.clone(), q.clone())))
        })
}

fn has_unit_edit(pass: &Pass<'_, '_>, entity: u32, set_name: &str) -> bool {
    pass.overlay.quant_keys.get(&entity).is_some_and(|keys| {
        keys.iter().any(|(s, q)| {
            s == set_name && pass.overlay.quants.get(&(entity, s.clone(), q.clone())).is_some_and(|m| m.names_unit)
        })
    })
}

fn check_relationship_attached(
    pass: &Pass<'_, '_>,
    entity: u32,
    own: &OwnTypeSets,
    names: &[String],
    rels: &[(u32, u32)],
) -> Result<(), Unwritable> {
    for &(rel_id, pset_id) in rels {
        if own.ids.contains(&pset_id) {
            continue;
        }
        let current_qset = !pass.is_deleted(pset_id) && pass.type_of(pset_id).as_deref() == Some("IFCELEMENTQUANTITY");
        if !current_qset && pass.src.type_of(pset_id).as_deref() != Some("IFCELEMENTQUANTITY") {
            continue;
        }
        let Some(line) = current_line(pass, pset_id)? else { continue };
        let Some((_, _, attrs)) = extract_entity(&line) else { continue };
        let Some(name) = attrs.get(SET_NAME_SLOT).and_then(JsVal::as_str) else { continue };
        if !names.iter().any(|n| n == name) || !has_active_edit(pass, entity, name) {
            continue;
        }
        let guid = attrs.get(SET_GUID_SLOT).and_then(JsVal::as_str).filter(|g| !g.is_empty());
        let members = parse_member_ids(attrs.get(SET_MEMBERS_SLOT));
        let clean_native = current_qset
            && guid.is_some_and(|g| !own.guids.contains(g))
            && !pass.overlay.has_record_edits(rel_id)
            && !pass.overlay.has_record_edits(pset_id)
            && members.as_ref().is_some_and(|ms| ms.iter().all(|&m| !pass.is_deleted(m) && !pass.overlay.has_record_edits(m)));
        if !clean_native {
            return Err(Unwritable(REL_UNSUPPORTED.into()));
        }
        let members = members.expect("checked above");
        let (rel_quantities, _) = read_member_quantities(pass, &members)?;
        let mut combined = own.base.clone();
        combined.push(QSet { name: name.to_string(), source: Some(pset_id), quantities: rel_quantities.clone() });
        let projected = qsets_for_base(&pass.overlay, combined, entity);
        let unchanged = projected
            .iter()
            .find(|s| s.source == Some(pset_id))
            .is_some_and(|s| s.quantities == rel_quantities)
            && !has_unit_edit(pass, entity, name);
        if !unchanged {
            return Err(Unwritable(REL_UNSUPPORTED.into()));
        }
    }
    Ok(())
}

fn sets_unchanged(pass: &Pass<'_, '_>, entity: u32, name: &str, base: &[QSet], projected: &[QSet]) -> bool {
    if pass.overlay.deleted_qsets.contains(&(entity, name.to_string())) || has_unit_edit(pass, entity, name) {
        return false;
    }
    let before: Vec<&QSet> = base.iter().filter(|s| s.name == name).collect();
    let after: Vec<&QSet> = projected.iter().filter(|s| s.name == name).collect();
    before.len() == after.len()
        && before.iter().zip(&after).all(|(a, b)| a.source == b.source && a.quantities == b.quantities)
}

/// `projectTypeQuantityEdits` + `collectTypeQuantitySources` for a type object.
pub(crate) fn collect_type_owned_quantities(
    pass: &mut Pass<'_, '_>,
    entity: u32,
    names: &[String],
    rels: &[(u32, u32)],
    detachments: &mut SharedSetDetachments,
) -> Result<Vec<TypeQuantityCopy>, Unwritable> {
    let ids = match pass.type_owned_ids.get(&entity) {
        Some(existing) => existing.clone(),
        None => {
            let owned = type_owned_ids(pass, entity)?;
            pass.type_owned_ids.insert(entity, owned.clone());
            owned
        }
    };
    let own = read_own_qsets(pass, &ids)?;
    check_relationship_attached(pass, entity, &own, names, rels)?;
    let own_base = own.base;

    let mut raw: HashMap<String, Vec<RawTypeSet>> = HashMap::new();
    let mut replacements: HashMap<u32, Option<u32>> = HashMap::new();
    for &id in &ids {
        if pass.type_of(id).as_deref() != Some("IFCELEMENTQUANTITY") {
            continue;
        }
        let Some(line) = current_line(pass, id)?.map(|c| c.into_owned()) else { continue };
        let Some((_, _, attrs)) = extract_entity(&line) else { continue };
        let Some(name) = attrs.get(SET_NAME_SLOT).and_then(JsVal::as_str).map(str::to_string) else { continue };
        if !names.iter().any(|n| n == &name) {
            continue;
        }
        let Some(members) = parse_member_ids(attrs.get(SET_MEMBERS_SLOT)) else {
            return Err(Unwritable(format!("Type quantity set #{id} has unreadable native members")));
        };
        let guid = attrs.get(SET_GUID_SLOT).and_then(JsVal::as_str).unwrap_or("").to_string();
        if pass.overlay.deleted_qsets.contains(&(entity, name.clone())) {
            replacements.insert(id, None);
            detachments.withhold_type_owned(id, entity);
        }
        raw.entry(name).or_default().push(RawTypeSet { id, line, guid, members });
    }

    let mut projected: Vec<QSet> = qsets_for_base(&pass.overlay, own_base.clone(), entity)
        .into_iter()
        .filter(|s| names.iter().any(|n| n == &s.name))
        .collect();
    let unchanged: HashSet<String> = raw
        .keys()
        .filter(|name| sets_unchanged(pass, entity, name, &own_base, &projected))
        .cloned()
        .collect();
    for name in &unchanged {
        raw.remove(name);
    }
    projected.retain(|s| !unchanged.contains(&s.name));

    let mut seen_guids = HashSet::new();
    let mut by_id: HashMap<u32, (String, Vec<u32>)> = HashMap::new();
    for entries in raw.values() {
        for RawTypeSet { id, line, guid, members } in entries {
            if guid.is_empty() || !seen_guids.insert(guid.clone()) {
                return Err(Unwritable("Native type quantity definition identity is missing or ambiguous".into()));
            }
            by_id.insert(*id, (line.clone(), members.clone()));
        }
    }

    let mut copies = Vec::new();
    for qset in projected {
        if let Some(set_id) = qset.source {
            let Some((line, members)) = by_id.remove(&set_id) else {
                return Err(Unwritable("Projected type quantity identity cannot be associated with its native definition".into()));
            };
            let base_quantities = own_base
                .iter()
                .find(|b| b.source == Some(set_id))
                .map(|b| b.quantities.clone())
                .unwrap_or_default();
            if base_quantities == qset.quantities && !has_unit_edit(pass, entity, &qset.name) {
                continue;
            }
            replacements.insert(set_id, None);
            detachments.withhold_type_owned(set_id, entity);
            let opaque = members.iter().any(|&m| pass.type_of(m).is_some_and(|t| !is_simple_quantity(&t)));
            if qset.quantities.is_empty() && !opaque {
                continue;
            }
            copies.push(TypeQuantityCopy {
                qset,
                source: Some(TypeQuantitySource { set_id, line, members, base_quantities }),
            });
        } else {
            if raw.contains_key(&qset.name) && !pass.overlay.deleted_qsets.contains(&(entity, qset.name.clone())) {
                return Err(Unwritable("Projected type quantity identity cannot be associated with its native definition".into()));
            }
            if !qset.quantities.is_empty() {
                copies.push(TypeQuantityCopy { qset, source: None });
            }
        }
    }

    pass.type_owned_quantities.push(TypeQuantityRewrite { entity, replacements, added: Vec::new() });
    pass.rewritten.insert(entity);
    Ok(copies)
}

/// Retain every source member of copied type-owned quantity sets (`step-property-set-collection.ts`).
pub(crate) fn retain_type_quantity_members(pass: &mut Pass<'_, '_>, sets: &[(u32, Vec<TypeQuantityCopy>)]) {
    for (_, copies) in sets {
        for copy in copies {
            if let Some(source) = &copy.source {
                for &id in &source.members {
                    pass.skip.remove(&id);
                }
            }
        }
    }
}

/// All type hosts whose `HasPropertySets` needs rewriting (property edits, then quantity edits).
pub(crate) fn type_owners(pass: &Pass<'_, '_>) -> Vec<u32> {
    let mut owners = Vec::new();
    for (host, _) in &pass.type_owned_names {
        if !owners.contains(host) {
            owners.push(*host);
        }
    }
    for entry in &pass.type_owned_quantities {
        if !owners.contains(&entry.entity) {
            owners.push(entry.entity);
        }
    }
    owners
}

/// Apply type-owned quantity replacements and additions onto `resolved` after
/// property-set resolution (`step-property-sets.ts`).
pub(crate) fn apply_type_quantity_repoint(pass: &Pass<'_, '_>, host: u32, resolved: Vec<u32>) -> Vec<u32> {
    let Some(entry) = pass.type_owned_quantities.iter().find(|e| e.entity == host) else {
        return resolved;
    };
    let mut out = Vec::with_capacity(resolved.len() + entry.added.len());
    for id in resolved {
        match entry.replacements.get(&id) {
            Some(Some(replacement)) => out.push(*replacement),
            Some(None) => {}
            None => out.push(id),
        }
    }
    out.extend_from_slice(&entry.added);
    out
}

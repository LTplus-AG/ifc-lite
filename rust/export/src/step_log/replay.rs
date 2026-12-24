// SPDX-License-Identifier: MPL-2.0
//! The quantity setters of the replay, and `applyMutationsBatch` itself; the
//! property setters and the overlay state are in [`super::overlay`].

use std::collections::HashSet;

use serde_json::Value;

use super::base::{qty, BaseSets, QSet, Quantity};
use super::jsval::{js_to_number, json_number, json_to_js_string};
use super::overlay::{Op, Overlay, QuantMut};
use super::base::{pvt, Prop};
use super::entities::is_entity_name;
use super::wire::{MutationKind, MutationLog};

impl Overlay {
    /// `setQuantity`.
    pub(crate) fn set_quantity(&mut self, base: &mut BaseSets<'_, '_>, e: u32, set: &str, quantity: Quantity, names_unit: bool) {
        let in_base = base.qsets(e).iter().any(|q| q.name == set);
        let in_new = self.new_qsets.get(&e).is_some_and(|s| s.iter().any(|q| q.name == set));
        if !in_base && !in_new {
            self.put_new_qset(e, QSet { name: set.to_string(), source: None, quantities: vec![quantity.clone()] });
        } else if in_new {
            let qset = self.new_qsets.get_mut(&e).and_then(|s| s.iter_mut().find(|q| q.name == set)).expect("checked");
            match qset.quantities.iter_mut().find(|q| q.name == quantity.name) {
                Some(slot) => *slot = quantity.clone(),
                None => qset.quantities.push(quantity.clone()),
            }
        }
        self.set_quant(e, set, &quantity.name, QuantMut { op: Op::Set, value: Some(quantity.value), quantity_type: Some(quantity.ty), names_unit });
        self.touch(e, set, true);
    }

    /// `createQuantitySet`.
    pub(crate) fn create_quantity_set(&mut self, e: u32, set: &str, members: &[Value]) {
        let mut quantities = Vec::new();
        for m in members {
            let name = m.get("name").map(json_to_js_string).unwrap_or_else(|| "undefined".to_string());
            let value = m.get("value").map(js_to_number).unwrap_or(f64::NAN);
            let ty = m.get("quantityType").and_then(json_number).map_or(qty::COUNT, |n| n as u8);
            quantities.push(Quantity { name, ty, value });
        }
        self.put_new_qset(e, QSet { name: set.to_string(), source: None, quantities: quantities.clone() });
        for q in quantities {
            self.set_quant(e, set, &q.name, QuantMut { op: Op::Set, value: Some(q.value), quantity_type: Some(q.ty), names_unit: false });
        }
        self.touch(e, set, true);
    }

    /// `deleteQuantity` plus the replay's `ensureQuantityDeletion`: the DELETE
    /// marker and the history record survive even when the member exists in
    /// neither the base nor the session.
    pub(crate) fn delete_quantity(&mut self, base: &mut BaseSets<'_, '_>, e: u32, set: &str, name: &str) {
        let in_base = base.qsets(e).iter().any(|q| q.name == set && q.quantities.iter().any(|x| x.name == name));
        let in_new = self
            .new_qsets
            .get(&e)
            .and_then(|s| s.iter().find(|q| q.name == set))
            .is_some_and(|q| q.quantities.iter().any(|x| x.name == name));
        if in_base || in_new {
            if in_base {
                self.set_quant(e, set, name, QuantMut { op: Op::Delete, value: None, quantity_type: None, names_unit: false });
            } else {
                self.drop_quant(e, set, name);
            }
            let emptied = match self.new_qsets.get_mut(&e).and_then(|s| s.iter_mut().find(|q| q.name == set)) {
                Some(q) => {
                    q.quantities.retain(|x| x.name != name);
                    q.quantities.is_empty()
                }
                None => false,
            };
            if emptied {
                self.remove_new_qset(e, set);
            }
        }
        self.set_quant(e, set, name, QuantMut { op: Op::Delete, value: None, quantity_type: None, names_unit: false });
        self.touch(e, set, true);
    }

    /// Whether the log has given the set `id` a name so far.
    fn renames(&self, id: u32) -> bool {
        let slot = ifc_lite_core::slot::IfcElementQuantity::NAME.index();
        self.attributes.get(&id).is_some_and(|a| a.iter().any(|(name, _)| name == "Name"))
            || self.positional.get(&id).is_some_and(|a| a.iter().any(|(index, _)| *index == slot))
    }

    /// `deleteQuantitySet`, plus the replay's unconditional mask.
    pub(crate) fn delete_quantity_set(&mut self, base: &mut BaseSets<'_, '_>, e: u32, set: &str) {
        if let Some(removed) = self.remove_new_qset(e, set) {
            for q in removed.quantities {
                self.drop_quant(e, set, &q.name);
            }
        }
        for qset in base.qsets(e) {
            if qset.name != set {
                continue;
            }
            self.deleted_qsets.insert((e, set.to_string()));
            if let Some(id) = qset.source.filter(|id| !self.renames(*id)) {
                self.deleted_before_rename.insert((e, id));
            }
            for q in qset.quantities {
                self.set_quant(e, set, &q.name, QuantMut { op: Op::Delete, value: None, quantity_type: None, names_unit: false });
            }
        }
        self.deleted_qsets.insert((e, set.to_string()));
        self.touch(e, set, true);
    }
}

/// Why a log cannot be applied by this writer.
#[derive(Debug)]
pub(crate) struct Unsupported(pub(crate) String);

/// `applyMutationsBatch`.
///
/// The log's `newEntities` are restored first, as a host following
/// `importMutations`' documented recovery flow calls `restoreNewEntity` before
/// replaying. A `CREATE_ENTITY` record whose payload is missing is refused:
/// the replay would drop it and every record against its id, writing a file
/// without the entity.
pub(crate) fn replay(
    log: &MutationLog,
    base: &mut BaseSets<'_, '_>,
) -> Result<(Overlay, Vec<String>), Unsupported> {
    validate_active_mutations(log)?;
    let mut o = Overlay::default();
    let mut warnings: Vec<String> = Vec::new();
    for entity in &log.new_entities {
        o.restore(entity.clone());
    }
    if let Some(m) = log.active_mutations().find(|m| m.kind == MutationKind::CreateEntity && !o.is_created(m.entity_id)) {
        return Err(Unsupported(format!(
            "CREATE_ENTITY #{} carries no payload in `newEntities` (MutablePropertyView.getNewEntities()); the entity and every edit recorded against it would be lost",
            m.entity_id
        )));
    }
    let skipped_creates: HashSet<u32> =
        log.active_mutations().filter(|m| m.kind == MutationKind::CreateEntity).map(|m| m.entity_id).collect();
    for m in log.active_mutations() {
        let e = m.entity_id;
        if m.kind != MutationKind::CreateEntity && skipped_creates.contains(&e) && !o.is_created(e) {
            continue;
        }
        let set = m.pset_name.as_deref().filter(|s| !s.is_empty());
        let name = m.prop_name.as_deref().filter(|s| !s.is_empty());
        match m.kind {
            MutationKind::CreateProperty | MutationKind::UpdateProperty => {
                if let (Some(set), Some(name), Some(value)) = (set, name, m.new_value.as_ref()) {
                    let ty = m.value_type.map_or(pvt::STRING, |t| t as u8);
                    // `applyMutationsBatch` hands `mutation.unit` to `setProperty`.
                    let prop = Prop { name: name.to_string(), ty, value: value.clone(), unit: m.unit.clone(), data_type: m.data_type.clone() };
                    o.set_property(base, e, set, prop).map_err(Unsupported)?;
                }
            }
            MutationKind::DeleteProperty => {
                if let (Some(set), Some(name)) = (set, name) {
                    o.delete_property(base, e, set, name).map_err(Unsupported)?;
                }
            }
            MutationKind::DeletePropertySet => {
                if let Some(set) = set {
                    o.delete_property_set(base, e, set).map_err(Unsupported)?;
                }
            }
            MutationKind::DeleteQuantitySet => {
                if let Some(set) = set {
                    o.delete_quantity_set(base, e, set);
                }
            }
            MutationKind::DeleteQuantity => {
                if let (Some(set), Some(name)) = (set, name) {
                    o.delete_quantity(base, e, set, name);
                }
            }
            MutationKind::CreateQuantity | MutationKind::UpdateQuantity => match (set, name, m.new_value.as_ref()) {
                (Some(set), Some(name), Some(value)) => {
                    let ty = m.quantity_type.map_or(qty::COUNT, |t| t as u8);
                    let quantity = Quantity { name: name.to_string(), ty, value: js_to_number(value) };
                    o.set_quantity(base, e, set, quantity, m.unit.is_some());
                }
                (Some(set), _, Some(Value::Array(members))) if m.kind == MutationKind::CreateQuantity => {
                    o.create_quantity_set(e, set, members);
                }
                _ => {}
            },
            MutationKind::UpdateAttribute => {
                if let (Some(attr), Some(value)) = (m.attribute_name.as_deref().filter(|a| !a.is_empty()), m.new_value.as_ref()) {
                    let text = json_to_js_string(value);
                    if attr == "Name" {
                        warn_set_rename(&mut o, base, e, &mut warnings, |o| o.set_attribute(e, attr, text));
                    } else {
                        o.set_attribute(e, attr, text);
                    }
                }
            }
            MutationKind::CreatePropertySet => {
                if let (Some(set), Some(Value::Array(members))) = (set, m.new_value.as_ref()) {
                    o.create_property_set(base, e, set, members).map_err(Unsupported)?;
                }
            }
            MutationKind::UpdatePositionalAttribute => {
                let attr = m.attribute_name.as_deref().unwrap_or("");
                let Some(index) = attr.strip_prefix('@') else { continue };
                let index = js_to_number(&Value::String(index.to_string()));
                if !(index.is_finite() && index.fract() == 0.0 && index >= 0.0) {
                    continue;
                }
                if let Some(value) = m.new_value.as_ref() {
                    let slot = index as usize;
                    if slot == ifc_lite_core::slot::IfcPropertySet::NAME.index() {
                        warn_set_rename(&mut o, base, e, &mut warnings, |o| o.set_positional(e, slot, value.clone()));
                    } else {
                        o.set_positional(e, slot, value.clone());
                    }
                }
            }
            MutationKind::UpdateEntityType => {
                let new_type = m.entity_type.clone().or_else(|| m.new_value.as_ref().and_then(Value::as_str).map(str::to_string));
                let Some(new_type) = new_type.filter(|t| !t.is_empty()) else { continue };
                let trimmed = new_type.trim();
                if !is_entity_name(trimmed) {
                    return Err(Unsupported(format!(
                        "setEntityType: \"{new_type}\" is not a recognizable IFC entity name (entity #{e})"
                    )));
                }
                o.set_retype(e, trimmed.to_string(), m.predefined_type.clone());
            }
            // Restored from `newEntities` before the loop; one without a
            // payload was refused there.
            MutationKind::CreateEntity => {}
            MutationKind::DeleteEntity => o.delete_entity(e),
            // Refused before the loop.
            MutationKind::Unknown => {}
        }
    }
    Ok((o, warnings))
}

fn validate_active_mutations(log: &MutationLog) -> Result<(), Unsupported> {
    if let Some(m) = log.active_mutations().find(|m| m.kind == MutationKind::Unknown) {
        // `applyMutationsBatch` warns and skips a type it does not know, so
        // the TypeScript save writes the file without that edit. A native
        // save refuses instead: the record could be an edit a newer producer
        // made, and dropping it is silent data loss.
        return Err(Unsupported(format!(
            "a mutation of an unrecognised `type` (entity #{}) cannot be applied",
            m.entity_id
        )));
    }
    if let Some(m) = log.active_mutations().find(|m| {
        m.property_rename == Some(true)
            || m.renamed_path.as_ref().is_some_and(|v| !v.is_null())
            || m.rename_removal.as_ref().is_some_and(|v| !matches!(v, Value::Null | Value::Bool(false)))
    }) {
        // Property and property-set renames rely on live overlay provenance to
        // preserve source records and units; refuse rather than flatten them.
        return Err(Unsupported(format!(
            "property/property-set rename mutations (entity #{}) are not yet supported by the native STEP log writer",
            m.entity_id
        )));
    }
    if let Some(m) = log.active_mutations().find(|m| {
        m.kind == MutationKind::UpdateAttribute && m.new_value.as_ref().is_some_and(Value::is_null)
    }) {
        // `setAttribute(id, name, null)` leaves a value the TypeScript
        // exporter cannot serialize (it throws), and `importMutations` drops
        // the record. Neither writes a file carrying the edit, so neither
        // does this one: refused, not silently skipped. `''` clears a slot.
        return Err(Unsupported(format!(
            "UPDATE_ATTRIBUTE {} on entity #{} has a null newValue, which has no STEP spelling; clear an attribute with an empty string",
            m.attribute_name.as_deref().unwrap_or("?"),
            m.entity_id
        )));
    }
    Ok(())
}

fn pending_members_for_set(o: &Overlay, entity: u32, quantity: bool, set: &str) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    let mut add = |n: &str| if !names.iter().any(|x| x == n) { names.push(n.to_string()); };
    if quantity {
        for (s, m) in o.quant_keys.get(&entity).into_iter().flatten() {
            if s == set && o.quants.contains_key(&(entity, s.clone(), m.clone())) { add(m); }
        }
        for q in o.new_qsets.get(&entity).and_then(|l| l.iter().find(|q| q.name == set)).into_iter().flat_map(|q| &q.quantities) { add(&q.name); }
    } else {
        for (s, m) in o.prop_keys.get(&entity).into_iter().flatten() {
            if s == set && o.props.contains_key(&(entity, s.clone(), m.clone())) { add(m); }
        }
        for p in o.new_psets.get(&entity).and_then(|l| l.iter().find(|p| p.name == set)).into_iter().flat_map(|p| &p.properties) { add(&p.name); }
    }
    names.sort();
    names
}

fn live_set_name(base: &BaseSets<'_, '_>, o: &Overlay, record: u32) -> Option<(bool, String)> {
    let (ty, attrs) = base.raw_entity(record)?;
    let quantity = match ty.as_str() { "IFCPROPERTYSET" => false, "IFCELEMENTQUANTITY" => true, _ => return None };
    let slot = ifc_lite_core::slot::IfcPropertySet::NAME.index();
    let file_name = attrs.get(slot).and_then(super::jsval::JsVal::as_str).unwrap_or("");
    let name = if let Some((_, val)) = o.positionals(record).iter().find(|(s, _)| *s == slot) {
        val.as_str().map_or_else(String::new, |s| {
            let t = s.trim();
            let is_ref = t.strip_prefix('#').is_some_and(|r| !r.is_empty() && r.bytes().all(|b| b.is_ascii_digit()));
            let is_enum = t.len() >= 3 && t.starts_with('.') && t.ends_with('.') && t[1..t.len() - 1].bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
            if t == "$" || t == "*" || is_ref || is_enum { String::new() } else { s.to_string() }
        })
    } else if let Some((_, val)) = o.attributes.get(&record).and_then(|a| a.iter().find(|(n, _)| n == "Name")) {
        if val == "$" { String::new() } else { val.clone() }
    } else { file_name.to_string() };
    Some((quantity, name))
}

fn filter_claimed(base: &BaseSets<'_, '_>, o: &Overlay, entity: u32, quantity: bool, set_name: &str, record: u32, pending: Vec<String>) -> Vec<String> {
    let list_slot = if quantity { ifc_lite_core::slot::IfcElementQuantity::QUANTITIES.index() } else { ifc_lite_core::slot::IfcPropertySet::HAS_PROPERTIES.index() };
    let (mut first_id, mut owner_of, mut record_members) = (None, std::collections::HashMap::<String, u32>::new(), HashSet::<String>::new());
    for sid in base.attached_set_ids(entity) {
        if o.tombstones.contains(&sid) || !live_set_name(base, o, sid).is_some_and(|(q, n)| q == quantity && n == set_name) { continue; }
        first_id.get_or_insert(sid);
        let Some(super::jsval::JsVal::Arr(items)) = base.raw_entity(sid).and_then(|(_, a)| a.into_iter().nth(list_slot)) else { continue };
        for id in items.iter().filter_map(|i| i.as_num().map(|n| n as u32)).filter(|id| !o.tombstones.contains(id)) {
            let Some(m) = base.raw_entity(id).and_then(|(_, a)| a.first()?.as_str().filter(|s| !s.is_empty()).map(str::to_string)) else { continue };
            if sid == record { record_members.insert(m.clone()); }
            owner_of.entry(m).or_insert(sid);
        }
    }
    pending.into_iter().filter(|m| owner_of.get(m).map_or_else(|| record_members.contains(m) || first_id == Some(record), |&own| own == record)).collect()
}

/// Emit the exact same warning string as TS `formatRenameWarning` when a replayed set rename leaves pending edits.
fn warn_set_rename(o: &mut Overlay, base: &BaseSets<'_, '_>, record: u32, warnings: &mut Vec<String>, edit: impl FnOnce(&mut Overlay)) {
    if o.tombstones.contains(&record) || (o.prop_keys.is_empty() && o.quant_keys.is_empty() && o.new_psets.is_empty() && o.new_qsets.is_empty() && o.deleted_psets.is_empty() && o.deleted_qsets.is_empty()) {
        edit(o); return;
    }
    let Some((quantity, before)) = live_set_name(base, o, record) else { edit(o); return; };
    let mut entities: Vec<u32> = o.prop_keys.keys().chain(o.quant_keys.keys()).chain(o.new_psets.keys()).chain(o.new_qsets.keys()).copied()
        .chain(o.deleted_psets.iter().chain(&o.deleted_qsets).map(|(e, _)| *e)).collect();
    entities.sort_unstable();
    entities.dedup();
    let owners: Vec<(u32, Vec<String>)> = entities.into_iter().filter(|&e| base.attached_set_ids(e).contains(&record))
        .map(|e| { let p = pending_members_for_set(o, e, quantity, &before); (e, filter_claimed(base, o, e, quantity, &before, record, p)) }).collect();
    edit(o);
    let Some((_, after)) = (!owners.is_empty()).then(|| live_set_name(base, o, record)).flatten() else { return };
    if after == before { return; }
    let target = if after.is_empty() { "\"\"".to_string() } else { format!("\"{after}\"") };
    let deleted = if quantity { &o.deleted_qsets } else { &o.deleted_psets };
    let mut push = |msg: String| if !warnings.contains(&msg) { warnings.push(msg); };
    for (entity, src_members) in owners {
        if deleted.contains(&(entity, before.clone())) {
            push(format!("Renamed set \"{before}\" (#{record}) to {target}, leaving a pending set deletion on #{entity} under \"{before}\"."));
        } else if !src_members.is_empty() {
            push(format!("Renamed set \"{before}\" (#{record}) to {target}, leaving pending edits ({}) on #{entity} under \"{before}\".", src_members.join(", ")));
        }
        if !after.is_empty() {
            if deleted.contains(&(entity, after.clone())) {
                push(format!("Renamed set \"{before}\" (#{record}) to {target}, leaving a pending set deletion on #{entity} under \"{after}\"."));
            } else {
                let members = pending_members_for_set(o, entity, quantity, &after);
                if !members.is_empty() {
                    push(format!("Renamed set \"{before}\" (#{record}) to {target}, leaving pending edits ({}) on #{entity} under \"{after}\".", members.join(", ")));
                }
            }
        }
    }
}

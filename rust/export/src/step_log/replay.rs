// SPDX-License-Identifier: MPL-2.0
//! The quantity setters of the replay, and `applyMutationsBatch` itself; the
//! property setters and the overlay state are in [`super::overlay`].

use std::collections::{BTreeMap, HashMap, HashSet};

use serde_json::Value;

use super::attrs::{attr_index, named_attribute};
use super::counts::WriteAs;
use super::values::positional_override;
use super::ref_lists::{list_value, named_list};
use super::base::{qty, BaseSets, QSet, Quantity};
use super::jsval::{js_to_number, json_number, json_to_js_string};
use super::overlay::{Op, Overlay, QuantMut};
use super::base::{pvt, Prop};
use super::entities::is_entity_name;
use super::wire::{LogMutation, MutationKind, MutationLog};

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

/// The log's `newEntities` are restored first, as a host following
/// `importMutations`' documented recovery flow calls `restoreNewEntity` before
/// replaying. A `CREATE_ENTITY` record whose payload is missing is refused:
/// the replay would drop it and every record against its id, writing a file
/// without the entity.
fn prepare_overlay(log: &MutationLog) -> Result<(Overlay, HashSet<u32>), Unsupported> {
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
    let mut o = Overlay::default();
    for entity in &log.new_entities {
        o.restore(entity.clone());
    }
    if let Some(m) = log.active_mutations().find(|m| m.kind == MutationKind::CreateEntity && !o.is_created(m.entity_id)) {
        return Err(Unsupported(format!(
            "CREATE_ENTITY #{} carries no payload in `newEntities` (MutablePropertyView.getNewEntities()); the entity and every edit recorded against it would be lost",
            m.entity_id
        )));
    }
    let creation_ids: HashSet<u32> =
        log.active_mutations().filter(|m| m.kind == MutationKind::CreateEntity).map(|m| m.entity_id).collect();
    o.pending_creates.clone_from(&creation_ids);
    Ok((o, creation_ids))
}

type MovedValues = BTreeMap<(u32, String), (usize, Value)>;

/// Serialization order is named then positional. A refused positional
/// override needs the still-writable named edit under it for that pass.
fn keep_named(target: &str, name: &str, index: usize, prior: &str, value: &Value, to: WriteAs) -> bool {
    if attr_index(target, name, to.schema) != Some(index) {
        return false;
    }
    let Ok(Some(token)) = named_attribute(target, name, index, prior, "$", to, &mut Vec::new(), &mut None) else {
        return false;
    };
    matches!(positional_override(target, index, value, &token, to, &mut Vec::new(), &mut None), Ok(None))
}

/// A named edit displaces the positional edit of the same slot. Keep the
/// last writable value if the final class will refuse the new text.
fn apply_named_attribute(
    o: &mut Overlay,
    base: &BaseSets<'_, '_>,
    m: &LogMutation,
    final_types: &HashMap<u32, String>,
    earlier: &mut MovedValues,
) {
    let e = m.entity_id;
    if let (Some(attr), Some(value)) = (m.attribute_name.as_deref().filter(|a| !a.is_empty()), m.new_value.as_ref()) {
        let text = json_to_js_string(value);
        let previous = o.attributes.get(&e)
            .and_then(|entries| entries.iter().find(|(name, _)| name == attr));
        let class = (o.positional.contains_key(&e) || previous.is_some())
            .then(|| base.attribute_class(o, e)).flatten();
        if let Some((kind, schema)) = class {
            let current = attr_index(&kind, attr, schema);
            let mut displaced = None;
            if let (Some(index), Some(slots)) = (current, o.positional.get_mut(&e)) {
                if let Some(at) = slots.iter().position(|(slot, _)| *slot == index) {
                    displaced = Some(slots.remove(at).1);
                }
                if slots.is_empty() {
                    o.positional.remove(&e);
                }
            }
            let target = final_types.get(&e).unwrap_or(&kind);
            let slot = attr_index(target, attr, schema);
            let key = (e, attr.to_owned());
            // Only Ok(None) is a refusal. An unwritable value remains an
            // error for the writer unless a later edit replaces it.
            let refused = slot.filter(|&i| matches!(
                named_attribute(target, attr, i, &text, "$", WriteAs::own(schema), &mut Vec::new(), &mut None),
                Ok(None)
            ));
            if let Some(i) = refused {
                let prior = displaced.filter(|v| {
                    v.is_array() || v.is_null() || matches!(v.as_str(), Some("$" | "*"))
                        || named_list(target, i, schema, &text).is_none()
                }).or_else(|| {
                    let (_, value) = previous?;
                    named_list(target, i, schema, value)?.ok().map(|token| list_value(&token))
                });
                if let Some(value) = prior {
                    // Live property guards read the overlay between log rows.
                    // Only a retype to a different slot needs delayed placement.
                    if current == Some(i) {
                        earlier.remove(&key);
                        o.set_positional(e, i, value);
                    } else {
                        earlier.insert(key, (i, value));
                    }
                }
            } else {
                earlier.remove(&key);
            }
        }
        o.set_attribute(e, attr, text);
    }
}

/// `applyMutationsBatch`.
pub(crate) fn replay(
    log: &MutationLog,
    base: &mut BaseSets<'_, '_>,
) -> Result<Overlay, Unsupported> {
    let (mut o, creation_ids) = prepare_overlay(log)?;
    // A displaced positional value follows the name that displaced it. Its
    // eligibility and destination depend on the class at save time (#15337).
    let final_types: HashMap<_, _> = log.active_mutations()
        .filter(|m| m.kind == MutationKind::UpdateEntityType)
        .filter_map(|m| {
            let name = m.entity_type.as_deref().or_else(|| m.new_value.as_ref()?.as_str())?;
            (!name.is_empty()).then(|| (m.entity_id, name.trim().to_ascii_uppercase()))
        }).collect();
    let mut earlier = BTreeMap::new();
    for m in log.active_mutations() {
        let e = m.entity_id;
        if m.kind != MutationKind::CreateEntity && creation_ids.contains(&e) && !o.is_created(e) {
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
            MutationKind::UpdateAttribute => apply_named_attribute(&mut o, base, m, &final_types, &mut earlier),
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
                    let index = index as usize;
                    let named_class = o.attributes.contains_key(&e)
                        .then(|| base.attribute_class(&o, e)).flatten();
                    if let (Some((kind, schema)), Some(names)) = (named_class, o.attributes.get_mut(&e)) {
                        let target = final_types.get(&e).unwrap_or(&kind);
                        names.retain(|(name, prior)| {
                            if attr_index(&kind, name, schema) != Some(index) {
                                return true;
                            }
                            let keep = keep_named(target, name, index, prior, value, WriteAs::own(schema));
                            if !keep {
                                earlier.remove(&(e, name.clone()));
                            }
                            keep
                        });
                        if names.is_empty() {
                            o.attributes.remove(&e);
                        }
                    }
                    o.set_positional(e, index, value.clone());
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
            MutationKind::CreateEntity => {
                // The payload was restored for references and write order. Its
                // relationships start affecting set ownership at this row.
                // The property cache follows that visibility independently of
                // the index of edited relationships, whose records are unchanged.
                o.pending_creates.remove(&e);
            }
            MutationKind::DeleteEntity => o.delete_entity(e),
            // Refused before the loop.
            MutationKind::Unknown => {}
        }
    }
    // Keep the refused edit for its warning. A real positional edit of
    // the destination slot takes precedence over the recovered value.
    for ((e, _), (index, value)) in earlier {
        if !o.tombstones.contains(&e) && !o.positional.get(&e).is_some_and(|slots| slots.iter().any(|(i, _)| *i == index)) {
            o.set_positional(e, index, value);
        }
    }
    Ok(o)
}

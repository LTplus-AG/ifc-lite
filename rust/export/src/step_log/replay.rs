// SPDX-License-Identifier: MPL-2.0
//! The quantity setters of the replay, and `applyMutationsBatch` itself; the
//! property setters and the overlay state are in [`super::overlay`].

use std::collections::{BTreeMap, HashMap, HashSet};

use serde_json::Value;

use super::attrs::{attr_index, has, mask_column, named_attribute, row, schema_names};
use super::counts::{negative_named_slot, negative_positional_slot, WriteAs};
use super::values::{positional_override, Unwritable};
use super::retype::leave_slot;
use super::ref_lists::{list_value, named_list};
use super::base::{pvt, qty, BaseSets, Prop, QSet, Quantity};
use super::deleted_set_records::add_deleted_set_record_ids;
use super::jsval::{js_to_number, json_number, json_to_js_string};
use super::overlay::{Op, Overlay, QuantMut};
use super::entities::is_entity_name;
use super::wire::{LogMutation, MutationKind, MutationLog};

fn del_quant() -> QuantMut {
    QuantMut { op: Op::Delete, value: None, quantity_type: None, unit: None, unit_removed: false, unit_si_scale: None }
}

impl Overlay {
    /// `setQuantity`.
    pub(crate) fn set_quantity(
        &mut self, base: &mut BaseSets<'_, '_>, e: u32, set: &str,
        quantity: Quantity, unit_removed: bool,
    ) {
        // A masked set must be recreated, not edited in place (#14918).
        let in_base = self.base_has_qset(base, e, set);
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
        let unit = (!unit_removed).then_some(quantity.unit).flatten();
        let row = QuantMut {
            op: Op::Set, value: Some(quantity.value), quantity_type: Some(quantity.ty),
            unit, unit_removed, unit_si_scale: quantity.unit_si_scale,
        };
        self.set_quant(e, set, &quantity.name, row);
        self.touch(e, set, true);
    }

    /// `createQuantitySet`.
    pub(crate) fn create_quantity_set(&mut self, e: u32, set: &str, members: &[Value]) {
        let mut quantities = Vec::new();
        for m in members {
            let name = m.get("name").map(json_to_js_string).unwrap_or_else(|| "undefined".to_string());
            let value = m.get("value").map(js_to_number).unwrap_or(f64::NAN);
            let ty = m.get("quantityType").and_then(json_number).map_or(qty::COUNT, |n| n as u8);
            let unit = m.get("unit").and_then(Value::as_str).map(str::to_string);
            quantities.push(Quantity {
                name, ty, value, unit, unit_si_scale: None, explicit_unit: None,
                explicit_unit_si_scale: None, explicit_unit_unresolved: false,
            });
        }
        self.put_new_qset(e, QSet { name: set.to_string(), source: None, quantities: quantities.clone() });
        for q in quantities {
            let row = QuantMut { op: Op::Set, value: Some(q.value), quantity_type: Some(q.ty), unit: q.unit, unit_removed: false, unit_si_scale: None };
            self.set_quant(e, set, &q.name, row);
        }
        self.touch(e, set, true);
    }

    /// `deleteQuantity` plus the replay's `ensureQuantityDeletion`: the DELETE
    /// marker and the history record survive even when the member exists in
    /// neither the base nor the session.
    pub(crate) fn delete_quantity(&mut self, base: &mut BaseSets<'_, '_>, e: u32, set: &str, name: &str) {
        let in_base = self.base_has_quantity(base, e, set, name);
        let in_new = self
            .new_qsets
            .get(&e)
            .and_then(|s| s.iter().find(|q| q.name == set))
            .is_some_and(|q| q.quantities.iter().any(|x| x.name == name));
        if in_base || in_new {
            if in_base { self.set_quant(e, set, name, del_quant()); } else { self.drop_quant(e, set, name); }
            let emptied = self.new_qsets.get_mut(&e).and_then(|s| s.iter_mut().find(|q| q.name == set)).is_some_and(|q| {
                q.quantities.retain(|x| x.name != name);
                q.quantities.is_empty()
            });
            if emptied { self.remove_new_qset(e, set); }
        }
        self.set_quant(e, set, name, del_quant());
        self.touch(e, set, true);
    }

    /// `deleteQuantitySet`, plus the replay's unconditional mask.
    pub(crate) fn delete_quantity_set(&mut self, base: &mut BaseSets<'_, '_>, e: u32, set: &str, recorded_ids: Option<&[u32]>) {
        self.remove_new_qset(e, set);
        self.drop_set_quants(e, set);
        let bound_ids: Vec<u32> = recorded_ids.map_or_else(|| base.live_qset_ids(self, e, set).into_iter().filter(|&id| !self.is_qset_deleted(e, set, Some(id))).collect(), <[u32]>::to_vec);
        if !bound_ids.is_empty() {
            add_deleted_set_record_ids(&mut self.deleted_qset_records, e, set, &bound_ids);
            for id in bound_ids { if !self.renames(id) { self.deleted_before_rename.insert((e, id)); } }
        } else if recorded_ids.is_none() {
            let quants: Vec<_> = base.qsets(e).into_iter().filter(|s| s.name == set && !self.is_qset_deleted(e, &s.name, s.source)).flat_map(|s| s.quantities).collect();
            for q in quants { self.set_quant(e, set, &q.name, del_quant()); }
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
    o.hold_creations(log);
    Ok((o, creation_ids))
}

type MovedValues = BTreeMap<(u32, String), (usize, Value)>;

// Recover the last writable edit on Ok(None), except for negative quantities:
// the TS overlay drops the prior scalar, leaving the source or creation value (#14820).
struct Slot<'a> {
    class: &'a str,
    index: usize,
    to: WriteAs,
}

impl Slot<'_> {
    fn named(&self, name: &str, text: &str) -> Result<Option<String>, Unwritable> {
        named_attribute(self.class, name, self.index, text, "$", self.to, &mut Vec::new(), &mut None)
    }

    fn positional(&self, value: &Value, current: &str) -> Result<Option<String>, Unwritable> {
        positional_override(self.class, self.index, value, current, self.to, &mut Vec::new(), &mut None)
    }

    fn prior_value(&self, name: &str, displaced: Option<Value>, previous: Option<&str>) -> Option<Value> {
        if let Some(value) = displaced {
            let writable = if row(self.class).is_some_and(|r| has(r.2.aggregates[mask_column(self.to.schema)], self.index)) {
                value.is_array() || value.is_null() || matches!(value.as_str(), Some("$" | "*"))
            } else {
                !matches!(self.positional(&value, "$"), Ok(None))
            };
            if writable { return Some(value); }
        }
        let text = previous?;
        if let Some(list) = named_list(self.class, self.index, self.to.schema, text) {
            return list.ok().map(|token| list_value(&token));
        }
        let token = self.named(name, text).ok()??;
        // Keep the authored digits when rounding is deferred to export.
        [Value::from(text), Value::from(token.as_str())].into_iter().chain(super::select_authored::typed_markers([text, &token]))
            .find(|v| matches!(self.positional(v, "$"), Ok(Some(t)) if t == token))
    }

    fn prior_text(&self, name: &str, value: &Value) -> Option<String> {
        let token = self.positional(value, "$").ok()??;
        let text = if token == "$" { String::new() } else { json_to_js_string(value) };
        let matches_token = |v: &str| matches!(self.named(name, v), Ok(Some(t)) if t == token);
        if matches_token(&text) { Some(text) } else { matches_token(&token).then_some(token) }
    }
}

fn apply_named_attribute(
    o: &mut Overlay, base: &mut BaseSets<'_, '_>, m: &LogMutation,
    final_types: &HashMap<u32, String>, earlier: &mut MovedValues,
) {
    let e = m.entity_id;
    let Some(attr) = m.attribute_name.as_deref().filter(|a| !a.is_empty()) else { return };
    let Some(value) = m.new_value.as_ref() else { return };
    let rename = (attr == "Name").then(|| super::set_rename::capture_before_name_write(o, base, e)).flatten();
    let text = json_to_js_string(value);
    let previous = o.attributes.get(&e).and_then(|entries| entries.iter().find(|(name, _)| name == attr)).map(|(_, text)| text.clone());
    let class = (o.positional.contains_key(&e) || previous.is_some()).then(|| base.attribute_class(o, e)).flatten();
    if let Some((kind, schema)) = class {
        let current = attr_index(&kind, attr, schema);
        let displaced = current.and_then(|slot| o.remove_positional(e, slot));
        let target = final_types.get(&e).unwrap_or(&kind);
        let key = (e, attr.to_owned());
        let refused = attr_index(target, attr, schema)
            .filter(|&index| negative_named_slot(target, index, &text).is_none())
            .map(|index| Slot { class: target, index, to: WriteAs::own(schema) })
            .filter(|slot| matches!(slot.named(attr, &text), Ok(None)));
        if let Some(slot) = refused {
            if let Some(value) = slot.prior_value(attr, displaced, previous.as_deref()) {
                // Property guards need the retained value between log rows.
                if current == Some(slot.index) {
                    earlier.remove(&key);
                    o.set_positional(e, slot.index, value);
                } else {
                    earlier.insert(key, (slot.index, value));
                }
            }
        } else {
            earlier.remove(&key);
        }
    }
    o.set_attribute(e, attr, text);
    o.note_attachment_write(base, m);
    if let Some(cap) = rename { super::set_rename::migrate_after_name_write(o, base, cap); }
}

fn apply_positional_attribute(
    o: &mut Overlay, base: &mut BaseSets<'_, '_>, e: u32, index: usize, value: &Value,
    final_types: &HashMap<u32, String>, earlier: &mut MovedValues,
) {
    let rename = (index == 2).then(|| super::set_rename::capture_before_name_write(o, base, e)).flatten();
    let prior = o.positionals(e).iter().find(|(i, _)| *i == index);
    let mut kept = None;
    let class = (prior.is_some() || o.attributes.contains_key(&e) || o.retypes.get(&e).is_some_and(|(_, p)| p.is_some())).then(|| base.attribute_class(o, e)).flatten();
    if let Some((kind, schema)) = class {
        let target = final_types.get(&e).unwrap_or(&kind);
        let slot = Slot { class: target, index, to: WriteAs::own(schema) };
        let recover = negative_positional_slot(target, index, value).is_none();
        let fallback = prior.filter(|_| recover).and_then(|(_, old)| {
            let name = *schema_names(&kind, schema).get(index)?;
            if attr_index(target, name, schema) != Some(index) || !matches!(slot.positional(value, "$"), Ok(None)) {
                return None;
            }
            let text = slot.prior_text(name, old); // Not every SELECT value has a named spelling.
            kept = (text.is_none() && super::select_named::is_select_slot(target, index, schema) && !matches!(slot.positional(old, "$"), Ok(None))).then(|| old.clone());
            text.map(|text| (name, text))
        });
        if let Some(names) = o.attributes.get_mut(&e) {
            names.retain(|(name, text)| {
                if attr_index(&kind, name, schema) != Some(index) { return true; }
                earlier.remove(&(e, name.clone()));
                recover && attr_index(target, name, schema) == Some(index)
                    && matches!(slot.named(name, text), Ok(Some(token)) if matches!(slot.positional(value, &token), Ok(None)))
            });
            if names.is_empty() { o.attributes.remove(&e); }
        }
        if let Some((_, choice)) = o.retypes.get_mut(&e).filter(|_| attr_index(&kind, "PredefinedType", schema) == Some(index)) { *choice = None; }
        if let Some((name, text)) = fallback { o.set_attribute(e, name, text); }
    }
    o.set_positional_after(e, index, kept, value.clone());
    if let Some(cap) = rename { super::set_rename::migrate_after_name_write(o, base, cap); }
}

/// `applyMutationsBatch`.
pub(crate) fn replay(log: &MutationLog, base: &mut BaseSets<'_, '_>) -> Result<Overlay, Unsupported> {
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
                    let prop = Prop { name: name.to_string(), ty, value: value.clone(), unit: m.unit.clone(), unit_si_scale: None, data_type: m.data_type.clone() };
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
                    o.delete_property_set(base, e, set, m.deleted_record_ids()).map_err(Unsupported)?;
                }
            }
            MutationKind::DeleteQuantitySet => {
                if let Some(set) = set {
                    o.delete_quantity_set(base, e, set, m.deleted_record_ids());
                }
            }
            MutationKind::DeleteQuantity => {
                if let (Some(set), Some(name)) = (set, name) {
                    o.delete_quantity(base, e, set, name);
                }
            }
            MutationKind::CreateQuantity | MutationKind::UpdateQuantity => match (set, name, m.new_value.as_ref()) {
                (Some(set), Some(name), Some(value)) => {
                    super::quantity_unit_replay::apply_quantity_mutation(&mut o, base, set, name, value, m)
                        .map_err(Unsupported)?;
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
                    apply_positional_attribute(&mut o, base, e, index as usize, value, &final_types, &mut earlier);
                    o.note_attachment_write(base, m);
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
                leave_slot(&mut o, base, e, trimmed, m.predefined_type.as_deref());
                o.set_retype(e, trimmed.to_string(), m.predefined_type.clone());
            }
            MutationKind::CreateEntity => {
                o.begin_creation(base, m);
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
    o.settle_written(base);
    Ok(o)
}

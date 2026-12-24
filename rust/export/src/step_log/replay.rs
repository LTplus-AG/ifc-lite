// SPDX-License-Identifier: MPL-2.0
//! The quantity setters of the replay, and `applyMutationsBatch` itself; the
//! property setters and the overlay state are in [`super::overlay`].

use std::collections::HashSet;

use serde_json::Value;

use super::base::{qty, BaseSets, QSet, Quantity};
use super::jsval::{js_to_number, json_number, json_to_js_string};
use super::effective::qsets_for;
use super::overlay::{Overlay, QuantMut};
use super::quantity_units::UnitRequest;
use super::renamed_deletions::NAME_SLOT;
use super::base::{pvt, Prop};
use super::entities::is_entity_name;
use super::wire::{LogMutation, LogNewEntity, MutationKind};

/// `findQuantityInBaseSets`: the quantity in the first set of that name that has it.
fn find_quantity<'q>(sets: &'q [QSet], set: &str, name: &str) -> Option<&'q Quantity> {
    sets.iter().filter(|q| q.name == set).find_map(|q| q.quantities.iter().find(|x| x.name == name))
}

impl Overlay {
    /// `setQuantity`, and `setQuantityInFileUnit` for the unit of a record. `Err` for one this file cannot give back.
    pub(crate) fn set_quantity(
        &mut self,
        base: &mut BaseSets<'_, '_>,
        e: u32,
        set: &str,
        mut quantity: Quantity,
        unit: UnitRequest<'_>,
    ) -> Result<(), String> {
        let base_sets = base.qsets(self, e);
        let in_base = base_sets.iter().any(|q| q.name == set);
        let authored = self.new_qsets.get(&e).and_then(|s| s.iter().find(|q| q.name == set));
        let in_new = authored.is_some();
        let own = find_quantity(&base_sets, set, &quantity.name).filter(|_| !self.deleted_qsets.contains(&(e, set.to_string())));
        let before = match self.quants.get(&(e, set.to_string(), quantity.name.clone())) {
            Some(prior) if prior.unit_removed => (None, true),
            Some(QuantMut { unit: Some(unit), .. }) => (Some(unit.clone()), false),
            _ => (authored.and_then(|q| q.quantities.iter().find(|x| x.name == quantity.name)).and_then(|x| x.unit.clone()), false),
        };
        let (unit, unit_removed) = unit.settle(own, quantity.ty, before, &|| format!("\"{set}.{}\" on #{e}", quantity.name))?;
        quantity.unit = unit;
        if !in_base && !in_new {
            self.put_new_qset(e, QSet { name: set.to_string(), source: None, quantities: vec![quantity.clone()] });
        } else if in_new {
            let qset = self.new_qsets.get_mut(&e).and_then(|s| s.iter_mut().find(|q| q.name == set)).expect("checked");
            match qset.quantities.iter_mut().find(|q| q.name == quantity.name) {
                Some(slot) => *slot = quantity.clone(),
                None => qset.quantities.push(quantity.clone()),
            }
        }
        self.set_quant(e, set, &quantity.name, QuantMut::set(&quantity, unit_removed));
        self.touch(e, set, true);
        Ok(())
    }

    /// `createQuantitySet`.
    pub(crate) fn create_quantity_set(&mut self, e: u32, set: &str, members: &[Value]) {
        let mut quantities = Vec::new();
        for m in members {
            let name = m.get("name").map(json_to_js_string).unwrap_or_else(|| "undefined".to_string());
            let value = m.get("value").map(js_to_number).unwrap_or(f64::NAN);
            let ty = m.get("quantityType").and_then(json_number).map_or(qty::COUNT, |n| n as u8);
            let unit = m.get("unit").and_then(Value::as_str).map(str::to_string);
            quantities.push(Quantity { name, ty, value, unit, own: None });
        }
        self.put_new_qset(e, QSet { name: set.to_string(), source: None, quantities: quantities.clone() });
        for q in quantities {
            self.set_quant(e, set, &q.name, QuantMut::set(&q, false));
        }
        self.touch(e, set, true);
    }

    /// `deleteQuantity` plus the replay's `ensureQuantityDeletion`: the DELETE
    /// marker and the history record survive even when the member exists in
    /// neither the base nor the session.
    pub(crate) fn delete_quantity(&mut self, base: &mut BaseSets<'_, '_>, e: u32, set: &str, name: &str) {
        let in_base = base.qsets(self, e).iter().any(|q| q.name == set && q.quantities.iter().any(|x| x.name == name));
        let in_new = self
            .new_qsets
            .get(&e)
            .and_then(|s| s.iter().find(|q| q.name == set))
            .is_some_and(|q| q.quantities.iter().any(|x| x.name == name));
        if in_base || in_new {
            if in_base {
                self.set_quant(e, set, name, QuantMut::deleted());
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
        self.set_quant(e, set, name, QuantMut::deleted());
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
        for qset in base.qsets(self, e) {
            if qset.name != set {
                continue;
            }
            self.deleted_qsets.insert((e, set.to_string()));
            if let Some(id) = qset.source.filter(|id| !self.renames(*id)) {
                self.deleted_before_rename.insert((e, id));
            }
            for q in qset.quantities {
                self.set_quant(e, set, &q.name, QuantMut::deleted());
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
    mutations: &[LogMutation],
    new_entities: &[LogNewEntity],
    base: &mut BaseSets<'_, '_>,
) -> Result<Overlay, Unsupported> {
    if let Some(m) = mutations.iter().find(|m| m.kind == MutationKind::Unknown) {
        // `applyMutationsBatch` warns and skips a type it does not know, so
        // the TypeScript save writes the file without that edit. A native
        // save refuses instead: the record could be an edit a newer producer
        // made, and dropping it is silent data loss.
        return Err(Unsupported(format!(
            "a mutation of an unrecognised `type` (entity #{}) cannot be applied",
            m.entity_id
        )));
    }
    if let Some(m) = mutations.iter().find(|m| {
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
    if let Some(m) = mutations.iter().find(|m| {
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
    for entity in new_entities {
        o.restore(entity.clone());
    }
    if let Some(m) = mutations.iter().find(|m| m.kind == MutationKind::CreateEntity && !o.is_created(m.entity_id)) {
        return Err(Unsupported(format!(
            "CREATE_ENTITY #{} carries no payload in `newEntities` (MutablePropertyView.getNewEntities()); the entity and every edit recorded against it would be lost",
            m.entity_id
        )));
    }
    let skipped_creates: HashSet<u32> =
        mutations.iter().filter(|m| m.kind == MutationKind::CreateEntity).map(|m| m.entity_id).collect();
    for m in mutations {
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
                    // An early log does not name the kind: the value keeps the one it has.
                    let sets = if m.quantity_type.is_none() { qsets_for(&o, base, e) } else { Vec::new() };
                    let current = find_quantity(&sets, set, name);
                    let ty = m.quantity_type.map_or_else(|| current.map_or(qty::COUNT, |q| q.ty), |t| t as u8);
                    let quantity = Quantity { name: name.to_string(), ty, value: js_to_number(value), unit: None, own: None };
                    o.set_quantity(base, e, set, quantity, UnitRequest::of(m, current)).map_err(Unsupported)?;
                }
                (Some(set), _, Some(Value::Array(members))) if m.kind == MutationKind::CreateQuantity => {
                    o.create_quantity_set(e, set, members);
                }
                _ => {}
            },
            MutationKind::UpdateAttribute => {
                if let (Some(attr), Some(value)) = (m.attribute_name.as_deref().filter(|a| !a.is_empty()), m.new_value.as_ref()) {
                    let value = json_to_js_string(value);
                    if attr == "Name" {
                        o.rename(base, e, |o| o.set_attribute(e, attr, value));
                    } else {
                        o.set_attribute(e, attr, value);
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
                    let index = index as usize;
                    if index == NAME_SLOT {
                        o.rename(base, e, |o| o.set_positional(e, index, value.clone()));
                    } else {
                        o.set_positional(e, index, value.clone());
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
    Ok(o)
}

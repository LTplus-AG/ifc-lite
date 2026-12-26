// SPDX-License-Identifier: MPL-2.0
//! The quantity setters of the replay, and `applyMutationsBatch` itself; the
//! property setters and the overlay state are in [`super::overlay`].

use std::collections::{hash_map::Entry, HashMap};

use ifc_lite_core::slot;
use serde_json::Value;

use super::attrs::attr_index;
use super::base::{qty, BaseSets, QSet, Quantity};
use super::jsval::{js_to_number, json_number, json_to_js_string};
use super::overlay::{Op, Overlay, QuantMut};
use super::attachment_ownership::MemberEdit;
use super::refs::{named_type_pset_ids, positional_type_pset_ids, type_pset_id};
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

/// A relationship with ambiguous provenance already exists when replay starts.
/// Other entity classes still become visible at their first creation row.
fn creation_order(log: &MutationLog, overlay: &Overlay) -> HashMap<u32, Option<usize>> {
    const RELATION: &str = "IFCRELDEFINESBYPROPERTIES";
    let relationships: HashMap<_, _> = overlay.new_entities.iter()
        .filter(|body| body.entity_type.eq_ignore_ascii_case(RELATION))
        .map(|body| (body.express_id, body)).collect();
    let mut order = HashMap::new();
    for (at, row) in log.active_mutations().enumerate().filter(|(_, row)| row.kind == MutationKind::CreateEntity) {
        let entry = order.entry(row.entity_id);
        let Some(body) = relationships.get(&row.entity_id) else {
            entry.or_insert(Some(at));
            continue;
        };
        if let Some(token) = &body.creation_id {
            let position = entry.or_insert(None);
            if position.is_none() && !row.id.is_empty() && *token == row.id {
                *position = Some(at);
            }
        } else {
            match entry {
                Entry::Vacant(entry) => {
                    let matches = !row.id.is_empty() && row.attribute_name.as_deref()
                        .is_some_and(|name| name.eq_ignore_ascii_case(RELATION));
                    entry.insert(matches.then_some(at));
                }
                Entry::Occupied(mut entry) => { entry.insert(None); }
            }
        }
    }
    order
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
) -> Result<Overlay, Unsupported> {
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
    let creation_rows = creation_order(log, &o);
    o.pending_creates.extend(creation_rows.iter().filter_map(|(&id, at)| at.map(|_| id)));
    for (at, m) in log.active_mutations().enumerate() {
        let e = m.entity_id;
        if m.kind != MutationKind::CreateEntity && creation_rows.contains_key(&e) && !o.is_created(e) {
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
                    base.edit_attachment_member(&mut o, e, set, name.to_string(), MemberEdit::Set(prop.clone()));
                    o.set_property(base, e, set, prop).map_err(Unsupported)?;
                }
            }
            MutationKind::DeleteProperty => {
                if let (Some(set), Some(name)) = (set, name) {
                    base.edit_attachment_member(&mut o, e, set, name.to_string(), MemberEdit::Remove);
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
                    let index = o.positional.contains_key(&e)
                        .then(|| base.attribute_class(&o, e))
                        .flatten()
                        .and_then(|(kind, schema)| attr_index(&kind, attr, schema));
                    if let (Some(index), Some(slots)) = (index, o.positional.get_mut(&e)) {
                        slots.retain(|(slot, _)| *slot != index);
                        if slots.is_empty() {
                            o.positional.remove(&e);
                        }
                    }
                    let value = json_to_js_string(value);
                    let owners = if matches!(attr, "RelatedObjects" | "RelatingPropertyDefinition") {
                        base.edited_relation_owners(&o, e)
                    } else { Vec::new() };
                    let ids = (attr == "HasPropertySets").then(|| named_type_pset_ids(&value)).flatten();
                    let definition = (attr == "RelatingPropertyDefinition").then(|| type_pset_id(&value)).flatten();
                    let old_name = (attr == "Name").then(|| base.ownership_set_name(&o, e)).flatten();
                    o.set_attribute(e, attr, value);
                    if let Some(name) = old_name {
                        base.rename_attachment_set(&mut o, e, &name);
                    }
                    if let Some(ids) = ids {
                        base.restore_explicit_type_attachments(&mut o, e, ids);
                    }
                    if attr == "HasPropertySets" {
                        base.reconcile_attachments(&mut o, e);
                    }
                    if let Some(set) = definition {
                        base.restore_explicit_relationship_attachments(
                            &mut o, e, slot::IfcRelDefinesByProperties::RELATING_PROPERTY_DEFINITION.index(), &[set],
                        );
                    }
                    for owner in owners {
                        base.reconcile_attachments(&mut o, owner);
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
                    let named_class = o.attributes.contains_key(&e)
                        .then(|| base.attribute_class(&o, e)).flatten();
                    if let (Some((kind, schema)), Some(names)) = (named_class, o.attributes.get_mut(&e)) {
                        names.retain(|(name, _)| attr_index(&kind, name, schema) != Some(index));
                        if names.is_empty() {
                            o.attributes.remove(&e);
                        }
                    }
                    let related = slot::IfcRelDefinesByProperties::RELATED_OBJECTS.index();
                    let definition = slot::IfcRelDefinesByProperties::RELATING_PROPERTY_DEFINITION.index();
                    let owners = if index == related || index == definition {
                        base.edited_relation_owners(&o, e)
                    } else { Vec::new() };
                    let old_name = (index == slot::IfcPropertySet::NAME.index())
                        .then(|| base.ownership_set_name(&o, e)).flatten();
                    o.set_positional(e, index, value.clone());
                    if let Some(name) = old_name {
                        base.rename_attachment_set(&mut o, e, &name);
                    }
                    if index == slot::IfcTypeObject::HAS_PROPERTY_SETS.index() {
                        if let Some(ids) = positional_type_pset_ids(value) {
                            base.restore_explicit_type_attachments(&mut o, e, ids);
                        }
                        base.reconcile_attachments(&mut o, e);
                    }
                    if index == slot::IfcRelDefinesByProperties::RELATED_OBJECTS.index() {
                        if let Some(owners) = positional_type_pset_ids(value) {
                            base.restore_explicit_relationship_attachments(&mut o, e, index, &owners);
                        }
                    } else if index == slot::IfcRelDefinesByProperties::RELATING_PROPERTY_DEFINITION.index() {
                        if let Some(set) = value.as_str().and_then(type_pset_id) {
                            base.restore_explicit_relationship_attachments(&mut o, e, index, &[set]);
                        }
                    }
                    for owner in owners {
                        base.reconcile_attachments(&mut o, owner);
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
                let former_owners = base.edited_relation_owners(&o, e);
                o.set_retype(e, trimmed.to_string(), m.predefined_type.clone());
                let owners = base.edited_relation_owners(&o, e);
                base.restore_explicit_relationship_attachments(
                    &mut o, e, slot::IfcRelDefinesByProperties::RELATED_OBJECTS.index(), &owners,
                );
                for owner in former_owners {
                    base.reconcile_attachments(&mut o, owner);
                }
            }
            MutationKind::CreateEntity => {
                // The payload was restored for references and write order. Its
                // relationships start affecting set ownership at this row.
                // The property cache follows that visibility independently of
                // the index of edited relationships, whose records are unchanged.
                if creation_rows.get(&e) == Some(&Some(at)) {
                    o.pending_creates.remove(&e);
                    let owners = base.edited_relation_owners(&o, e);
                    base.restore_explicit_relationship_attachments(
                        &mut o, e, slot::IfcRelDefinesByProperties::RELATED_OBJECTS.index(), &owners,
                    );
                }
            }
            MutationKind::DeleteEntity => {
                let owners = base.edited_relation_owners(&o, e);
                o.delete_entity(e);
                for owner in owners {
                    base.reconcile_attachments(&mut o, owner);
                }
            }
            // Refused before the loop.
            MutationKind::Unknown => {}
        }
    }
    Ok(o)
}

// SPDX-License-Identifier: MPL-2.0
//! The entity-level setters of the replay: `restoreNewEntity`, `deleteEntity`
//! (with the overlay purge a created entity's deletion performs),
//! `setPositionalAttribute` and `setEntityType`.

use serde_json::Value;

use super::counts::WriteAs;
use super::overlay::Overlay;
use super::rounded::Rounded;
use super::values::attribute_slot;
use super::wire::LogNewEntity;

impl LogNewEntity {
    /// The authored line before any later edits, shared by replay and export,
    /// and what was noted in its slots.
    pub(crate) fn authored_line(&self, to: WriteAs) -> (String, Rounded) {
        let upper = self.entity_type.to_uppercase();
        let mut rounded = Rounded::default();
        let args = self.authored_slots(&upper, to, &mut rounded, &mut Vec::new());
        (format!("#{}={upper}({});", self.express_id, args.join(",")), rounded)
    }

    /// The payload, slot by slot, as class `upper`. Refused numeric slots become `$` and go to `rejected`.
    pub(crate) fn authored_slots(&self, upper: &str, to: WriteAs, rounded: &mut Rounded, rejected: &mut Vec<(usize, Value)>) -> Vec<String> {
        self.attributes
            .iter()
            .enumerate()
            .map(|(index, value)| {
                let mut bad = None;
                match rounded.slot(index, |notes| attribute_slot(upper, index, value, to, notes, &mut bad)) {
                    Some(token) => token,
                    None => {
                        if let Some(val) = bad {
                            rejected.push((index, val));
                        }
                        "$".to_string()
                    }
                }
            })
            .collect()
    }
}

impl Overlay {
    pub(crate) fn is_created(&self, id: u32) -> bool {
        self.new_entities.iter().any(|e| e.express_id == id)
    }

    pub(crate) fn created(&self, id: u32) -> Option<&LogNewEntity> {
        self.new_entities.iter().find(|e| e.express_id == id)
    }

    /// `restoreNewEntity`: `Map.set` (in place when the id is there).
    pub(crate) fn restore(&mut self, entity: LogNewEntity) {
        self.entity_revision += 1;
        self.tombstones.remove(&entity.express_id);
        self.next_allocated = self.next_allocated.max(entity.express_id);
        match self.new_entities.iter_mut().find(|e| e.express_id == entity.express_id) {
            Some(slot) => *slot = entity,
            None => self.new_entities.push(entity),
        }
    }

    /// `deleteEntity`.
    pub(crate) fn delete_entity(&mut self, id: u32) {
        self.entity_revision += 1;
        if let Some(at) = self.new_entities.iter().position(|e| e.express_id == id) {
            self.new_entities.remove(at);
            self.tombstones.insert(id);
            self.purge(id);
            return;
        }
        self.tombstones.insert(id);
    }

    /// `stashAndPurgeEntityOverlay`: everything the session recorded against a
    /// created entity goes with it, history included, so its set names no
    /// longer drive the exporter's grouping.
    fn purge(&mut self, id: u32) {
        for (set, name) in self.prop_keys.get(&id).cloned().unwrap_or_default() {
            self.drop_prop(id, &set, &name);
        }
        for (set, name) in self.quant_keys.get(&id).cloned().unwrap_or_default() {
            self.drop_quant(id, &set, &name);
        }
        self.attributes.remove(&id);
        self.attribute_order.retain(|e| *e != id);
        self.positional.remove(&id);
        self.retypes.remove(&id);
        self.retype_order.retain(|e| *e != id);
        self.new_psets.remove(&id);
        self.new_qsets.remove(&id);
        self.deleted_psets.retain(|(e, _)| *e != id);
        self.deleted_qsets.retain(|(e, _)| *e != id);
        self.history.retain(|t| t.entity != id);
    }

    /// `setPositionalAttribute`.
    pub(crate) fn set_positional(&mut self, id: u32, index: usize, value: Value) {
        self.entity_revision += 1;
        let slots = self.positional.entry(id).or_default();
        match slots.iter_mut().find(|(i, _)| *i == index) {
            Some(slot) => slot.1 = value,
            None => slots.push((index, value)),
        }
    }

    /// `setEntityType`'s overlay write.
    pub(crate) fn set_retype(&mut self, id: u32, new_type: String, predefined: Option<String>) {
        self.entity_revision += 1;
        // A class choice displaces the named edit. With no choice, keep
        // the last one, validating it as a named attribute on a new class.
        let mut choice = predefined.filter(|value| !value.is_empty());
        if choice.is_some() {
            if let Some(edits) = self.attributes.get_mut(&id) {
                edits.retain(|(name, _)| name != "PredefinedType");
            }
        } else if let Some((previous, Some(value))) = self.retypes.get(&id) {
            if previous.eq_ignore_ascii_case(&new_type) {
                choice = Some(value.clone());
            } else {
                self.set_attribute(id, "PredefinedType", value.clone());
            }
        }
        if self.retypes.insert(id, (new_type, choice)).is_none() {
            self.retype_order.push(id);
        }
    }

    /// Whether the session edited record `id` itself (other than deleting it).
    pub(crate) fn has_record_edits(&self, id: u32) -> bool {
        self.is_created(id) || self.attributes.contains_key(&id) || self.positional.contains_key(&id) || self.retypes.contains_key(&id)
    }

    /// The positional edits queued for `id`.
    pub(crate) fn positionals(&self, id: u32) -> &[(usize, Value)] {
        self.positional.get(&id).map(Vec::as_slice).unwrap_or(&[])
    }
}

/// `setEntityType`'s name check: `/^[Ii][Ff][Cc][A-Za-z][A-Za-z0-9_]*$/`.
pub(crate) fn is_entity_name(name: &str) -> bool {
    let b = name.as_bytes();
    b.len() >= 4
        && b[..3].eq_ignore_ascii_case(b"IFC")
        && b[3].is_ascii_alphabetic()
        && b[4..].iter().all(|c| c.is_ascii_alphanumeric() || *c == b'_')
}

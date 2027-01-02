// SPDX-License-Identifier: MPL-2.0
//! The entity-level setters of the replay: `restoreNewEntity`, `deleteEntity`
//! (with the overlay purge a created entity's deletion performs),
//! `setPositionalAttribute` and `setEntityType`.

use std::collections::HashMap;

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

    /// The payload, slot by slot, as class `upper`. Refused slots become `$` and go to `rejected`.
    pub(crate) fn authored_slots(&self, upper: &str, to: WriteAs, rounded: &mut Rounded, rejected: &mut Vec<(usize, String)>) -> Vec<String> {
        self.attributes
            .iter()
            .enumerate()
            .map(|(index, value)| {
                let mut reason = None;
                match rounded.slot(index, |notes| attribute_slot(upper, index, value, to, notes, &mut reason)) {
                    Some(token) => token,
                    None => {
                        if let Some(msg) = reason {
                            rejected.push((index, msg));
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
        self.deleted_pset_records.remove(&id);
        self.deleted_qset_records.remove(&id);
        self.history.retain(|t| t.entity != id);
    }

    /// `setPositionalAttribute`.
    pub(crate) fn set_positional(&mut self, id: u32, index: usize, value: Value) {
        self.set_positional_after(id, index, None, value);
    }

    /// `setPositionalAttribute` with a value its SELECT refuses, after `kept`, the last one it accepted
    /// (`earlierSelect`). Both are written in turn: `kept` lands, and the refused one leaves its warning.
    pub(crate) fn set_positional_after(&mut self, id: u32, index: usize, kept: Option<Value>, value: Value) {
        self.entity_revision += 1;
        let slots = self.positional.entry(id).or_default();
        let at = slots.iter().position(|(i, _)| *i == index).unwrap_or(slots.len());
        slots.retain(|(i, _)| *i != index);
        slots.splice(at..at, kept.into_iter().chain([value]).map(|v| (index, v)));
    }

    /// Removes the edits queued for slot `index`, a refused one with the one kept before it ([`take_positional`]).
    pub(crate) fn remove_positional(&mut self, id: u32, index: usize) -> Option<Value> {
        take_positional(&mut self.positional, id, index)
    }

    /// `setEntityType`'s overlay write.
    pub(crate) fn set_retype(&mut self, id: u32, new_type: String, predefined: Option<String>) {
        self.entity_revision += 1;
        // A class choice displaces the named edit. With no choice, keep
        // the last one, validating it as a named attribute on a new class.
        let mut choice = predefined.filter(|value| super::retype::has_class_choice(value));
        if choice.is_some() {
            if let Some(edits) = self.attributes.get_mut(&id) {
                edits.retain(|(name, _)| name != "PredefinedType");
                if edits.is_empty() {
                    self.attributes.remove(&id);
                }
            }
        } else if let Some((same, carried)) = self
            .retypes
            .get(&id)
            .and_then(|(prev, val)| val.as_ref().map(|v| (prev.eq_ignore_ascii_case(&new_type), v.clone())))
        {
            if same {
                choice = Some(carried);
            } else {
                self.set_attribute(id, "PredefinedType", carried);
            }
        }
        if self.retypes.insert(id, (new_type, choice)).is_none() {
            self.retype_order.push(id);
        }
    }

    /// Whether the log has given the set `id` a name so far.
    pub(super) fn renames(&self, id: u32) -> bool {
        let slot = ifc_lite_core::slot::IfcElementQuantity::NAME.index();
        self.attributes.get(&id).is_some_and(|a| a.iter().any(|(name, _)| name == "Name"))
            || self.positional.get(&id).is_some_and(|a| a.iter().any(|(index, _)| *index == slot))
    }

    /// Whether the session edited record `id` itself (other than deleting it).
    pub(crate) fn has_record_edits(&self, id: u32) -> bool {
        self.is_created(id) || self.attributes.contains_key(&id) || self.positional.contains_key(&id) || self.retypes.contains_key(&id)
    }

    /// The positional edits queued for `id`. A slot is in twice only where a refused value follows the one kept.
    pub(crate) fn positionals(&self, id: u32) -> &[(usize, Value)] {
        self.positional.get(&id).map(Vec::as_slice).unwrap_or(&[])
    }
}

/// Takes record `id`'s edits of slot `index` away and returns the first: the last writable one, if one was kept.
fn take_positional(positional: &mut HashMap<u32, Vec<(usize, Value)>>, id: u32, index: usize) -> Option<Value> {
    let slots = positional.get_mut(&id)?;
    let first = slots.iter().find(|(i, _)| *i == index).map(|(_, value)| value.clone());
    slots.retain(|(i, _)| *i != index);
    if slots.is_empty() {
        positional.remove(&id);
    }
    first
}

/// `setEntityType`'s name check: `/^[Ii][Ff][Cc][A-Za-z][A-Za-z0-9_]*$/`.
pub(crate) fn is_entity_name(name: &str) -> bool {
    let b = name.as_bytes();
    b.len() >= 4
        && b[..3].eq_ignore_ascii_case(b"IFC")
        && b[3].is_ascii_alphabetic()
        && b[4..].iter().all(|c| c.is_ascii_alphanumeric() || *c == b'_')
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    /// A refused value is queued after the one kept (#14996). Removing the slot takes both (#15380).
    #[test]
    fn removing_a_slot_queued_twice_leaves_neither_value() {
        let mut o = Overlay::default();
        o.set_positional_after(1, 2, Some(json!("kept")), json!("refused"));
        o.set_positional(1, 3, json!("other"));
        assert_eq!(o.positionals(1).len(), 3);
        assert_eq!(o.remove_positional(1, 2), Some(json!("kept")));
        assert_eq!(o.positionals(1), &[(3, json!("other"))]);
        assert_eq!(o.remove_positional(1, 2), None);
        assert_eq!(o.remove_positional(1, 3), Some(json!("other")));
        assert!(!o.has_record_edits(1), "no empty entry stays");
    }
}

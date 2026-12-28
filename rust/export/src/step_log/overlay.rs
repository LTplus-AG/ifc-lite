// SPDX-License-Identifier: MPL-2.0
//! Replaying a mutation log into the overlay state the TypeScript exporter
//! reads: the port of `applyMutationsBatch` and the `MutablePropertyView`
//! setters it dispatches into.
//!
//! The parity definition is "what `importMutations(log)` leaves in a view
//! wired like the viewer's". The exporter never reads the history's values:
//! it reads the OVERLAY (property / quantity / attribute maps), and the
//! history only to learn which set names an entity touched. So this replays
//! the setters for their effect on those maps, and re-records the history
//! entries they would push, because which records a setter pushes (a
//! `deleteProperty` of a property that does not exist pushes none) decides
//! whether a set is regenerated at all.
//!
//! JavaScript `Map`/`Set` iteration is insertion order, and two orders reach
//! the file: a set's properties, and the order new members are appended. The
//! per-entity containers below are therefore ordered vectors, not hash maps.

use std::collections::{HashMap, HashSet};

use serde_json::Value;

use super::base::{pvt, BaseSets, PSet, Prop, QSet};
use super::jsval::{json_number, json_to_js_string};

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Op {
    Set,
    Delete,
}

#[derive(Debug, Clone)]
pub(crate) struct PropMut {
    pub(crate) op: Op,
    pub(crate) value: Value,
    pub(crate) value_type: Option<u8>,
    pub(crate) unit: Option<String>,
    pub(crate) data_type: Option<String>,
}

#[derive(Debug, Clone)]
pub(crate) struct QuantMut {
    pub(crate) op: Op,
    pub(crate) value: Option<f64>,
    pub(crate) quantity_type: Option<u8>,
    /// The edit names a unit, so the record of the file does not say it (#14673).
    pub(crate) names_unit: bool,
}

/// A set-level history entry: which name an entity touched, and whether the
/// exporter files it under quantities (`CREATE/UPDATE/DELETE_QUANTITY`,
/// `DELETE_QUANTITY_SET`) or properties.
#[derive(Debug, Clone)]
pub(crate) struct Touched {
    pub(crate) entity: u32,
    pub(crate) set_name: String,
    pub(crate) quantity: bool,
}

/// A vector used as an insertion-ordered set.
fn ordered_insert<T: PartialEq>(v: &mut Vec<T>, item: T) {
    if !v.contains(&item) {
        v.push(item);
    }
}

#[derive(Default)]
pub(crate) struct Overlay {
    /// `(entity, set, member)` keys, per entity in insertion order.
    pub(crate) prop_keys: HashMap<u32, Vec<(String, String)>>,
    pub(crate) props: HashMap<(u32, String, String), PropMut>,
    pub(crate) new_psets: HashMap<u32, Vec<PSet>>,
    pub(crate) deleted_psets: HashSet<(u32, String)>,
    /// Owner -> (source set, defining relation; none for a direct type attachment).
    pub(crate) deleted_empty_pset_attachments: HashMap<u32, HashSet<(u32, Option<u32>)>>,
    pub(crate) empty_only_pset_deletions: HashSet<(u32, String)>,
    pub(crate) quant_keys: HashMap<u32, Vec<(String, String)>>,
    pub(crate) quants: HashMap<(u32, String, String), QuantMut>,
    pub(crate) new_qsets: HashMap<u32, Vec<QSet>>,
    pub(crate) deleted_qsets: HashSet<(u32, String)>,
    /// The quantity-set records of the file deleted before the log gave them a new name.
    pub(crate) deleted_before_rename: HashSet<(u32, u32)>,
    /// Named attribute edits, per entity in insertion order (last value wins
    /// in place, as `Map.set` on an existing key does).
    pub(crate) attributes: HashMap<u32, Vec<(String, String)>>,
    /// Entities in the order their first attribute edit arrived.
    pub(crate) attribute_order: Vec<u32>,
    pub(crate) history: Vec<Touched>,
    /// Created entities, in `newEntities` (insertion) order.
    pub(crate) new_entities: Vec<super::wire::LogNewEntity>,
    /// Restored bodies whose creation rows have yet to take effect in replay.
    pub(crate) pending_creates: HashSet<u32>,
    pub(crate) tombstones: HashSet<u32>,
    /// Positional edits per entity, slot order as `Map.set` leaves it.
    pub(crate) positional: HashMap<u32, Vec<(usize, Value)>>,
    /// `(newType, predefinedType)` per retyped entity.
    pub(crate) retypes: HashMap<u32, (String, Option<String>)>,
    /// Retyped ids in the order their first retype arrived (`Map` order).
    pub(crate) retype_order: Vec<u32>,
    /// Highest id the overlay allocated or restored (`nextAllocatedId`).
    pub(crate) next_allocated: u32,
    /// Bumped by every edit to a record itself (created, deleted, retyped,
    /// named or positional edit): what the live base reads through.
    pub(crate) entity_revision: u64,
}

impl Overlay {
    fn set_prop(&mut self, e: u32, set: &str, name: &str, m: PropMut) {
        ordered_insert(self.prop_keys.entry(e).or_default(), (set.to_string(), name.to_string()));
        self.props.insert((e, set.to_string(), name.to_string()), m);
    }

    pub(crate) fn prop_data_type(&self, e: u32, set: &str, name: &str) -> Option<&str> {
        self.props.get(&(e, set.to_string(), name.to_string())).and_then(|m| m.data_type.as_deref())
    }

    pub(crate) fn drop_prop(&mut self, e: u32, set: &str, name: &str) {
        if self.props.remove(&(e, set.to_string(), name.to_string())).is_some() {
            if let Some(keys) = self.prop_keys.get_mut(&e) {
                keys.retain(|(s, n)| !(s == set && n == name));
                if keys.is_empty() {
                    self.prop_keys.remove(&e);
                }
            }
        }
    }

    pub(crate) fn set_quant(&mut self, e: u32, set: &str, name: &str, m: QuantMut) {
        ordered_insert(self.quant_keys.entry(e).or_default(), (set.to_string(), name.to_string()));
        self.quants.insert((e, set.to_string(), name.to_string()), m);
    }

    pub(crate) fn drop_quant(&mut self, e: u32, set: &str, name: &str) {
        if self.quants.remove(&(e, set.to_string(), name.to_string())).is_some() {
            if let Some(keys) = self.quant_keys.get_mut(&e) {
                keys.retain(|(s, n)| !(s == set && n == name));
                if keys.is_empty() {
                    self.quant_keys.remove(&e);
                }
            }
        }
    }

    /// Drop all `Op::Set` quantity overrides in `set` for `e`, keeping `Op::Delete` marks.
    pub(crate) fn drop_set_quants(&mut self, e: u32, set: &str) {
        if let Some(keys) = self.quant_keys.get_mut(&e) {
            keys.retain(|(s, name)| {
                if s != set || self.quants.get(&(e, s.clone(), name.clone())).is_none_or(|m| m.op != Op::Set) {
                    return true;
                }
                self.quants.remove(&(e, s.clone(), name.clone()));
                false
            });
            if keys.is_empty() {
                self.quant_keys.remove(&e);
            }
        }
    }

    fn new_pset(&mut self, e: u32, set: &str) -> Option<&mut PSet> {
        self.new_psets.get_mut(&e)?.iter_mut().find(|p| p.name == set)
    }

    fn remove_new_pset(&mut self, e: u32, set: &str) -> Option<PSet> {
        let sets = self.new_psets.get_mut(&e)?;
        let at = sets.iter().position(|p| p.name == set)?;
        let removed = sets.remove(at);
        if sets.is_empty() {
            self.new_psets.remove(&e);
        }
        Some(removed)
    }

    pub(crate) fn remove_new_qset(&mut self, e: u32, set: &str) -> Option<QSet> {
        let sets = self.new_qsets.get_mut(&e)?;
        let at = sets.iter().position(|q| q.name == set)?;
        let removed = sets.remove(at);
        if sets.is_empty() {
            self.new_qsets.remove(&e);
        }
        Some(removed)
    }

    /// `Map.set(name, pset)` on an entity's new-set map: in place when the
    /// name is there, appended otherwise.
    fn put_new_pset(&mut self, e: u32, pset: PSet) {
        let sets = self.new_psets.entry(e).or_default();
        match sets.iter_mut().find(|p| p.name == pset.name) {
            Some(slot) => *slot = pset,
            None => sets.push(pset),
        }
    }

    pub(crate) fn put_new_qset(&mut self, e: u32, qset: QSet) {
        let sets = self.new_qsets.entry(e).or_default();
        match sets.iter_mut().find(|q| q.name == qset.name) {
            Some(slot) => *slot = qset,
            None => sets.push(qset),
        }
    }

    pub(crate) fn touch(&mut self, e: u32, set: &str, quantity: bool) {
        self.history.push(Touched { entity: e, set_name: set.to_string(), quantity });
    }

    /// Whether `set` is in `e`'s base and not masked by a `deletePropertySet`.
    fn base_has_set(&self, base: &mut BaseSets<'_, '_>, e: u32, set: &str) -> bool {
        !self.deleted_psets.contains(&(e, set.to_string())) && base.psets(self, e).iter().any(|p| p.name == set)
    }

    /// Whether `set` in `e`'s unmasked base has member `name`.
    fn base_has_property(&self, base: &mut BaseSets<'_, '_>, e: u32, set: &str, name: &str) -> bool {
        !self.deleted_psets.contains(&(e, set.to_string()))
            && base.psets(self, e).iter().any(|p| p.name == set && p.properties.iter().any(|pr| pr.name == name))
    }

    /// Whether `set` is in `e`'s quantity base and not masked by a `deleteQuantitySet` (#14918).
    pub(crate) fn base_has_qset(&self, base: &mut BaseSets<'_, '_>, e: u32, set: &str) -> bool {
        !self.deleted_qsets.contains(&(e, set.to_string())) && base.qsets(e).iter().any(|q| q.name == set)
    }

    /// Whether `set` in `e`'s unmasked quantity base has member `name`.
    pub(crate) fn base_has_quantity(&self, base: &mut BaseSets<'_, '_>, e: u32, set: &str, name: &str) -> bool {
        !self.deleted_qsets.contains(&(e, set.to_string()))
            && base.qsets(e).iter().any(|q| q.name == set && q.quantities.iter().any(|x| x.name == name))
    }

    /// `readPropertyValue(…) !== undefined`: whether the property is present
    /// (it may hold an explicit `null`: `$`, `.U.`).
    fn has_property(&self, base: &mut BaseSets<'_, '_>, e: u32, set: &str, name: &str) -> bool {
        if let Some(m) = self.props.get(&(e, set.to_string(), name.to_string())) {
            return m.op != Op::Delete;
        }
        let in_new = self.new_psets.get(&e).and_then(|s| s.iter().find(|p| p.name == set));
        in_new.is_some_and(|p| p.properties.iter().any(|pr| pr.name == name)) || self.base_has_property(base, e, set, name)
    }

    /// `refusePredefinedSet`: an edit that would land in a predefined set
    /// (`IfcDoorLiningProperties` and kin) is refused, as `predefinedSetRefusal`
    /// words it. Without `prop` any predefined namesake refuses; with it, the
    /// set `editableOwner` claims does: an ordinary namesake holding `prop`,
    /// else one holding it, else the first ordinary namesake, else the
    /// predefined one.
    fn refuse_predefined(&self, base: &mut BaseSets<'_, '_>, e: u32, set: &str, action: &str, prop: Option<&str>) -> Result<(), String> {
        let predefined: Vec<_> = base.predefined(self, e).into_iter().filter(|p| p.name == set).collect();
        if predefined.is_empty() {
            return Ok(());
        }
        let refused = match prop {
            None => true,
            Some(name) => {
                let ordinary = self.new_psets.get(&e).is_some_and(|s| s.iter().any(|p| p.name == set)) || self.base_has_set(base, e, set);
                // The unmasked base set keeps its base members for the claim.
                let held = self.has_property(base, e, set, name) || self.base_has_property(base, e, set, name);
                // An override left behind by a rename cannot own a member by itself.
                !ordinary || (!held && predefined.iter().any(|p| p.properties.iter().any(|pr| pr == name)))
            }
        };
        if refused {
            return Err(format!(
                "Cannot {action} \"{set}\": it is a predefined property set (its values are attributes of the IFC record), which is read-only."
            ));
        }
        Ok(())
    }

    /// `setProperty(entity, set, name, value, valueType, …, dataType)` as the replay calls it.
    pub(crate) fn set_property(&mut self, base: &mut BaseSets<'_, '_>, e: u32, set: &str, prop: Prop) -> Result<(), String> {
        self.refuse_predefined(base, e, set, "edit", Some(&prop.name))?;
        // A set masked by `deletePropertySet` is re-created, not edited in place.
        let in_base = self.base_has_set(base, e, set);
        let in_new = self.new_pset(e, set).is_some();
        if !in_base && !in_new {
            self.put_new_pset(e, PSet { name: set.to_string(), global_id: String::new(), properties: vec![prop.clone()] });
        } else if in_new {
            let pset = self.new_pset(e, set).expect("checked above");
            match pset.properties.iter_mut().find(|p| p.name == prop.name) {
                Some(slot) => *slot = prop.clone(),
                None => pset.properties.push(prop.clone()),
            }
        }
        self.set_prop(
            e,
            set,
            &prop.name,
            PropMut { op: Op::Set, value: prop.value, value_type: Some(prop.ty), unit: prop.unit, data_type: prop.data_type },
        );
        self.touch(e, set, false);
        Ok(())
    }

    /// `deleteProperty`.
    pub(crate) fn delete_property(&mut self, base: &mut BaseSets<'_, '_>, e: u32, set: &str, name: &str) -> Result<(), String> {
        self.refuse_predefined(base, e, set, "delete from", Some(name))?;
        if !self.has_property(base, e, set, name) {
            return Ok(());
        }
        if self.base_has_property(base, e, set, name) {
            self.set_prop(e, set, name, PropMut { op: Op::Delete, value: Value::Null, value_type: None, unit: None, data_type: None });
        } else {
            self.drop_prop(e, set, name);
        }
        let emptied = match self.new_pset(e, set) {
            Some(p) => {
                p.properties.retain(|pr| pr.name != name);
                p.properties.is_empty()
            }
            None => false,
        };
        if emptied {
            self.remove_new_pset(e, set);
        }
        self.touch(e, set, false);
        Ok(())
    }

    /// `createPropertySet`.
    pub(crate) fn create_property_set(&mut self, base: &mut BaseSets<'_, '_>, e: u32, set: &str, members: &[Value]) -> Result<(), String> {
        self.refuse_predefined(base, e, set, "replace", None)?;
        let mut properties = Vec::new();
        for m in members {
            let name = m.get("name").map(json_to_js_string).unwrap_or_else(|| "undefined".to_string());
            let value = m.get("value").cloned().unwrap_or(Value::Null);
            let ty = m.get("type").and_then(json_number).map_or(pvt::STRING, |n| n as u8);
            let unit = m.get("unit").and_then(Value::as_str).map(str::to_string);
            let data_type = m.get("dataType").and_then(Value::as_str).map(str::to_string);
            properties.push(Prop { name, ty, value, unit, data_type });
        }
        self.put_new_pset(e, PSet { name: set.to_string(), global_id: String::new(), properties: properties.clone() });
        for p in properties {
            self.set_prop(e, set, &p.name, PropMut { op: Op::Set, value: p.value, value_type: Some(p.ty), unit: p.unit, data_type: p.data_type });
        }
        self.touch(e, set, false);
        Ok(())
    }

    /// `deletePropertySet`.
    pub(crate) fn delete_property_set(&mut self, base: &mut BaseSets<'_, '_>, e: u32, set: &str) -> Result<(), String> {
        self.refuse_predefined(base, e, set, "delete", None)?;
        self.remove_new_pset(e, set);
        // Members added to a base set live only in the override maps. Remove
        // those too, before recording tombstones for the base members.
        if let Some(keys) = self.prop_keys.get_mut(&e) {
            keys.retain(|(s, name)| {
                if s != set {
                    return true;
                }
                self.props.remove(&(e, s.clone(), name.clone()));
                false
            });
            if keys.is_empty() {
                self.prop_keys.remove(&e);
            }
        }
        let empty_attachments = base.empty_source_pset_attachments(self, e, set);
        let base_sets: Vec<_> = base.psets(self, e).into_iter().filter(|pset| pset.name == set).collect();
        let name_key = (e, set.to_string());
        if !empty_attachments.is_empty() && base_sets.is_empty() {
            self.empty_only_pset_deletions.insert(name_key.clone());
        } else {
            self.empty_only_pset_deletions.remove(&name_key);
        }
        if !empty_attachments.is_empty() {
            self.deleted_empty_pset_attachments.entry(e).or_default().extend(empty_attachments);
        }
        if !base_sets.is_empty() {
            self.deleted_psets.insert(name_key);
        }
        for pset in base_sets {
            for p in pset.properties {
                self.set_prop(e, set, &p.name, PropMut { op: Op::Delete, value: Value::Null, value_type: None, unit: None, data_type: None });
            }
        }
        self.touch(e, set, false);
        Ok(())
    }

    pub(crate) fn set_attribute(&mut self, e: u32, name: &str, value: String) {
        self.entity_revision += 1;
        let attrs = self.attributes.entry(e).or_default();
        if attrs.is_empty() && !self.attribute_order.contains(&e) {
            self.attribute_order.push(e);
        }
        match attrs.iter_mut().find(|(n, _)| n == name) {
            Some(slot) => slot.1 = value,
            None => attrs.push((name.to_string(), value)),
        }
    }

    /// Fail closed on unit-bearing quantities written into a deleted set until
    /// #14673 implements quantity unit serialization (avoids silent project-unit scaling).
    pub(crate) fn reject_deleted_qset_unit(&self, e: u32, set: &str, name: &str, unit: Option<&str>) -> Result<(), String> {
        let Some(unit) = unit.map(str::trim).filter(|u| !u.is_empty()) else { return Ok(()); };
        if self.deleted_qsets.contains(&(e, set.to_string())) {
            return Err(format!("entity #{e}: quantity {set}.{name} written into a deleted set with unit {unit:?} is not supported until #14673"));
        }
        Ok(())
    }
}

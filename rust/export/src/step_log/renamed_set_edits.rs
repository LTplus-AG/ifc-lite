// SPDX-License-Identifier: MPL-2.0
//! Keeps pending property and quantity edits with their set when the set is
//! renamed through its own `Name` attribute (#15089): the port of
//! `renamed-set-edits.ts` for journal replay (Condition 2: never refuses;
//! moves non-conflicting edits and leaves conflicting ones under the old name).

use std::collections::{HashMap, HashSet};

use ifc_lite_core::slot;

use super::base::{pvt, qty, BaseSets, PSet, Prop, QSet, Quantity};
use super::overlay::{Op, Overlay};

const NAME_SLOT: usize = slot::IfcPropertySet::NAME.index();

struct LiveSet {
    id: Option<u32>,
    name: String,
    members: Vec<String>,
}

pub(crate) fn live_qset_name(o: &Overlay, set_id: u32, file_name: &str) -> String {
    if let Some((_, val)) = o.positionals(set_id).iter().find(|(slot, _)| *slot == NAME_SLOT) {
        return match val.as_str() {
            Some(s) => {
                let t = s.trim();
                let is_ref = t.strip_prefix('#').is_some_and(|r| !r.is_empty() && r.bytes().all(|b| b.is_ascii_digit()));
                let is_enum = t.len() >= 3
                    && t.starts_with('.')
                    && t.ends_with('.')
                    && t[1..t.len() - 1].bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
                if t == "$" || t == "*" || is_ref || is_enum { String::new() } else { s.to_string() }
            }
            None => String::new(),
        };
    }
    if let Some((_, val)) = o.attributes.get(&set_id).and_then(|a| a.iter().find(|(n, _)| n == "Name")) {
        return if val == "$" { String::new() } else { val.clone() };
    }
    file_name.to_string()
}

fn live_sets(o: &Overlay, base: &mut BaseSets<'_, '_>, entity: u32, quantity: bool) -> Vec<LiveSet> {
    if !quantity {
        base.psets(o, entity)
            .into_iter()
            .map(|s| LiveSet {
                id: s.source,
                name: s.name,
                members: s.properties.into_iter().map(|p| p.name).collect(),
            })
            .collect()
    } else {
        base.qsets(entity)
            .into_iter()
            .map(|s| {
                let name = s.source.map_or_else(|| s.name.clone(), |id| live_qset_name(o, id, &s.name));
                LiveSet {
                    id: s.source,
                    name,
                    members: s.quantities.into_iter().map(|q| q.name).collect(),
                }
            })
            .collect()
    }
}

pub(crate) struct PendingRenameSnapshot {
    entity: u32,
    quantity: bool,
    before_sets: Vec<LiveSet>,
    before_name: String,
}

impl Overlay {
    /// Run `edit` (a `Name` / `@2` change on `record`), moving pending edits on `record` with it.
    pub(crate) fn rename_set_edits(&mut self, base: &mut BaseSets<'_, '_>, record: u32, edit: impl FnOnce(&mut Self)) {
        let snapshots = self.snapshot_edit_owners(base, record);
        edit(self);
        if !snapshots.is_empty() {
            self.move_renamed_edits(base, record, snapshots);
        }
    }
    /// Capture owners with pending member edits on `record` before a `Name` / `@2` edit.
    pub(crate) fn snapshot_edit_owners(&self, base: &mut BaseSets<'_, '_>, record: u32) -> Vec<PendingRenameSnapshot> {
        if self.prop_keys.is_empty() && self.quant_keys.is_empty() {
            return Vec::new();
        }
        let mut out = Vec::new();
        for quantity in [false, true] {
            let mut entities: Vec<u32> = if quantity {
                self.quant_keys.keys().copied().collect()
            } else {
                self.prop_keys.keys().copied().collect()
            };
            entities.sort_unstable();
            for entity in entities {
                let before_sets = live_sets(self, base, entity, quantity);
                if let Some(before_name) = before_sets.iter().find(|s| s.id == Some(record)).map(|s| s.name.clone()) {
                    out.push(PendingRenameSnapshot { entity, quantity, before_sets, before_name });
                }
            }
        }
        out
    }

    /// Move pending member edits after `record` was renamed (non-refusing journal replay).
    pub(crate) fn move_renamed_edits(&mut self, base: &mut BaseSets<'_, '_>, record: u32, snapshots: Vec<PendingRenameSnapshot>) {
        for PendingRenameSnapshot { entity, quantity, before_sets, before_name } in snapshots {
            let after_sets = live_sets(self, base, entity, quantity);
            let Some(after_name) = after_sets.iter().find(|s| s.id == Some(record)).map(|s| s.name.clone()) else {
                continue;
            };
            if after_name == before_name || after_name.is_empty() {
                continue;
            }
            let deleted = if quantity { &self.deleted_qsets } else { &self.deleted_psets };
            if deleted.contains(&(entity, before_name.clone())) || deleted.contains(&(entity, after_name.clone())) {
                continue;
            }
            let Some(renamed_idx) = before_sets.iter().position(|s| s.id == Some(record)) else { continue };
            let pending: Vec<String> = if quantity {
                self.quant_keys.get(&entity).into_iter().flatten().filter(|(s, _)| s == &before_name).map(|(_, m)| m.clone()).collect()
            } else {
                self.prop_keys.get(&entity).into_iter().flatten().filter(|(s, _)| s == &before_name).map(|(_, m)| m.clone()).collect()
            };
            if pending.is_empty() {
                continue;
            }
            // Match `computeSetClaims`: first non-deleted set of `before_name` with the member claims it.
            let mut member_owner: HashMap<&str, usize> = HashMap::new();
            let mut first_before: Option<usize> = None;
            for (idx, set) in before_sets.iter().enumerate() {
                if set.name != before_name || deleted.contains(&(entity, set.name.clone())) {
                    continue;
                }
                first_before.get_or_insert(idx);
                for member in &set.members {
                    member_owner.entry(member.as_str()).or_insert(idx);
                }
            }
            let renamed_members: HashSet<&str> = before_sets[renamed_idx].members.iter().map(String::as_str).collect();
            let owned: Vec<String> = pending
                .into_iter()
                .filter(|m| match member_owner.get(m.as_str()) {
                    Some(&owner) => owner == renamed_idx,
                    None => renamed_members.contains(m.as_str()) || first_before == Some(renamed_idx),
                })
                .collect();
            if owned.is_empty() {
                continue;
            }

            let renamed_after_idx = after_sets.iter().position(|s| s.id == Some(record));
            let other_after: Vec<(usize, &LiveSet)> = after_sets
                .iter()
                .enumerate()
                .filter(|(_, s)| s.id != Some(record) && s.name == after_name && !deleted.contains(&(entity, s.name.clone())))
                .collect();
            let new_after_members: HashSet<String> = if quantity {
                self.new_qsets.get(&entity).and_then(|s| s.iter().find(|q| q.name == after_name))
                    .map(|q| q.quantities.iter().map(|x| x.name.clone()).collect())
                    .unwrap_or_default()
            } else {
                self.new_psets.get(&entity).and_then(|s| s.iter().find(|p| p.name == after_name))
                    .map(|p| p.properties.iter().map(|x| x.name.clone()).collect())
                    .unwrap_or_default()
            };

            let movable: Vec<String> = owned
                .into_iter()
                .filter(|m| {
                    let exists = if quantity {
                        self.quants.contains_key(&(entity, after_name.clone(), m.clone()))
                    } else {
                        self.props.contains_key(&(entity, after_name.clone(), m.clone()))
                    };
                    if exists || new_after_members.contains(m) || other_after.iter().any(|(_, s)| s.members.iter().any(|x| x == m)) {
                        return false;
                    }
                    if !renamed_members.contains(m.as_str())
                        && renamed_after_idx.is_some_and(|after_idx| other_after.iter().any(|(idx, _)| *idx < after_idx))
                    {
                        return false;
                    }
                    true
                })
                .collect();
            if movable.is_empty() {
                continue;
            }

            if quantity {
                self.apply_quant_rename_moves(base, entity, &before_name, &after_name, &movable);
            } else {
                self.apply_prop_rename_moves(base, entity, &before_name, &after_name, &movable);
            }
            self.touch(entity, &after_name, quantity);
        }
    }

    fn apply_prop_rename_moves(&mut self, base: &mut BaseSets<'_, '_>, entity: u32, before: &str, after: &str, members: &[String]) {
        let mut moved = Vec::new();
        for member in members {
            if let Some(m) = self.props.get(&(entity, before.to_string(), member.clone())).cloned() {
                self.drop_prop(entity, before, member);
                moved.push((member.clone(), m));
            }
        }
        for (member, m) in &moved {
            self.set_prop(entity, after, member, m.clone());
        }
        let emptied = match self.new_pset(entity, before) {
            Some(stale) => {
                stale.properties.retain(|p| !members.contains(&p.name));
                stale.properties.is_empty()
            }
            None => false,
        };
        if emptied {
            self.remove_new_pset(entity, before);
        }
        let raw_has_after = base.psets(self, entity).iter().any(|p| p.name == after);
        if !raw_has_after {
            let set_rows: Vec<Prop> = moved
                .into_iter()
                .filter(|(_, m)| m.op == Op::Set)
                .map(|(name, m)| Prop {
                    name,
                    ty: m.value_type.unwrap_or(pvt::STRING),
                    value: m.value,
                    unit: m.unit,
                    data_type: m.data_type,
                })
                .collect();
            if !set_rows.is_empty() {
                let mut existing = self.remove_new_pset(entity, after).unwrap_or(PSet {
                    name: after.to_string(),
                    global_id: String::new(),
                    source: None,
                    properties: Vec::new(),
                });
                for prop in set_rows {
                    match existing.properties.iter_mut().find(|p| p.name == prop.name) {
                        Some(slot) => *slot = prop,
                        None => existing.properties.push(prop),
                    }
                }
                self.put_new_pset(entity, existing);
            }
        }
    }

    fn apply_quant_rename_moves(&mut self, base: &mut BaseSets<'_, '_>, entity: u32, before: &str, after: &str, members: &[String]) {
        let mut moved = Vec::new();
        for member in members {
            if let Some(m) = self.quants.get(&(entity, before.to_string(), member.clone())).cloned() {
                self.drop_quant(entity, before, member);
                moved.push((member.clone(), m));
            }
        }
        for (member, m) in &moved {
            self.set_quant(entity, after, member, m.clone());
        }
        let emptied = match self.new_qsets.get_mut(&entity).and_then(|s| s.iter_mut().find(|q| q.name == before)) {
            Some(stale) => {
                stale.quantities.retain(|q| !members.contains(&q.name));
                stale.quantities.is_empty()
            }
            None => false,
        };
        if emptied {
            self.remove_new_qset(entity, before);
        }
        let raw_has_after = base.qsets(entity).iter().any(|q| q.name == after);
        if !raw_has_after {
            let set_rows: Vec<Quantity> = moved
                .into_iter()
                .filter(|(_, m)| m.op == Op::Set)
                .map(|(name, m)| Quantity {
                    name,
                    ty: m.quantity_type.unwrap_or(qty::COUNT),
                    value: m.value.unwrap_or(0.0),
                })
                .collect();
            if !set_rows.is_empty() {
                let mut existing = self.remove_new_qset(entity, after).unwrap_or(QSet {
                    name: after.to_string(),
                    source: None,
                    quantities: Vec::new(),
                });
                for qty in set_rows {
                    match existing.quantities.iter_mut().find(|q| q.name == qty.name) {
                        Some(slot) => *slot = qty,
                        None => existing.quantities.push(qty),
                    }
                }
                self.put_new_qset(entity, existing);
            }
        }
    }
}

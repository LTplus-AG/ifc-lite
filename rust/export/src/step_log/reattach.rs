// SPDX-License-Identifier: MPL-2.0
//! Property sets detached by name and attached again later in the log (#15365).
//!
//! `DELETE_PROPERTY_SET` names a set, not a record: it detaches every set the
//! owner has under that name at that row. A later write of the type's
//! `HasPropertySets`, of a relation's `RelatedObjects` or
//! `RelatingPropertyDefinition`, or a new relation names exact records, and
//! brings back only the attachments it lists. Twin of the replay in
//! `step-empty-source-psets.ts` and of `step-reattached-psets.ts`.

use std::collections::{HashMap, HashSet};

use ifc_lite_core::slot;

use super::attrs::attr_index;
use super::base::{definition_refs, refs, BaseSets, PSet, HAS_PROPERTIES_SLOT};
use super::collect::is_type_class;
use super::cow::is_deleted_self_set;
use super::jsval::json_to_js_string;
use super::live_members::{current_line, current_set_name};
use super::overlay::{Op, Overlay};
use super::pass::Pass;
use super::readers::has_empty_source_members;
use super::ref_lists::{list_value, named_list};
use super::relation_splits::RelationIndex;
use super::wire::{LogMutation, MutationKind, MutationLog};

const PROPERTY_RELATION: &str = "IFCRELDEFINESBYPROPERTIES";
const RELATED_OBJECTS: usize = slot::IfcRelDefinesByProperties::RELATED_OBJECTS.index();
const DEFINITION: usize = slot::IfcRelDefinesByProperties::RELATING_PROPERTY_DEFINITION.index();
const HAS_PROPERTY_SETS: usize = slot::IfcTypeObject::HAS_PROPERTY_SETS.index();

/// A set and the relation that attaches it; none for a type's own list.
pub(crate) type Attachment = (u32, Option<u32>);
/// An attachment under the Name its set has now.
type Offer = (String, u32, Option<u32>);

/// What the log's name-wide deletions and later explicit writes leave attached, by owner.
#[derive(Default)]
pub(crate) struct AttachmentEdits {
    /// Attachments to explicit empty source sets that stay deleted.
    pub(crate) deleted_empty: HashMap<u32, HashSet<Attachment>>,
    /// When an attachment was written after a deletion on its owner.
    restored_at: HashMap<(u32, Attachment), u64>,
    /// Attachments that stay deleted while a later one of their name takes edits (#15377).
    detached: HashMap<u32, HashSet<Attachment>>,
    /// When `DELETE_PROPERTY_SET` last deleted each name on an owner.
    deleted_at: HashMap<u32, HashMap<String, u64>>,
    /// Monotonic counter shared by `deleted_at` and `restored_at`.
    clock: u64,
    /// Restored body -> the `id` of the row that creates it, and whether it is a property relation.
    creations: HashMap<u32, (String, bool)>,
}

impl AttachmentEdits {
    fn tick(&mut self) -> u64 {
        self.clock += 1;
        self.clock
    }

    pub(crate) fn is_restored(&self, owner: u32, name: &str, attachment: Attachment) -> bool {
        self.restored_at
            .get(&(owner, attachment))
            .zip(self.deleted_at.get(&owner).and_then(|names| names.get(name)))
            .is_some_and(|(&attached, &deleted)| attached > deleted)
    }

    pub(crate) fn is_detached(&self, owner: u32, attachment: Attachment) -> bool {
        self.detached.get(&owner).is_some_and(|attachments| attachments.contains(&attachment))
    }
}

impl Overlay {
    /// Hold back every restored body whose creation row is known, so its
    /// relationships start affecting set ownership at that row. A body with a
    /// `creationId` takes only that row. One without (an older payload) takes
    /// the only creation row of its id, unless the row records another class.
    /// Any other body existed before the log, as `restoreNewEntity` alone
    /// leaves it.
    pub(crate) fn hold_creations(&mut self, log: &MutationLog) {
        let mut rows: HashMap<u32, Vec<&LogMutation>> = HashMap::new();
        for row in log.active_mutations().filter(|row| row.kind == MutationKind::CreateEntity) {
            rows.entry(row.entity_id).or_default().push(row);
        }
        let mut creations = HashMap::new();
        for body in &self.new_entities {
            let row = match (&body.creation_id, rows.get(&body.express_id).map(Vec::as_slice)) {
                (Some(token), Some(rows)) => rows.iter().find(|row| row.id == *token),
                (None, Some([row])) => {
                    let class = row.attribute_name.as_deref().unwrap_or(&body.entity_type);
                    class.trim().eq_ignore_ascii_case(body.entity_type.trim()).then_some(row)
                }
                _ => None,
            };
            if let Some(row) = row {
                let relation = body.entity_type.trim().eq_ignore_ascii_case(PROPERTY_RELATION);
                creations.insert(body.express_id, (row.id.clone(), relation));
            }
        }
        self.pending_creates = creations.keys().copied().collect();
        self.attachments.creations = creations;
    }

    /// `row` creates its entity here. The payload was restored earlier for
    /// references and write order. The property cache follows this visibility
    /// apart from the index of edited relations, whose records are unchanged.
    pub(crate) fn begin_creation(&mut self, base: &BaseSets<'_, '_>, row: &LogMutation) {
        let id = row.entity_id;
        let Some((creation, relation)) = self.attachments.creations.get(&id) else { return };
        let relation = *relation;
        if *creation == row.id && self.pending_creates.remove(&id) && relation && !self.attachments.deleted_at.is_empty() {
            self.restore_relation(base, id);
        }
    }

    /// `row` wrote an attribute: restore the attachments it lists. An unchanged list restores them too.
    pub(crate) fn note_attachment_write(&mut self, base: &BaseSets<'_, '_>, row: &LogMutation) {
        let id = row.entity_id;
        if self.attachments.deleted_at.is_empty() || self.pending_creates.contains(&id) {
            return;
        }
        let name = row.attribute_name.as_deref().unwrap_or("");
        let slot = match row.kind {
            MutationKind::UpdatePositionalAttribute => name.strip_prefix('@').and_then(|index| index.parse().ok()),
            // A positional edit still in place wins over the name at save time.
            MutationKind::UpdateAttribute if ["HasPropertySets", "RelatedObjects", "RelatingPropertyDefinition"].contains(&name) => {
                base.attribute_class(self, id)
                    .and_then(|(class, schema)| attr_index(&class, name, schema))
                    .filter(|slot| self.positionals(id).iter().all(|(index, _)| index != slot))
            }
            _ => None,
        };
        let Some(slot) = slot.filter(|slot| [RELATED_OBJECTS, DEFINITION, HAS_PROPERTY_SETS].contains(slot)) else { return };
        let Some((ty, attrs)) = base.live(self, id) else { return };
        // A list with an entry that is no reference restores nothing.
        let written = refs(attrs.get(slot));
        let whole_list = || self.listed(base, row, slot) == Some(written.len());
        if ty == PROPERTY_RELATION {
            if slot == DEFINITION || (slot == RELATED_OBJECTS && whole_list()) {
                self.restore_relation(base, id);
            }
        } else if slot == HAS_PROPERTY_SETS && is_type_class(&ty) && whole_list() {
            self.restore_attachments(id, None, &written);
        }
    }

    /// How many entries the list has that `row` wrote to `slot`: a positional
    /// array, or the text of a named edit (`'(#31)'`, #15337). None for a
    /// value the writer refuses, which leaves an earlier list in the slot.
    fn listed(&self, base: &BaseSets<'_, '_>, row: &LogMutation, slot: usize) -> Option<usize> {
        let value = row.new_value.as_ref()?;
        if row.kind == MutationKind::UpdatePositionalAttribute {
            return value.as_array().map(Vec::len);
        }
        let (class, schema) = base.attribute_class(self, row.entity_id)?;
        let token = named_list(&class, slot, schema, &json_to_js_string(value))?.ok()?;
        list_value(&token).as_array().map(Vec::len)
    }

    fn restore_relation(&mut self, base: &BaseSets<'_, '_>, id: u32) {
        let Some((ty, attrs)) = base.live(self, id) else { return };
        if ty != PROPERTY_RELATION {
            return;
        }
        let sets = definition_refs(attrs.get(DEFINITION));
        for owner in refs(attrs.get(RELATED_OBJECTS)) {
            self.restore_attachments(owner, Some(id), &sets);
        }
    }

    fn restore_attachments(&mut self, owner: u32, rel: Option<u32>, sets: &[u32]) {
        if !self.attachments.deleted_at.contains_key(&owner) {
            return;
        }
        for &set in sets {
            for deleted in [&mut self.attachments.deleted_empty, &mut self.attachments.detached] {
                if let Some(deleted) = deleted.get_mut(&owner) {
                    deleted.remove(&(set, rel));
                }
            }
            let at = self.attachments.tick();
            self.attachments.restored_at.insert((owner, (set, rel)), at);
        }
    }

    /// `deletePropertySet` detaches what `owner` has under `name` now, restored attachments included.
    pub(crate) fn delete_attachments(&mut self, owner: u32, name: &str, empty: Vec<Attachment>) {
        let at = self.attachments.tick();
        self.attachments.deleted_at.entry(owner).or_default().insert(name.to_string(), at);
        if !empty.is_empty() {
            self.attachments.deleted_empty.entry(owner).or_default().extend(empty);
        }
    }

    /// An edit is about to reach `owner`'s set `name`. If a set of that name was
    /// attached after the name was deleted, the edit is one of that set. The
    /// deletion then covers just the sets that were attached before it, record
    /// by record, and no longer the name (#15377, `later-sets.ts`).
    pub(crate) fn settle_restored(&mut self, base: &mut BaseSets<'_, '_>, owner: u32, name: &str) {
        let key = (owner, name.to_string());
        if !self.deleted_psets.contains(&key) {
            return;
        }
        let (later, earlier): (Vec<_>, Vec<_>) = base
            .pset_attachments(self, owner, name)
            .into_iter()
            .partition(|&attachment| self.attachments.is_restored(owner, name, attachment));
        if later.is_empty() {
            return;
        }
        self.deleted_psets.remove(&key);
        if let Some(by_name) = self.deleted_pset_records.get_mut(&owner) {
            if let Some(ids) = by_name.get_mut(name) {
                for &(set, _) in &later { ids.remove(&set); }
                if ids.is_empty() { by_name.remove(name); }
            }
            if by_name.is_empty() { self.deleted_pset_records.remove(&owner); }
        }
        self.attachments.detached.entry(owner).or_default().extend(earlier);
        // The deletion left these for the members of the sets it covers.
        let left: Vec<String> = self.prop_keys.get(&owner).into_iter().flatten()
            .filter(|(set, _)| set == name)
            .map(|(_, member)| member.clone())
            .collect();
        for member in left {
            if self.props.get(&(owner, name.to_string(), member.clone())).is_some_and(|row| row.op == Op::Delete) {
                self.drop_prop(owner, name, &member);
            }
        }
        self.entity_revision += 1;
    }

    /// At the end of the log: a set the session wrote before a set of its name
    /// was attached joins that set.
    pub(crate) fn settle_written(&mut self, base: &mut BaseSets<'_, '_>) {
        let written: Vec<(u32, String)> = self.deleted_psets.iter()
            .filter(|(owner, name)| self.new_psets.get(owner).is_some_and(|sets| sets.iter().any(|set| set.name == *name)))
            .cloned()
            .collect();
        for (owner, name) in written {
            self.settle_restored(base, owner, &name);
        }
    }
}

/// The attachments of one owner whose sets its edits reach, sorted by what becomes of them.
#[derive(Default)]
pub(crate) struct Offers {
    /// Replaced by the regenerated set of their name.
    pub(crate) sources: Vec<Offer>,
    /// Explicit empty source sets.
    empty: Vec<Offer>,
    /// Attached again after a deletion of their name.
    restored: Vec<Offer>,
    pub(crate) detached: Vec<Attachment>,
    /// Deleted sets a type drops from its own list, record by record.
    pub(crate) removed_empty_owned: HashSet<u32>,
    /// Sets that stay in a type's own list as their record says.
    pub(crate) retained_empty_owned: HashSet<u32>,
    /// Names of the sets relations attach.
    pub(crate) rel_defined: HashSet<String>,
}

impl Offers {
    /// Whether `set` stays in place via a restored attachment and is not also offered as a regeneration source.
    pub(crate) fn is_kept_restored(&self, set: u32) -> bool {
        self.restored.iter().any(|(_, id, _)| *id == set)
            && !self.sources.iter().any(|(_, id, _)| *id == set)
    }

    /// Sort the attachments of `entity`: those of `index`, then its own list `owned`.
    pub(crate) fn sort(pass: &Pass<'_, '_>, index: &RelationIndex, entity: u32, names: &[String], owned: &[u32]) -> Self {
        let mut out = Self::default();
        let edits = &pass.overlay.attachments;
        let deleted_empty = edits.deleted_empty.get(&entity);
        let empty = |line: &str| has_empty_source_members(line, "IFCPROPERTYSET", HAS_PROPERTIES_SLOT);
        let related: Vec<_> = index.attachments(entity).map(|(rel, set)| (set, Some(rel))).collect();
        let all_sets = related.iter().copied().chain(owned.iter().map(|&set| (set, None)));
        let has_pset_edits = |name: &str| {
            pass.overlay.prop_keys.get(&entity).is_some_and(|keys| keys.iter().any(|(set, _)| set == name))
                || pass.overlay.new_psets.get(&entity).is_some_and(|sets| sets.iter().any(|set| set.name == name))
        };
        let keeps_restored = |name: &str, set: u32, rel: Option<u32>| {
            edits.is_restored(entity, name, (set, rel))
                && is_deleted_self_set(pass, entity, name, None)
                && (is_deleted_self_set(pass, entity, name, Some(set)) || !has_pset_edits(name))
        };
        let mut live_named: HashSet<String> = HashSet::new();
        for (set, rel) in all_sets.clone() {
            if let Some(name) = current_set_name(pass, set)
                .filter(|n| !n.is_empty() && !pass.overlay.is_pset_deleted(entity, n, Some(set)) && !keeps_restored(n, set, rel))
            {
                live_named.insert(name);
            }
        }
        for (set, rel) in all_sets {
            if deleted_empty.is_some_and(|attachments| attachments.contains(&(set, rel))) || edits.is_detached(entity, (set, rel)) {
                out.detached.push((set, rel));
                if rel.is_none() { out.removed_empty_owned.insert(set); }
                continue;
            }
            let name = current_set_name(pass, set).filter(|n| !n.is_empty());
            let restored = name.as_deref().is_some_and(|n| edits.is_restored(entity, n, (set, rel)));
            let name_str = name.as_deref().unwrap_or("");
            if !restored
                && pass.overlay.is_pset_deleted(entity, name_str, Some(set))
                && (name.is_none() || !pass.overlay.is_pset_deleted(entity, name_str, None) || live_named.contains(name_str))
            {
                out.detached.push((set, rel));
                if rel.is_none() { out.removed_empty_owned.insert(set); }
                continue;
            }
            let Some(name) = name else { continue };
            if rel.is_some() { out.rel_defined.insert(name.clone()); }
            if !names.contains(&name) { continue; }
            if pass.src.line(set).as_deref().is_some_and(empty)
                && (!pass.overlay.has_record_edits(set) || current_line(pass, set).ok().flatten().as_deref().is_some_and(empty))
            {
                out.empty.push((name, set, rel));
            } else if keeps_restored(&name, set, rel) {
                out.restored.push((name, set, rel));
            } else {
                out.detached.push((set, rel));
                out.sources.push((name, set, rel));
            }
        }
        out
    }

    /// Decide the empty and restored sets once the sets to write are known.
    pub(crate) fn settle(&mut self, relevant: &[PSet]) {
        // A set attached again after its deletion that no edit reached stays as its record says (#15365).
        let kept = std::mem::take(&mut self.restored);
        self.retained_empty_owned.extend(kept.into_iter().filter(|(_, _, rel)| rel.is_none()).map(|(_, set, _)| set));
        let populated: HashSet<String> = self.sources.iter().map(|(name, ..)| name.clone()).collect();
        let filled: HashSet<&str> = relevant.iter().filter(|s| !s.properties.is_empty()).map(|s| s.name.as_str()).collect();
        for (name, set, rel) in std::mem::take(&mut self.empty) {
            if filled.contains(name.as_str()) && !populated.contains(&name) {
                self.detached.push((set, rel));
                self.sources.push((name, set, rel));
            } else if rel.is_none() {
                self.retained_empty_owned.insert(set);
            }
        }
    }
}

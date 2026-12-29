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
use super::jsval::{json_to_js_string, JsVal};
use super::live_members::{current_line, current_set_name, live_set_members, LiveMembers, UnwritableMembers};
use super::overlay::Overlay;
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
    /// Attachments written after a deletion of the name their set has.
    restored: HashMap<u32, HashSet<Attachment>>,
    deleted_names: HashSet<(u32, String)>,
    /// Restored body -> the `id` of the row that creates it, and whether it is a property relation.
    creations: HashMap<u32, (String, bool)>,
}

impl AttachmentEdits {
    pub(crate) fn is_restored(&self, owner: u32, attachment: Attachment) -> bool {
        self.restored.get(&owner).is_some_and(|attachments| attachments.contains(&attachment))
    }
}

/// The Name property set `set` has now.
fn live_name(base: &BaseSets<'_, '_>, o: &Overlay, set: u32) -> Option<String> {
    let (ty, attrs) = base.live(o, set)?;
    let name = attrs.get(slot::IfcPropertySet::NAME.index()).and_then(JsVal::as_str)?;
    (ty == "IFCPROPERTYSET").then(|| name.to_string())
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
        if *creation == row.id && self.pending_creates.remove(&id) && relation && !self.attachments.deleted_names.is_empty() {
            self.restore_relation(base, id);
        }
    }

    /// `row` wrote an attribute: restore the attachments it lists. An unchanged list restores them too.
    pub(crate) fn note_attachment_write(&mut self, base: &BaseSets<'_, '_>, row: &LogMutation) {
        let id = row.entity_id;
        if self.attachments.deleted_names.is_empty() || self.pending_creates.contains(&id) {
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
            self.restore_attachments(base, id, None, &written);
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
            self.restore_attachments(base, owner, Some(id), &sets);
        }
    }

    fn restore_attachments(&mut self, base: &BaseSets<'_, '_>, owner: u32, rel: Option<u32>, sets: &[u32]) {
        for &set in sets {
            if let Some(deleted) = self.attachments.deleted_empty.get_mut(&owner) {
                deleted.remove(&(set, rel));
            }
            let Some(name) = live_name(base, self, set) else { continue };
            if self.attachments.deleted_names.contains(&(owner, name)) {
                self.attachments.restored.entry(owner).or_default().insert((set, rel));
            }
        }
    }

    /// `deletePropertySet` detaches what `owner` has under `name` now, restored attachments included.
    pub(crate) fn delete_attachments(&mut self, base: &BaseSets<'_, '_>, owner: u32, name: &str, empty: Vec<Attachment>) {
        self.attachments.deleted_names.insert((owner, name.to_string()));
        if !empty.is_empty() {
            self.attachments.deleted_empty.entry(owner).or_default().extend(empty);
        }
        if let Some(mut restored) = self.attachments.restored.remove(&owner) {
            restored.retain(|&(set, _)| live_name(base, self, set).as_deref() != Some(name));
            self.attachments.restored.insert(owner, restored);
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
    /// Empty sets a type drops from its own list.
    pub(crate) removed_empty_owned: HashSet<u32>,
    /// Sets that stay in a type's own list as their record says.
    pub(crate) retained_empty_owned: HashSet<u32>,
    /// Names of the sets relations attach.
    pub(crate) rel_defined: HashSet<String>,
}

impl Offers {
    /// Sort the attachments of `entity`: those of `index`, then its own list `owned`.
    pub(crate) fn sort(pass: &Pass<'_, '_>, index: &RelationIndex, entity: u32, names: &[String], owned: &[u32]) -> Self {
        let mut out = Self::default();
        let edits = &pass.overlay.attachments;
        let deleted_empty = edits.deleted_empty.get(&entity);
        let empty = |line: &str| has_empty_source_members(line, "IFCPROPERTYSET", HAS_PROPERTIES_SLOT);
        let related = index.attachments(entity).map(|(rel, set)| (set, Some(rel)));
        for (set, rel) in related.chain(owned.iter().map(|&set| (set, None))) {
            if deleted_empty.is_some_and(|attachments| attachments.contains(&(set, rel))) {
                out.detached.push((set, rel));
                if rel.is_none() { out.removed_empty_owned.insert(set); }
                continue;
            }
            let Some(name) = current_set_name(pass, set).filter(|n| !n.is_empty()) else { continue };
            if rel.is_some() { out.rel_defined.insert(name.clone()); }
            if !names.contains(&name) { continue; }
            if pass.src.line(set).as_deref().is_some_and(empty)
                && (!pass.overlay.has_record_edits(set) || current_line(pass, set).ok().flatten().as_deref().is_some_and(empty))
            {
                out.empty.push((name, set, rel));
            } else if is_deleted_self_set(pass, entity, &name) && edits.is_restored(entity, (set, rel)) {
                out.restored.push((name, set, rel));
            } else {
                out.detached.push((set, rel));
                out.sources.push((name, set, rel));
            }
        }
        out
    }

    /// Decide the empty and restored sets once the sets to write are known.
    pub(crate) fn settle(
        &mut self,
        pass: &Pass<'_, '_>,
        base: &BaseSets<'_, '_>,
        entity: u32,
        relevant: &mut [PSet],
        live: &mut LiveMembers,
        unwritable: &mut UnwritableMembers,
    ) {
        let mut populated: HashSet<String> = self.sources.iter().map(|(name, ..)| name.clone()).collect();
        // A set attached again after its deletion stays as its record says. A
        // set the session wrote under the same name takes in the only one (#15365).
        let restored = std::mem::take(&mut self.restored);
        for offer in &restored {
            let alone = !populated.contains(&offer.0) && restored.iter().filter(|other| other.0 == offer.0).count() == 1;
            if alone && merge_restored(pass, base, entity, offer, relevant, live, unwritable) {
                populated.insert(offer.0.clone());
                self.detached.push((offer.1, offer.2));
                self.sources.push(offer.clone());
            } else if offer.2.is_none() {
                self.retained_empty_owned.insert(offer.1);
            }
        }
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

/// `mergeReattachedSet`: the session wrote a set of this name beside a
/// restored one. Give that copy the members the session did not write, and
/// list them in `live`, so one set of the name holds both. False when the
/// session wrote none.
fn merge_restored(
    pass: &Pass<'_, '_>,
    base: &BaseSets<'_, '_>,
    entity: u32,
    offer: &Offer,
    relevant: &mut [PSet],
    live: &mut LiveMembers,
    unwritable: &mut UnwritableMembers,
) -> bool {
    let (name, set, _) = offer;
    let Some(session) = relevant.iter_mut().find(|s| s.name == *name && !s.properties.is_empty()) else { return false };
    let (_, mut source, refused) = live_set_members(pass, base, entity, Vec::new(), std::slice::from_ref(offer));
    unwritable.extend(refused);
    let mut members = source.remove(name).unwrap_or_default();
    members.retain(|member| session.properties.iter().all(|p| p.name != member.name));
    let mut rows = base.member_rows(&pass.overlay, *set, &members);
    rows.append(&mut session.properties);
    session.properties = rows;
    live.insert(name.clone(), members);
    true
}

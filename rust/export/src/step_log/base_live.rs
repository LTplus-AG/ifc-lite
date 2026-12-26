// SPDX-License-Identifier: MPL-2.0
//! The viewer's property base read through the session's edits, as
//! `configureMutationView` wires it: `extractPropertiesOnDemand(store, id,
//! view, occurrenceId)`, whose records come from `effectiveMetadataRecord`
//! (`current-property-sets.ts`). A set or member renamed, re-listed, retyped,
//! created or deleted by the session is read as it now stands, at the moment a
//! replayed edit asks, so an edit addresses the set and member the viewer
//! showed (#14048).
//!
//! The predefined sets (`IfcDoorLiningProperties` and kin, whose values are
//! the record's own attributes) are read beside the ordinary ones for the edit
//! guard only (`extractPredefinedPropertySetNames`): an edit of one is refused.

use std::{borrow::Cow, collections::HashSet};

use ifc_lite_core::slot;

use super::super::attachment_ownership::MemberEdit;
use super::super::attrs::schema_names;
use super::super::counts::WriteAs;
use super::super::collect::is_type_class;
use super::super::extract::extract_entity;
use super::super::jsval::JsVal;
use super::super::overlay::Overlay;
use super::super::pass::{apply_record_edits, RecordEdits};
use super::{refs, BaseSets, Live, PSet, HAS_PROPERTIES_SLOT};

/// `PREDEFINED_PROPERTY_SET_CLASSES`.
const PREDEFINED_CLASSES: [&str; 4] =
    ["IFCDOORLININGPROPERTIES", "IFCDOORPANELPROPERTIES", "IFCWINDOWLININGPROPERTIES", "IFCWINDOWPANELPROPERTIES"];

/// The `IfcPropertySetDefinition` header a predefined set's properties follow.
const HEADER: [&str; 4] = ["GlobalId", "OwnerHistory", "Name", "Description"];

const PROPERTY_RELATION: &str = "IFCRELDEFINESBYPROPERTIES";

pub(crate) type PsetAttachment = (u32, Option<u32>);

/// A predefined property set: its Name and the attributes that hold a value
/// (`readPredefinedPropertySet`), one with none included (the guard's read).
#[derive(Debug, Clone)]
pub(crate) struct PredefinedSet {
    pub(crate) name: String,
    pub(crate) properties: Vec<String>,
}

impl BaseSets<'_, '_> {
    /// `effectiveMetadataRecord`: record `id` (UPPER class, attributes) as the
    /// view reads it now, `None` once deleted or unreadable.
    pub(crate) fn live(&self, o: &Overlay, id: u32) -> Option<(String, Vec<JsVal>)> {
        if o.tombstones.contains(&id) {
            return None;
        }
        if !o.has_record_edits(id) {
            return self.src.entity(id);
        }
        let (record_type, (line, authored)) = match o.created(id) {
            Some(e) => {
                let (line, authored) = e.authored_line(WriteAs::own(self.schema));
                (e.entity_type.to_uppercase(), (Cow::Owned(line), authored))
            }
            None => (self.src.type_of(id)?, (self.src.line(id)?, Default::default())),
        };
        let named = o.attributes.get(&id).map(Vec::as_slice).unwrap_or(&[]);
        let edits = RecordEdits { retype: o.retypes.get(&id), named, positionals: o.positionals(id), authored };
        let (text, _) = apply_record_edits(id, &line, &record_type, edits, WriteAs::own(self.schema), &|_| false, &mut Vec::new()).ok()?;
        extract_entity(&text).map(|(_, ty, attrs)| (ty, attrs))
    }

    /// `readPropertySets(store, id, view)` and the predefined sets beside them.
    pub(super) fn read_live(&mut self, o: &Overlay, id: u32) -> Live {
        let revision = o.entity_revision;
        let pending_creations = o.pending_creates.len();
        let Some((ty, attrs)) = self.live(o, id) else {
            return Live { revision, pending_creations, ..Live::default() };
        };
        let (own, relations) = self.property_set_attachments(o, id, &ty, &attrs);
        let mut related = Vec::new();
        for (set, _) in relations {
            if !related.contains(&set) {
                related.push(set);
            }
        }
        let psets = if is_type_class(&ty) { self.type_sets(o, &own, &related) } else { self.psets_from_ids(o, &related) };
        let mut predefined = Vec::new();
        for pid in own.iter().chain(related.iter().filter(|p| !own.contains(p))) {
            predefined.extend(self.predefined_set(o, *pid));
        }
        Live { revision, pending_creations, psets, predefined }
    }

    fn property_set_attachments(&mut self, o: &Overlay, id: u32, ty: &str, attrs: &[JsVal]) -> (Vec<u32>, Vec<(u32, u32)>) {
        let mut own: Vec<u32> = Vec::new();
        if is_type_class(ty) {
            for pid in refs(attrs.get(slot::IfcTypeObject::HAS_PROPERTY_SETS.index())) {
                if !own.contains(&pid) {
                    own.push(pid);
                }
            }
        }
        let mut related = Vec::new();
        for rel in self.property_relations(o, id) {
            let defs = self.live(o, rel).map(|(_, a)| refs(a.get(slot::IfcRelDefinesByProperties::RELATING_PROPERTY_DEFINITION.index())));
            related.extend(defs.unwrap_or_default().into_iter().map(|set| (set, rel)));
        }
        (own, related)
    }

    /// Attachments to explicit empty source sets at the moment a journal row deletes them.
    pub(crate) fn empty_source_pset_attachments(&mut self, o: &Overlay, owner: u32, name: &str) -> Vec<(u32, Option<u32>)> {
        let Some((ty, attrs)) = self.live(o, owner) else { return Vec::new() };
        let (own, related) = self.property_set_attachments(o, owner, &ty, &attrs);
        let occurrences = related.into_iter().map(|(set, rel)| (set, Some(rel)));
        own.into_iter().map(|set| (set, None)).chain(occurrences).filter(|&(set, _)| {
            self.src.line(set).is_some_and(|line| super::super::readers::has_empty_source_members(&line, "IFCPROPERTYSET", HAS_PROPERTIES_SLOT))
                && self.live(o, set).is_some_and(|(ty, attrs)| {
                    ty == "IFCPROPERTYSET" && attrs.get(slot::IfcPropertySet::NAME.index()).and_then(JsVal::as_str) == Some(name)
                        && matches!(attrs.get(HAS_PROPERTIES_SLOT), Some(JsVal::Arr(items)) if items.is_empty())
                })
        }).collect()
    }

    fn current_attachments(&mut self, o: &Overlay, owner: u32) -> Vec<PsetAttachment> {
        let Some((ty, attrs)) = self.live(o, owner) else { return Vec::new() };
        let (own, related) = self.property_set_attachments(o, owner, &ty, &attrs);
        own.into_iter().map(|set| (set, None))
            .chain(related.into_iter().map(|(set, rel)| (set, Some(rel))))
            .filter(|(set, _)| !o.tombstones.contains(set))
            .collect()
    }

    pub(crate) fn reconcile_attachments(&mut self, o: &mut Overlay, owner: u32) {
        if !o.attachment_ownership.contains_key(&owner) {
            return;
        }
        let edges = self.current_attachments(o, owner);
        if let Some(scopes) = o.attachment_ownership.get_mut(&owner) {
            for scope in scopes.values_mut() {
                let order = scope.reconcile(&edges);
                scope.apply_pending(&order);
            }
        }
    }

    pub(crate) fn edit_attachment_member(&mut self, o: &mut Overlay, owner: u32, set: &str, name: String, edit: MemberEdit) {
        if !o.attachment_ownership.get(&owner).is_some_and(|scopes| scopes.contains_key(set)) {
            return;
        }
        let edges = self.current_attachments(o, owner);
        if let Some(scope) = o.attachment_ownership.get_mut(&owner).and_then(|scopes| scopes.get_mut(set)) {
            let order = scope.reconcile(&edges);
            scope.edit(name, edit, &order);
        }
    }

    pub(crate) fn edited_relation_owners(&self, o: &Overlay, id: u32) -> Vec<u32> {
        if o.attachment_ownership.is_empty()
            || self.attribute_class(o, id).is_none_or(|(ty, _)| ty != PROPERTY_RELATION)
        {
            return Vec::new();
        }
        self.live(o, id).map_or_else(Vec::new, |(_, attrs)| refs(attrs.get(slot::IfcRelDefinesByProperties::RELATED_OBJECTS.index())))
    }

    pub(crate) fn restore_explicit_type_attachments(&mut self, o: &mut Overlay, owner: u32, ids: Vec<u32>) {
        if ids.is_empty() || !o.attachment_ownership.contains_key(&owner) {
            return;
        }
        if self.live(o, owner).is_some_and(|(ty, _)| is_type_class(&ty)) {
            for set in ids {
                self.restore_pset_attachment(o, owner, (set, None));
            }
            self.reconcile_attachments(o, owner);
        }
    }

    /// Use the references supplied by this write and the other effective slot.
    pub(crate) fn restore_explicit_relationship_attachments(&mut self, o: &mut Overlay, rel: u32, index: usize, ids: &[u32]) {
        if ids.is_empty() || o.attachment_ownership.is_empty() {
            return;
        }
        let Some((ty, attrs)) = self.live(o, rel) else { return };
        if ty != PROPERTY_RELATION {
            return;
        }
        let related = slot::IfcRelDefinesByProperties::RELATED_OBJECTS.index();
        let definition = slot::IfcRelDefinesByProperties::RELATING_PROPERTY_DEFINITION.index();
        let mut owners = refs(attrs.get(related));
        let mut sets = refs(attrs.get(definition));
        if index == related {
            let supplied: HashSet<_> = ids.iter().copied().collect();
            owners.retain(|owner| supplied.contains(owner));
        } else if index == definition {
            sets.retain(|set| ids.contains(set));
        }
        for owner in owners {
            for &set in &sets {
                self.restore_pset_attachment(o, owner, (set, Some(rel)));
            }
            self.reconcile_attachments(o, owner);
        }
    }

    fn restore_pset_attachment(&self, o: &mut Overlay, owner: u32, edge: PsetAttachment) {
        if !o.attachment_ownership.contains_key(&owner) {
            return;
        }
        if let Some(removed) = o.deleted_empty_pset_attachments.get_mut(&owner) {
            removed.remove(&edge);
        }
        let set = edge.0;
        let Some((ty, attrs)) = self.live(o, set) else { return };
        if ty != "IFCPROPERTYSET" || !matches!(attrs.get(HAS_PROPERTIES_SLOT), Some(JsVal::Arr(_))) {
            return;
        }
        let Some(name) = attrs.get(slot::IfcPropertySet::NAME.index()).and_then(JsVal::as_str) else { return };
        if !o.attachment_ownership.get(&owner).is_some_and(|scopes| scopes.contains_key(name)) {
            return;
        }
        let members = refs(attrs.get(HAS_PROPERTIES_SLOT)).into_iter().filter_map(|id| {
            self.live(o, id)?.1.first()?.as_str().map(str::to_owned)
        }).collect();
        if let Some(scope) = o.attachment_ownership.get_mut(&owner).and_then(|scopes| scopes.get_mut(name)) {
            scope.attach(edge, members);
        }
    }

    pub(crate) fn ownership_set_name(&self, o: &Overlay, set: u32) -> Option<String> {
        if o.attachment_ownership.is_empty() {
            return None;
        }
        let (ty, attrs) = self.live(o, set)?;
        (ty == "IFCPROPERTYSET").then_some(())?;
        attrs.get(slot::IfcPropertySet::NAME.index())?.as_str().map(str::to_owned)
    }

    pub(crate) fn rename_attachment_set(&mut self, o: &mut Overlay, set: u32, before: &str) {
        let Some(after) = self.ownership_set_name(o, set).filter(|name| name != before) else { return };
        let owners: Vec<_> = o.attachment_ownership.keys().copied().collect();
        for owner in owners {
            let scopes = &o.attachment_ownership[&owner];
            let from = scopes.get(before);
            let to = scopes.get(&after);
            // A delete binds the record even before any reattachment. Leave
            // ordinary replacements on the metadata-preserving path.
            if from.is_none() && !to.is_some_and(|scope| scope.enabled || scope.replacement.is_none()) {
                continue;
            }
            let seed = to.is_none();
            let edges = self.current_attachments(o, owner);
            if !edges.iter().any(|edge| edge.0 == set) && !from.is_some_and(|scope| scope.attached.contains_key(&set)) {
                continue;
            }
            let scopes = o.attachment_ownership.get_mut(&owner).expect("tracked owner");
            let state = scopes.get_mut(before).map(|scope| scope.attached.remove(&set));
            let to = scopes.entry(after.clone()).or_default();
            to.enabled = true;
            let untracked = state.is_none();
            if let Some(Some(attachment)) = state {
                to.attached.insert(set, attachment);
            }
            for edge in edges {
                let is_destination_sibling = seed
                    && edge.0 != set
                    && self.ownership_set_name(o, edge.0).as_deref() == Some(after.as_str());
                if (edge.0 == set && untracked) || is_destination_sibling {
                    self.restore_pset_attachment(o, owner, edge);
                }
            }
            self.reconcile_attachments(o, owner);
        }
    }

    /// `relations(…, 'IFCRELDEFINESBYPROPERTIES')`: the source relationships
    /// that named `subject`, plus every created, retyped or edited record,
    /// kept when they name it now, in file order (created last, by id).
    fn property_relations(&mut self, o: &Overlay, subject: u32) -> Vec<u32> {
        if self.edited_relations.as_ref().is_none_or(|(revision, _)| *revision != o.entity_revision) {
            let mut edited: Vec<u32> = o.new_entities.iter().map(|e| e.express_id)
                .chain(o.attributes.keys().copied())
                .chain(o.positional.keys().copied())
                .chain(o.retypes.keys().copied())
                .collect();
            edited.sort_unstable();
            edited.dedup();
            edited.retain(|&id| self.live(o, id).is_some_and(|(ty, _)| ty == PROPERTY_RELATION));
            self.edited_relations = Some((o.entity_revision, edited));
        }
        let mut candidates = self.rels_of.get(&subject).cloned().unwrap_or_default();
        for &id in self.edited_relations.as_ref().map_or(&[][..], |(_, ids)| ids) {
            if !candidates.contains(&id) {
                candidates.push(id);
            }
        }
        candidates.sort_by_key(|&id| (self.src.span(id).map_or(usize::MAX, |(start, _)| start), id));
        let related = slot::IfcRelDefinesByProperties::RELATED_OBJECTS.index();
        candidates.retain(|&id| {
            !o.pending_creates.contains(&id)
                && self.live(o, id).is_some_and(|(ty, a)| ty == PROPERTY_RELATION && refs(a.get(related)).contains(&subject))
        });
        candidates
    }

    /// `extractTypeEntityOwnProperties`: `HasPropertySets` first, then the
    /// related sets not already there by id or by `(name, globalId)` identity.
    fn type_sets(&self, o: &Overlay, own: &[u32], related: &[u32]) -> Vec<PSet> {
        let mut all = self.psets_from_ids(o, own);
        let mut seen: Vec<(String, String)> = all.iter().map(|s| (s.name.clone(), s.global_id.clone())).collect();
        let fresh: Vec<u32> = related.iter().copied().filter(|p| !own.contains(p)).collect();
        for set in self.psets_from_ids(o, &fresh) {
            if !set.name.is_empty() || !set.global_id.is_empty() {
                let key = (set.name.clone(), set.global_id.clone());
                if seen.contains(&key) {
                    continue;
                }
                seen.push(key);
            }
            all.push(set);
        }
        all
    }

    /// `extractPsetsFromIds` over the live records: an `IfcPropertySet` with
    /// at least one named member.
    pub(crate) fn psets_from_ids(&self, o: &Overlay, ids: &[u32]) -> Vec<PSet> {
        let mut out = Vec::new();
        for &pid in ids {
            let Some((ty, attrs)) = self.live(o, pid) else { continue };
            if ty != "IFCPROPERTYSET" {
                continue;
            }
            let global_id = attrs.first().and_then(JsVal::as_str).unwrap_or("").to_string();
            let name = attrs.get(slot::IfcPropertySet::NAME.index()).and_then(JsVal::as_str).unwrap_or("").to_string();
            let mut properties = Vec::new();
            if let Some(JsVal::Arr(items)) = attrs.get(HAS_PROPERTIES_SLOT) {
                let mut source_indices = None;
                for (index, item) in items.iter().enumerate() {
                    let JsVal::Num(n) = item else { continue };
                    let Some((pty, pattrs)) = self.live(o, *n as u32) else { continue };
                    let pname = pattrs.first().and_then(JsVal::as_str).unwrap_or("");
                    if !pname.is_empty() {
                        let source_index = if pty == "IFCCOMPLEXPROPERTY" && o.has_record_edits(pid) {
                            let indices = source_indices.get_or_insert_with(|| self.source_member_indices(pid));
                            indices.get(&(*n as u32)).copied().unwrap_or(usize::MAX)
                        } else {
                            index
                        };
                        properties.push(self.row(o, pid, source_index, &pty, &pattrs, pname));
                    }
                }
            }
            if !properties.is_empty() {
                out.push(PSet { name, global_id, properties });
            }
        }
        out
    }

    /// `readPredefinedPropertySet` for the guard: set `id` when it is a
    /// predefined set with a Name, with the attributes that hold a value.
    fn predefined_set(&self, o: &Overlay, id: u32) -> Option<PredefinedSet> {
        let (ty, attrs) = self.live(o, id)?;
        if !PREDEFINED_CLASSES.contains(&ty.as_str()) {
            return None;
        }
        let names = schema_names(&ty, self.schema);
        let at = |wanted: &str| names.iter().position(|n| *n == wanted).and_then(|i| attrs.get(i));
        let name = at("Name").and_then(JsVal::as_str).filter(|n| !n.is_empty())?.to_string();
        let properties = names
            .iter()
            .zip(&attrs)
            .filter(|(n, v)| !HEADER.contains(n) && **n != "ShapeAspectStyle" && is_valued(v))
            .map(|(n, _)| (*n).to_string())
            .collect();
        Some(PredefinedSet { name, properties })
    }
}

/// `namedAttributeValues`' test for a value: not `$`, not an empty string.
fn is_valued(v: &JsVal) -> bool {
    match v {
        JsVal::Null => false,
        JsVal::Str(s) => !s.is_empty(),
        _ => true,
    }
}

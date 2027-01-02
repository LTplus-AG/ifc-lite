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

use std::borrow::Cow;
use std::collections::HashSet;

use ifc_lite_core::slot;

use super::super::attrs::schema_names;
use super::super::counts::WriteAs;
use super::super::collect::is_type_class;
use super::super::extract::extract_entity;
use super::super::jsval::JsVal;
use super::super::overlay::Overlay;
use super::super::pass::{apply_record_edits, RecordEdits};
use super::{definition_refs, refs, BaseSets, Live, PSet, QSet, HAS_PROPERTIES_SLOT};

/// `PREDEFINED_PROPERTY_SET_CLASSES`.
const PREDEFINED_CLASSES: [&str; 4] =
    ["IFCDOORLININGPROPERTIES", "IFCDOORPANELPROPERTIES", "IFCWINDOWLININGPROPERTIES", "IFCWINDOWPANELPROPERTIES"];

/// The `IfcPropertySetDefinition` header a predefined set's properties follow.
const HEADER: [&str; 4] = ["GlobalId", "OwnerHistory", "Name", "Description"];

const PROPERTY_RELATION: &str = "IFCRELDEFINESBYPROPERTIES";

/// A predefined property set: its Name and the attributes that hold a value
/// (`readPredefinedPropertySet`), one with none included (the guard's read).
#[derive(Debug, Clone)]
pub(crate) struct PredefinedSet {
    pub(crate) name: String,
    pub(crate) properties: Vec<String>,
}

impl BaseSets<'_, '_> {
    /// The quantity sets whose units a replayed edit of `id` can repeat: those
    /// a type object lists in `HasPropertySets`, then those relations attach (#15104).
    pub(crate) fn unit_qsets(&mut self, o: &Overlay, id: u32) -> Vec<QSet> {
        let attached = self.qsets(id);
        if !self.src.type_of(id).is_some_and(|ty| is_type_class(&ty)) {
            return attached;
        }
        let Some((_, attrs)) = self.src.entity(id) else { return attached };
        let mut own = HashSet::new();
        let mut sets: Vec<QSet> = refs(attrs.get(slot::IfcTypeObject::HAS_PROPERTY_SETS.index()))
            .into_iter()
            .filter(|&set| own.insert(set) && self.src.type_of(set).as_deref() == Some("IFCELEMENTQUANTITY"))
            .filter_map(|set| self.read_qset_with(set, false))
            .collect();
        // A moved edit now lives under the record's current name. Keep that
        // address even after detachment so still_has_qset can reject the old
        // type and unit for a new member at that address (#15089, #15104).
        for set in &mut sets {
            let Some(source) = set.source else { continue };
            if !o.migrated_qsets.contains(&(id, source)) { continue; }
            let Some((_, attrs)) = self.live(o, source) else { continue };
            if let Some(name) = attrs.get(slot::IfcElementQuantity::NAME.index()).and_then(JsVal::as_str) {
                set.name = name.to_string();
            }
        }
        sets.extend(attached.into_iter().filter(|set| set.source.is_none_or(|id| !own.contains(&id))));
        sets
    }

    /// A second edit of a renamed type set must not create a synthetic set
    /// whose unit could outlive the attachment.
    pub(crate) fn replay_qsets(&mut self, o: &Overlay, owner: u32) -> Vec<QSet> {
        let sets = self.qsets(owner);
        if !o.migrated_qsets.is_empty() && sets.iter().any(|s| s.source.is_some_and(|id| o.migrated_qsets.contains(&(owner, id)))) {
            return self.unit_qsets(o, owner);
        }
        sets
    }

    /// Whether `owner` still has `set` under the name used for replay.
    /// Only a set its `HasPropertySets` lists in the file can be lost here: by
    /// a new name, or when neither that list nor a relationship names it now (#15104).
    pub(crate) fn still_has_qset(&mut self, o: &Overlay, owner: u32, set: &QSet) -> bool {
        let Some(id) = set.source else { return true };
        let listed = |attrs: &[JsVal]| refs(attrs.get(slot::IfcTypeObject::HAS_PROPERTY_SETS.index())).contains(&id);
        if !self.src.entity(owner).is_some_and(|(ty, attrs)| is_type_class(&ty) && listed(&attrs)) {
            return true;
        }
        let named = self.live(o, id).is_some_and(|(ty, attrs)| {
            let name = attrs.get(slot::IfcElementQuantity::NAME.index()).and_then(JsVal::as_str).unwrap_or("");
            ty == "IFCELEMENTQUANTITY" && name == set.name
        });
        if !named {
            return false;
        }
        let Some((ty, attrs)) = self.live(o, owner) else { return false };
        let (own, related) = self.property_set_attachments(o, owner, &ty, &attrs);
        own.contains(&id) || related.iter().any(|&(set, _)| set == id)
    }

    /// Live `IfcElementQuantity` record IDs currently attached to `owner` under `name`.
    pub(crate) fn live_qset_ids(&mut self, o: &Overlay, owner: u32, name: &str) -> Vec<u32> {
        let Some((ty, attrs)) = self.live(o, owner) else { return Vec::new() };
        let (own, related) = self.property_set_attachments(o, owner, &ty, &attrs);
        let mut ids = Vec::new();
        for qid in own.into_iter().chain(related.into_iter().map(|(set, _)| set)) {
            if ids.contains(&qid) { continue; }
            if self.live(o, qid).is_some_and(|(qty, qattrs)| {
                qty == "IFCELEMENTQUANTITY"
                    && qattrs.get(slot::IfcElementQuantity::NAME.index()).and_then(JsVal::as_str) == Some(name)
            }) {
                ids.push(qid);
            }
        }
        ids
    }

    /// Live property or quantity sets attached to `owner` (via `HasPropertySets` or `IfcRelDefinesByProperties`),
    /// returning `(set_id, live_name, live_member_names)` in attachment order (#15089).
    pub(crate) fn live_sets_for_rename(&mut self, o: &Overlay, owner: u32, is_qset: bool) -> Vec<(u32, String, Vec<String>)> {
        let Some((ty, attrs)) = self.live(o, owner) else { return Vec::new() };
        let (own, related) = self.property_set_attachments(o, owner, &ty, &attrs);
        let (want_ty, name_slot, list_slot) = if is_qset {
            ("IFCELEMENTQUANTITY", slot::IfcElementQuantity::NAME.index(), slot::IfcElementQuantity::QUANTITIES.index())
        } else {
            ("IFCPROPERTYSET", slot::IfcPropertySet::NAME.index(), HAS_PROPERTIES_SLOT)
        };
        let mut seen = Vec::new();
        let mut out = Vec::new();
        for sid in own.into_iter().chain(related.into_iter().map(|(set, _)| set)) {
            if seen.contains(&sid) { continue; }
            seen.push(sid);
            let Some((sty, sattrs)) = self.live(o, sid) else { continue };
            if sty != want_ty { continue; }
            let name = sattrs.get(name_slot).and_then(JsVal::as_str).unwrap_or("").to_string();
            let members = refs(sattrs.get(list_slot))
                .into_iter()
                .filter_map(|mid| self.live(o, mid)?.1.first().and_then(JsVal::as_str).filter(|n| !n.is_empty()).map(str::to_string))
                .collect();
            out.push((sid, name, members));
        }
        out
    }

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
        let (mut own, mut relations) = self.property_set_attachments(o, id, &ty, &attrs);
        own.retain(|&set| !o.attachments.is_detached(id, (set, None)));
        relations.retain(|&(set, rel)| !o.attachments.is_detached(id, (set, Some(rel))));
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
            let defs = self.live(o, rel).map(|(_, a)| definition_refs(a.get(slot::IfcRelDefinesByProperties::RELATING_PROPERTY_DEFINITION.index())));
            related.extend(defs.unwrap_or_default().into_iter().map(|set| (set, rel)));
        }
        (own, related)
    }

    /// How `owner` reaches each set `name` that shows a property.
    pub(crate) fn pset_attachments(&mut self, o: &Overlay, owner: u32, name: &str) -> Vec<(u32, Option<u32>)> {
        let Some((ty, attrs)) = self.live(o, owner) else { return Vec::new() };
        let (own, related) = self.property_set_attachments(o, owner, &ty, &attrs);
        let related = related.into_iter().map(|(set, rel)| (set, Some(rel)));
        own.into_iter().map(|set| (set, None)).chain(related)
            .filter(|&(set, _)| self.psets_from_ids(o, &[set]).iter().any(|pset| pset.name == name))
            .collect()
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
    fn psets_from_ids(&self, o: &Overlay, ids: &[u32]) -> Vec<PSet> {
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
                out.push(PSet { name, global_id, source: Some(pid), properties });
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

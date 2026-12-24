// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which elements of a file with several `IfcProject`s are written in units
//! other than the first project's (#14634).
//!
//! A merge that keeps models apart because their units differ writes one
//! `IfcProject` per unit. [`ProjectUnitMap`] says which elements belong to a
//! project whose length or angle unit is not the first one's. Every other
//! element, and every element of an ordinary file, has no entry and is read in
//! the first project's units as before.
//!
//! The owner of an object is found by the walk of `resolveOwningIfcProjectId`
//! in `packages/parser/src/owning-project.ts`: containment, then aggregation,
//! then the first object a type defines. Geometry also needs the links that
//! walk has no use for: nested parts, openings and other features, fillings,
//! and types a project declares.

use super::{ProjectUnits, UnitScales};
use crate::decoder::EntityDecoder;
use crate::parser::EntityScanner;
use crate::slot::kind::{Ref, RefList, Select};
use crate::slot::{self, AnySlot, Slot, SlotIx};
use crate::{AttributeValue, DecodedEntity, IfcType};
use rustc_hash::{FxHashMap, FxHashSet};

/// The group of the first project's units; group `n` is `groups[n - 1]`. A
/// plain number, so that every map here is one the engine already has the code
/// for.
const FIRST: u32 = 0;

/// The elements read in other units than the first project's.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ProjectUnitMap {
    /// The file's projects in file order.
    projects: Vec<u32>,
    /// The distinct scales that differ from the first project's.
    groups: Vec<UnitScales>,
    /// Object to its group, never [`FIRST`].
    members: FxHashMap<u32, u32>,
    /// Objects tied equally to two projects of different units.
    several_projects: usize,
}

impl ProjectUnitMap {
    /// The map of a file, or `None` when one pair of units holds for all of it.
    ///
    /// `project_ids` are the file's projects in file order. `decoder` has to
    /// see the complete entity index. With fewer than two projects this
    /// returns at once; the relationships are read only once the units are
    /// known to differ.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub fn resolve(content: &[u8], project_ids: &[u32], decoder: &mut EntityDecoder) -> Option<Self> {
        if project_ids.len() < 2 {
            return None;
        }
        let mut map = Self { projects: project_ids.to_vec(), ..Self::default() };
        // Project to its group.
        let mut known: FxHashMap<u32, u32> = FxHashMap::default();
        let mut first = None;
        for &project in project_ids {
            let scales = scales_beside(decoder, project, first.as_ref());
            let group = map.group_for(scales, first.get_or_insert(scales));
            known.entry(project).or_insert(group);
        }
        if map.groups.is_empty() {
            return None;
        }
        map.assign(&Links::read(content, decoder), known);
        Some(map)
    }

    /// The scales `id` is written in, when they are not the first project's.
    pub fn scales_for(&self, id: u32) -> Option<&UnitScales> {
        self.group_of(id).and_then(|group| self.groups.get(group))
    }

    /// The place of `id`'s scales in [`Self::groups`].
    pub fn group_of(&self, id: u32) -> Option<usize> {
        self.members.get(&id).map(|&group| group as usize - 1)
    }

    /// The distinct scales that differ from the first project's.
    pub fn groups(&self) -> &[UnitScales] {
        &self.groups
    }

    /// Every object with other scales than the first project's, and its group.
    pub fn members(&self) -> impl Iterator<Item = (u32, usize)> + '_ {
        self.members.iter().map(|(&id, &group)| (id, group as usize - 1))
    }

    /// Objects two relationships of the same kind tie to projects whose units
    /// differ. The first relationship in the file decides.
    pub fn in_several_projects(&self) -> usize {
        self.several_projects
    }

    /// How many of `elements` draw a shape whose context is listed by a
    /// project with other units than their own. The element's project decides.
    pub fn in_other_context(&self, elements: &[u32], decoder: &mut EntityDecoder) -> usize {
        let mut contexts: FxHashMap<u32, u32> = FxHashMap::default();
        let group_of = |id: u32| self.members.get(&id).copied().unwrap_or(FIRST);
        for &project in &self.projects {
            let Ok(record) = decoder.decode_by_id(project) else { continue };
            let group = group_of(project);
            for context in record.ref_list_at(slot::IfcProject::REPRESENTATION_CONTEXTS).unwrap_or_default() {
                contexts.entry(context).or_insert(group);
            }
        }
        elements
            .iter()
            .filter(|&&id| {
                let own = group_of(id);
                shape_contexts(id, decoder).into_iter().any(|context| {
                    let root = root_context(context, decoder);
                    contexts.get(&root).is_some_and(|&group| group != own)
                })
            })
            .count()
    }

    fn group_for(&mut self, scales: UnitScales, first: &UnitScales) -> u32 {
        if same_units(&scales, first) {
            return FIRST;
        }
        let place = self.groups.iter().position(|known| same_units(known, &scales)).unwrap_or_else(|| {
            self.groups.push(scales);
            self.groups.len() - 1
        });
        place as u32 + 1
    }

    /// Find the group of every linked object; `known` holds the projects'.
    fn assign(&mut self, links: &Links, mut known: FxHashMap<u32, u32>) {
        for &object in links.owner.keys() {
            links.group_of(object, &mut known);
        }
        let mut several: FxHashSet<u32> = FxHashSet::default();
        for &(object, rival) in &links.rivals {
            if links.group_of(object, &mut known) != links.group_of(rival, &mut known) {
                several.insert(object);
            }
        }
        self.several_projects = several.len();
        known.retain(|_, group| *group != FIRST);
        self.members = known;
    }
}

/// The scales of a project beside the `first` one, if it is a later one. A unit
/// it does not declare says nothing, so its elements keep the first project's.
fn scales_beside(decoder: &mut EntityDecoder, project: u32, first: Option<&UnitScales>) -> UnitScales {
    let units = ProjectUnits::resolve(decoder, project);
    let mut scales = units.scales();
    let Some(first) = first else { return scales };
    if !units.declares("LENGTHUNIT") {
        scales.length_unit_scale = first.length_unit_scale;
        scales.length_unit_refused = first.length_unit_refused;
    }
    if !units.declares("PLANEANGLEUNIT") {
        scales.plane_angle_to_radians = first.plane_angle_to_radians;
    }
    scales
}

fn same_units(a: &UnitScales, b: &UnitScales) -> bool {
    a.length_unit_scale.to_bits() == b.length_unit_scale.to_bits()
        && a.plane_angle_to_radians.to_bits() == b.plane_angle_to_radians.to_bits()
        && a.length_unit_refused.is_some() == b.length_unit_refused.is_some()
}

/// The contexts of the shapes a product draws.
fn shape_contexts(element: u32, decoder: &mut EntityDecoder) -> Vec<u32> {
    let shapes = decoder
        .decode_by_id(element)
        .ok()
        .and_then(|product| product.ref_at(slot::IfcProduct::REPRESENTATION))
        .and_then(|shape| decoder.decode_by_id(shape).ok())
        .and_then(|shape| shape.ref_list_at(slot::IfcProductRepresentation::REPRESENTATIONS))
        .unwrap_or_default();
    shapes
        .into_iter()
        .filter_map(|shape| decoder.decode_by_id(shape).ok()?.ref_at(slot::IfcRepresentation::CONTEXT_OF_ITEMS))
        .collect()
}

/// The context a project lists: a sub-context's parent, any other itself.
fn root_context(context: u32, decoder: &mut EntityDecoder) -> u32 {
    decoder
        .decode_by_id(context)
        .ok()
        .filter(|record| record.ifc_type == IfcType::IfcGeometricRepresentationSubContext)
        .and_then(|record| record.ref_at(slot::IfcGeometricRepresentationSubContext::PARENT_CONTEXT))
        .unwrap_or(context)
}

/// The file's ownership links.
#[derive(Default)]
struct Links {
    /// Object to its strongest link, 0 being the strongest, and the owner it
    /// names.
    owner: FxHashMap<u32, (u32, u32)>,
    /// Objects with a second, equally strong link, and its owner.
    rivals: Vec<(u32, u32)>,
}

impl Links {
    fn read(content: &[u8], decoder: &EntityDecoder) -> Self {
        let mut links = Self::default();
        let mut scanner = EntityScanner::new(content);
        while let Some((_, keyword, start, end)) = scanner.next_entity() {
            if !keyword.get(..6).is_some_and(|head| head.eq_ignore_ascii_case("IFCREL")) {
                continue;
            }
            // The strength of the link, the slot of the owner and that of the
            // objects. The walk follows an object's strongest link, and among
            // equal ones the first in the file.
            let (link, owner, objects) = match IfcType::from_str(keyword) {
                IfcType::IfcRelContainedInSpatialStructure => (
                    0,
                    one(slot::IfcRelContainedInSpatialStructure::RELATING_STRUCTURE),
                    list(slot::IfcRelContainedInSpatialStructure::RELATED_ELEMENTS),
                ),
                IfcType::IfcRelAggregates => (
                    1,
                    one(slot::IfcRelAggregates::RELATING_OBJECT),
                    list(slot::IfcRelAggregates::RELATED_OBJECTS),
                ),
                IfcType::IfcRelNests => (
                    2,
                    one(slot::IfcRelNests::RELATING_OBJECT),
                    list(slot::IfcRelNests::RELATED_OBJECTS),
                ),
                // An opening or a projection of its host.
                IfcType::IfcRelVoidsElement => (
                    3,
                    one(slot::IfcRelVoidsElement::RELATING_BUILDING_ELEMENT),
                    one(slot::IfcRelVoidsElement::RELATED_OPENING_ELEMENT),
                ),
                IfcType::IfcRelProjectsElement => (
                    3,
                    one(slot::IfcRelProjectsElement::RELATING_ELEMENT),
                    one(slot::IfcRelProjectsElement::RELATED_FEATURE_ELEMENT),
                ),
                // A door or window in its opening.
                IfcType::IfcRelFillsElement => (
                    4,
                    one(slot::IfcRelFillsElement::RELATING_OPENING_ELEMENT),
                    one(slot::IfcRelFillsElement::RELATED_BUILDING_ELEMENT),
                ),
                // The type belongs where the first object it defines belongs.
                IfcType::IfcRelDefinesByType => (
                    5,
                    list(slot::IfcRelDefinesByType::RELATED_OBJECTS),
                    one(slot::IfcRelDefinesByType::RELATING_TYPE),
                ),
                IfcType::IfcRelDeclares => (
                    6,
                    one(slot::IfcRelDeclares::RELATING_CONTEXT),
                    list(slot::IfcRelDeclares::RELATED_DEFINITIONS),
                ),
                _ => continue,
            };
            let Ok(record) = decoder.decode_at_uncached(start, end) else { continue };
            let Some(&owner) = refs(&record, owner).first() else { continue };
            for object in refs(&record, objects) {
                links.add(object, link, owner);
            }
        }
        links
    }

    fn add(&mut self, object: u32, link: u32, owner: u32) {
        match self.owner.get(&object) {
            Some(&(known, _)) if known < link => {}
            Some(&(known, first)) if known == link => {
                if first != owner {
                    self.rivals.push((object, owner));
                }
            }
            _ => {
                self.owner.insert(object, (link, owner));
            }
        }
    }

    /// The group of the project that owns `object`; [`FIRST`] also stands in
    /// for an object without an owner. Every object on the way is remembered,
    /// so the whole file costs one step per link; a loop ends the walk without
    /// an owner.
    fn group_of(&self, object: u32, known: &mut FxHashMap<u32, u32>) -> u32 {
        let mut path = Vec::new();
        let mut current = object;
        let group = loop {
            if let Some(&group) = known.get(&current) {
                break group;
            }
            // Written ahead of the answer, this also stops a loop.
            known.insert(current, FIRST);
            path.push(current);
            match self.owner.get(&current) {
                Some(&(_, owner)) => current = owner,
                None => break FIRST,
            }
        };
        if group != FIRST {
            for id in path {
                known.insert(id, group);
            }
        }
        group
    }
}

/// A slot to read references from, and whether the schema has a list there.
type RefSlot = (SlotIx<Select>, bool);

fn one(slot: Slot<Ref>) -> RefSlot {
    (slot.into_any(), false)
}

fn list(slot: Slot<RefList>) -> RefSlot {
    (slot.into_any(), true)
}

/// The references at a slot. A list where the schema has one reference is
/// malformed and gives none: any of its members would be a guess.
fn refs(record: &DecodedEntity, (slot, list): RefSlot) -> Vec<u32> {
    let value = record.attr(slot).filter(|value| list || value.as_entity_ref().is_some());
    let members = value.and_then(AttributeValue::as_ref_members).unwrap_or_default();
    members.iter().filter_map(AttributeValue::as_entity_ref).collect()
}

#[cfg(test)]
#[path = "per_project_tests.rs"]
mod tests;

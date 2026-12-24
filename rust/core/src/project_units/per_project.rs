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
//! walk has no use for: nested parts, openings and other features, coverings,
//! fillings, and types a project declares.

use super::UnitScales;
use crate::decoder::EntityDecoder;
use crate::parser::EntityScanner;
use crate::slot::kind::{Ref, RefList, Select};
use crate::slot::{self, AnySlot, Slot, SlotIx};
use crate::units::declares_unit;
use crate::{AttributeValue, DecodedEntity, IfcType};
use rustc_hash::{FxHashMap, FxHashSet};

/// The group of the first project's units; group `n` is `groups[n - 1]`. A
/// plain number, so that every map here is one the engine already has the code
/// for.
const FIRST: u32 = 0;

/// Stands for the group of a context that projects of several groups list.
const SHARED: u32 = u32::MAX;

/// The elements read in other units than the first project's.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ProjectUnitMap {
    /// The file's projects in file order.
    projects: Vec<u32>,
    /// The distinct scales that differ from the first project's.
    groups: Vec<UnitScales>,
    /// Every linked object to its group, [`FIRST`] included.
    members: FxHashMap<u32, u32>,
    /// Objects tied equally to two projects of different units.
    several_projects: usize,
}

impl ProjectUnitMap {
    /// The map of a file, or `None` when one pair of units holds for all of it.
    ///
    /// `project_ids` are the file's projects in file order; an id that is no
    /// `IFCPROJECT` record is passed over. `decoder` has to see the complete
    /// entity index. With fewer than two projects this returns at once; the
    /// relationships are read only once the units are known to differ.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub fn resolve(content: &[u8], project_ids: &[u32], decoder: &mut EntityDecoder) -> Option<Self> {
        let (mut map, known) = Self::of_projects(project_ids, decoder)?;
        map.assign(&Links::read(content, decoder), known);
        Some(map)
    }

    /// Whether [`Self::resolve`] finds a map, from the projects alone: all a
    /// caller has to know that holds only a part of the file.
    pub fn units_differ(project_ids: &[u32], decoder: &mut EntityDecoder) -> bool {
        Self::of_projects(project_ids, decoder).is_some()
    }

    /// The map before any element is known, and each project's group.
    fn of_projects(project_ids: &[u32], decoder: &mut EntityDecoder) -> Option<(Self, FxHashMap<u32, u32>)> {
        if project_ids.len() < 2 {
            return None;
        }
        let mut projects = project_ids.to_vec();
        projects.retain(|&id| decoder.record_is(id, "IFCPROJECT"));
        let mut map = Self::default();
        let mut known: FxHashMap<u32, u32> = FxHashMap::default();
        let mut first = None;
        for &project in &projects {
            let scales = scales_beside(decoder, project, first.as_ref());
            let group = map.group_for(scales, first.get_or_insert(scales));
            known.insert(project, group);
        }
        map.projects = projects;
        (!map.groups.is_empty()).then_some((map, known))
    }

    /// The scales `id` is written in, when they are not the first project's.
    pub fn scales_for(&self, id: u32) -> Option<&UnitScales> {
        self.group_of(id).and_then(|group| self.groups.get(group))
    }

    /// The place of `id`'s scales in [`Self::groups`].
    pub fn group_of(&self, id: u32) -> Option<usize> {
        self.members.get(&id).and_then(|&group| place_of(group))
    }

    /// The distinct scales that differ from the first project's.
    pub fn groups(&self) -> &[UnitScales] {
        &self.groups
    }

    /// Every object with other scales than the first project's, and its group.
    pub fn members(&self) -> impl Iterator<Item = (u32, usize)> + '_ {
        self.members.iter().filter_map(|(&id, &group)| Some((id, place_of(group)?)))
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
                contexts.entry(context).and_modify(|known| if *known != group { *known = SHARED }).or_insert(group);
            }
        }
        elements
            .iter()
            .filter(|&&id| {
                let own = group_of(id);
                shape_contexts(id, decoder).into_iter().any(|context| {
                    let root = root_context(context, decoder);
                    contexts.get(&root).is_some_and(|&group| group != own && group != SHARED)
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
        for link in &links.strongest {
            links.group_of(link.object, &mut known);
        }
        let mut several: FxHashSet<u32> = FxHashSet::default();
        for rival in &links.rivals {
            // A stronger link further down the file settles a tie above it.
            let tied = links.link_of(rival.object).is_some_and(|link| link.rank == rival.rank);
            if tied && links.group_of(rival.object, &mut known) != links.group_of(rival.owner, &mut known) {
                several.insert(rival.object);
            }
        }
        self.several_projects = several.len();
        self.members = known;
    }
}

/// The place of a group in [`ProjectUnitMap::groups`]; the first has none.
fn place_of(group: u32) -> Option<usize> {
    group.checked_sub(1).map(|place| place as usize)
}

/// The scales of a project beside the `first` one, if it is a later one. A unit
/// it does not declare says nothing, so its elements keep the first project's.
fn scales_beside(decoder: &mut EntityDecoder, project: u32, first: Option<&UnitScales>) -> UnitScales {
    let mut scales = UnitScales::resolve_complete(decoder, project);
    let Some(first) = first else { return scales };
    if !declares_unit(decoder, project, "LENGTHUNIT") {
        scales.length_unit_scale = first.length_unit_scale;
        scales.length_unit_refused = first.length_unit_refused;
    }
    if !declares_unit(decoder, project, "PLANEANGLEUNIT") {
        scales.plane_angle_to_radians = first.plane_angle_to_radians;
    }
    scales
}

fn same_units(a: &UnitScales, b: &UnitScales) -> bool {
    a.length_unit_scale.to_bits() == b.length_unit_scale.to_bits()
        && a.plane_angle_to_radians.to_bits() == b.plane_angle_to_radians.to_bits()
        && a.length_unit_refused.is_some() == b.length_unit_refused.is_some()
}

/// The contexts of the shapes a product, or a type with shapes of its own, draws.
fn shape_contexts(element: u32, decoder: &mut EntityDecoder) -> Vec<u32> {
    let Ok(record) = decoder.decode_by_id(element) else { return Vec::new() };
    let shapes: Vec<u32> = if record.ifc_type.is_subtype_of(IfcType::IfcTypeProduct) {
        let maps = record.ref_list_at(slot::IfcTypeProduct::REPRESENTATION_MAPS).unwrap_or_default();
        maps.into_iter()
            .filter_map(|map| decoder.decode_by_id(map).ok()?.ref_at(slot::IfcRepresentationMap::MAPPED_REPRESENTATION))
            .collect()
    } else {
        record
            .ref_at(slot::IfcProduct::REPRESENTATION)
            .and_then(|shape| decoder.decode_by_id(shape).ok())
            .and_then(|shape| shape.ref_list_at(slot::IfcProductRepresentation::REPRESENTATIONS))
            .unwrap_or_default()
    };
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

struct Link {
    object: u32,
    /// 0 is the strongest.
    rank: u32,
    owner: u32,
}

/// The file's ownership links.
#[derive(Default)]
struct Links {
    /// The strongest link of every object.
    strongest: Vec<Link>,
    /// Object to its place in `strongest`.
    places: FxHashMap<u32, u32>,
    /// Links as strong as the object's strongest one when they were read.
    rivals: Vec<Link>,
}

impl Links {
    fn read(content: &[u8], decoder: &EntityDecoder) -> Self {
        let mut links = Self::default();
        let mut scanner = EntityScanner::new(content);
        while let Some((_, keyword, start, end)) = scanner.next_entity() {
            if !keyword.as_bytes().get(..6).is_some_and(|head| head.eq_ignore_ascii_case(b"IFCREL")) {
                continue;
            }
            // The rank of the link, the slot of the owner and that of the
            // objects. The walk follows an object's strongest link, and among
            // equal ones the first in the file.
            let (rank, owner, objects) = match IfcType::from_str(keyword) {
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
                // An opening, a projection, a covering or a surface feature of
                // its host.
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
                IfcType::IfcRelCoversBldgElements => (
                    3,
                    one(slot::IfcRelCoversBldgElements::RELATING_BUILDING_ELEMENT),
                    list(slot::IfcRelCoversBldgElements::RELATED_COVERINGS),
                ),
                IfcType::IfcRelCoversSpaces => (
                    3,
                    one(slot::IfcRelCoversSpaces::RELATING_SPACE),
                    list(slot::IfcRelCoversSpaces::RELATED_COVERINGS),
                ),
                IfcType::IfcRelAdheresToElement => (
                    3,
                    one(slot::IfcRelAdheresToElement::RELATING_ELEMENT),
                    list(slot::IfcRelAdheresToElement::RELATED_SURFACE_FEATURES),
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
                links.add(Link { object, rank, owner });
            }
        }
        links
    }

    fn add(&mut self, link: Link) {
        let Some(&place) = self.places.get(&link.object) else {
            self.places.insert(link.object, self.strongest.len() as u32);
            self.strongest.push(link);
            return;
        };
        let known = &mut self.strongest[place as usize];
        if link.rank < known.rank {
            *known = link;
        } else if link.rank == known.rank && link.owner != known.owner {
            self.rivals.push(link);
        }
    }

    /// The strongest link of `object`.
    fn link_of(&self, object: u32) -> Option<&Link> {
        self.places.get(&object).map(|&place| &self.strongest[place as usize])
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
            match self.link_of(current) {
                Some(link) => current = link.owner,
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

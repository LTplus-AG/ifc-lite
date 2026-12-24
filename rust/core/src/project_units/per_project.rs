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
use crate::parser::{keyword_eq, EntityScanner};
use crate::{slot, DecodedEntity, IfcType};
use rustc_hash::{FxHashMap, FxHashSet};

/// How an object is tied to its owner, strongest first: the walk follows an
/// object's strongest link, and among equal ones the first in the file.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Link {
    Contained,
    Aggregated,
    Nested,
    /// An opening or projection of its host.
    Feature,
    /// A door or window in its opening.
    Filling,
    /// A type and an object it defines.
    TypeObject,
    Declared,
}

/// The elements read in other units than the first project's.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ProjectUnitMap {
    /// The file's projects in file order.
    projects: Vec<u32>,
    /// The distinct scales that differ from the first project's.
    groups: Vec<UnitScales>,
    /// Object to its place in `groups`.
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
    pub fn resolve(content: &[u8], project_ids: &[u32], decoder: &mut EntityDecoder) -> Option<Self> {
        let (&first, later) = project_ids.split_first()?;
        if later.is_empty() {
            return None;
        }
        let first_scales = ProjectUnits::resolve(decoder, first).scales();
        let mut map = Self { projects: project_ids.to_vec(), ..Self::default() };
        // Project to its group; `None` for the first project's units.
        let mut projects: FxHashMap<u32, Option<u32>> = FxHashMap::default();
        projects.insert(first, None);
        for &project in later {
            let scales = scales_beside(decoder, project, &first_scales);
            let group = (!same_units(&scales, &first_scales)).then(|| map.group_for(scales));
            projects.entry(project).or_insert(group);
        }
        if map.groups.is_empty() {
            return None;
        }
        let links = Links::read(content, decoder);
        map.assign(&links, &projects);
        Some(map)
    }

    /// The scales `id` is written in, when they are not the first project's.
    pub fn scales_for(&self, id: u32) -> Option<&UnitScales> {
        self.group_of(id).and_then(|group| self.groups.get(group))
    }

    /// The place of `id`'s scales in [`Self::groups`].
    pub fn group_of(&self, id: u32) -> Option<usize> {
        self.members.get(&id).map(|&group| group as usize)
    }

    /// The distinct scales that differ from the first project's.
    pub fn groups(&self) -> &[UnitScales] {
        &self.groups
    }

    /// Every object with other scales than the first project's, and its group.
    pub fn members(&self) -> impl Iterator<Item = (u32, usize)> + '_ {
        self.members.iter().map(|(&id, &group)| (id, group as usize))
    }

    /// Objects two relationships of the same kind tie to projects whose units
    /// differ. The first relationship in the file decides.
    pub fn in_several_projects(&self) -> usize {
        self.several_projects
    }

    /// How many of `elements` draw a shape whose context is listed by a
    /// project with other units than their own. The element's project decides.
    pub fn in_other_context(&self, elements: &[u32], decoder: &mut EntityDecoder) -> usize {
        let mut contexts: FxHashMap<u32, Option<usize>> = FxHashMap::default();
        for &project in &self.projects {
            let Ok(record) = decoder.decode_by_id(project) else { continue };
            let group = self.group_of(project);
            for context in record.ref_list_at(slot::IfcProject::REPRESENTATION_CONTEXTS).unwrap_or_default() {
                contexts.entry(context).or_insert(group);
            }
        }
        elements
            .iter()
            .filter(|&&id| {
                let own = self.group_of(id);
                shape_contexts(id, decoder).into_iter().any(|context| {
                    let root = root_context(context, decoder);
                    contexts.get(&root).is_some_and(|&group| group != own)
                })
            })
            .count()
    }

    fn group_for(&mut self, scales: UnitScales) -> u32 {
        let place = self.groups.iter().position(|known| same_units(known, &scales)).unwrap_or_else(|| {
            self.groups.push(scales);
            self.groups.len() - 1
        });
        place as u32
    }

    fn assign(&mut self, links: &Links, projects: &FxHashMap<u32, Option<u32>>) {
        // Object to the group of its owner; `None` is the first project's
        // units, which also stand in for an object without an owner.
        let mut known: FxHashMap<u32, Option<u32>> = projects.clone();
        for &object in links.owner.keys() {
            links.group_of(object, &mut known);
        }
        self.several_projects = links
            .rivals
            .iter()
            .filter(|&&(object, rival)| links.group_of(object, &mut known) != links.group_of(rival, &mut known))
            .map(|&(object, _)| object)
            .collect::<FxHashSet<u32>>()
            .len();
        self.members = known.into_iter().filter_map(|(id, group)| Some((id, group?))).collect();
    }
}

/// The scales of a later project. A unit it does not declare says nothing, so
/// its elements keep the first project's for it.
fn scales_beside(decoder: &mut EntityDecoder, project: u32, first: &UnitScales) -> UnitScales {
    let units = ProjectUnits::resolve(decoder, project);
    let mut scales = units.scales();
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
    /// Object to its strongest link and the owner it names.
    owner: FxHashMap<u32, (Link, u32)>,
    /// Objects with a second, equally strong link, and its owner.
    rivals: Vec<(u32, u32)>,
}

impl Links {
    fn read(content: &[u8], decoder: &EntityDecoder) -> Self {
        let mut links = Self::default();
        let mut scanner = EntityScanner::new(content);
        while let Some((_, kind, start, end)) = scanner.next_entity() {
            if !kind.get(..6).is_some_and(|head| head.eq_ignore_ascii_case("IFCREL")) {
                continue;
            }
            let is = |keyword| keyword_eq(kind, keyword);
            let link = if is("IFCRELCONTAINEDINSPATIALSTRUCTURE") {
                Link::Contained
            } else if is("IFCRELAGGREGATES") {
                Link::Aggregated
            } else if is("IFCRELNESTS") {
                Link::Nested
            } else if is("IFCRELVOIDSELEMENT") || is("IFCRELPROJECTSELEMENT") {
                Link::Feature
            } else if is("IFCRELFILLSELEMENT") {
                Link::Filling
            } else if is("IFCRELDEFINESBYTYPE") {
                Link::TypeObject
            } else if is("IFCRELDECLARES") {
                Link::Declared
            } else {
                continue;
            };
            if let Ok(record) = decoder.decode_at_uncached(start, end) {
                links.add(link, &record);
            }
        }
        links
    }

    fn add(&mut self, link: Link, record: &DecodedEntity) {
        let one = |id: Option<u32>| id.into_iter().collect::<Vec<u32>>();
        let (owner, objects) = match link {
            Link::Contained => (
                record.ref_at(slot::IfcRelContainedInSpatialStructure::RELATING_STRUCTURE),
                record.ref_list_at(slot::IfcRelContainedInSpatialStructure::RELATED_ELEMENTS),
            ),
            Link::Aggregated => (
                record.ref_at(slot::IfcRelAggregates::RELATING_OBJECT),
                record.ref_list_at(slot::IfcRelAggregates::RELATED_OBJECTS),
            ),
            Link::Nested => (
                record.ref_at(slot::IfcRelNests::RELATING_OBJECT),
                record.ref_list_at(slot::IfcRelNests::RELATED_OBJECTS),
            ),
            Link::Feature if record.ifc_type == IfcType::IfcRelProjectsElement => (
                record.ref_at(slot::IfcRelProjectsElement::RELATING_ELEMENT),
                Some(one(record.ref_at(slot::IfcRelProjectsElement::RELATED_FEATURE_ELEMENT))),
            ),
            Link::Feature => (
                record.ref_at(slot::IfcRelVoidsElement::RELATING_BUILDING_ELEMENT),
                Some(one(record.ref_at(slot::IfcRelVoidsElement::RELATED_OPENING_ELEMENT))),
            ),
            Link::Filling => (
                record.ref_at(slot::IfcRelFillsElement::RELATING_OPENING_ELEMENT),
                Some(one(record.ref_at(slot::IfcRelFillsElement::RELATED_BUILDING_ELEMENT))),
            ),
            // The type belongs where the first object it defines belongs.
            Link::TypeObject => (
                record
                    .ref_list_at(slot::IfcRelDefinesByType::RELATED_OBJECTS)
                    .and_then(|objects| objects.first().copied()),
                Some(one(record.ref_at(slot::IfcRelDefinesByType::RELATING_TYPE))),
            ),
            Link::Declared => (
                record.ref_at(slot::IfcRelDeclares::RELATING_CONTEXT),
                record.ref_list_at(slot::IfcRelDeclares::RELATED_DEFINITIONS),
            ),
        };
        let Some(owner) = owner else { return };
        for object in objects.unwrap_or_default() {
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
    }

    /// The group of the project that owns `object`. Every object on the way is
    /// remembered, so the whole file costs one step per link; a loop ends the
    /// walk without an owner.
    fn group_of(&self, object: u32, known: &mut FxHashMap<u32, Option<u32>>) -> Option<u32> {
        let mut path = Vec::new();
        let mut current = object;
        let group = loop {
            if let Some(&group) = known.get(&current) {
                break group;
            }
            // Written ahead of the answer, this also stops a loop.
            known.insert(current, None);
            path.push(current);
            match self.owner.get(&current) {
                Some(&(_, owner)) => current = owner,
                None => break None,
            }
        };
        if group.is_some() {
            for id in path {
                known.insert(id, group);
            }
        }
        group
    }
}

#[cfg(test)]
#[path = "per_project_tests.rs"]
mod tests;

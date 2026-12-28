// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which `IfcProject` an entity belongs to, and the unit scales of that project.
//!
//! A merged file can hold several projects, each with its own length and
//! plane-angle unit. [`UnitScales`] answers for one project; [`ProjectScopes`]
//! answers for an entity, by following the relations down from every project.
//!
//! A file whose projects all use the same units is *uniform*: no relation is
//! read, and every entity has the scales of the first project, as before.

use crate::decoder::EntityDecoder;
use crate::parser::{keyword_eq, EntityScanner};
use crate::project_units::UnitScales;
use crate::schema_gen::DecodedEntity;
use crate::IfcType;
use crate::slot;
use rustc_hash::FxHashMap;

/// The projects of one file, their unit scales, and which entities each owns.
#[derive(Debug, Clone, Default)]
pub struct ProjectScopes {
    /// Every project's scales, in file order.
    projects: Vec<UnitScales>,
    /// The unit class of each project: its place in `classes`.
    class_of_project: Vec<u32>,
    /// The distinct scales, in the order the file first declares them.
    classes: Vec<UnitScales>,
    /// The project each entity was reached from, by its place in `projects`.
    /// Empty for a uniform file.
    owners: FxHashMap<u32, u32>,
}

impl ProjectScopes {
    /// Resolve every project of the decoder's file. Needs a complete entity
    /// index; a partial one can miss the relations.
    pub fn resolve(decoder: &mut EntityDecoder) -> Self {
        let mut scopes = Self::default();
        for id in decoder.project_ids() {
            let scales = UnitScales::resolve_complete(decoder, id);
            let class = scopes.classes.iter().position(|known| same_units(known, &scales));
            scopes.class_of_project.push(class.unwrap_or(scopes.classes.len()) as u32);
            if class.is_none() {
                scopes.classes.push(scales);
            }
            scopes.projects.push(scales);
        }
        if !scopes.is_uniform() {
            scopes.owners = owners(&scopes.projects, &children(decoder));
        }
        scopes
    }

    /// Whether one set of scales holds for the whole file.
    pub fn is_uniform(&self) -> bool {
        self.classes.len() <= 1
    }

    /// Every project's scales, in file order.
    pub fn projects(&self) -> &[UnitScales] {
        &self.projects
    }

    /// The distinct scales in the file. The first project's come first.
    pub fn classes(&self) -> &[UnitScales] {
        &self.classes
    }

    /// The `IfcProject` that `entity` is reached from. `None` where no relation
    /// leads to it, and for every entity of a uniform file, whose relations are
    /// not read. An entity reached from two projects belongs to the first.
    pub fn project_of(&self, entity: u32) -> Option<u32> {
        self.projects[*self.owners.get(&entity)? as usize].project_id
    }

    /// The place in [`Self::classes`] of `entity`'s scales. An entity no project
    /// reaches has those of the first project, class 0.
    pub fn class_of(&self, entity: u32) -> u32 {
        self.owners.get(&entity).map_or(0, |&project| self.class_of_project[project as usize])
    }

    /// The scales that apply to `entity`; metres and radians without a project.
    pub fn scales_of(&self, entity: u32) -> UnitScales {
        self.classes.get(self.class_of(entity) as usize).copied().unwrap_or_default()
    }
}

/// Whether geometry in `a` and `b` is read alike. Bit equality: a scale that
/// differs at all is another unit. The refused record itself does not matter.
fn same_units(a: &UnitScales, b: &UnitScales) -> bool {
    a.length_unit_scale.to_bits() == b.length_unit_scale.to_bits()
        && a.plane_angle_to_radians.to_bits() == b.plane_angle_to_radians.to_bits()
        && a.length_unit_refused.is_some() == b.length_unit_refused.is_some()
}

/// The parent and the children one relation record names.
type Sides = (Option<u32>, Option<Vec<u32>>);

/// A relation's keyword, its type, and how to read its sides.
type Relation = (&'static str, IfcType, fn(&DecodedEntity) -> Sides);

/// The relations that hand a project down to its entities.
static RELATIONS: [Relation; 6] = [
    ("IFCRELAGGREGATES", slot::IfcRelAggregates::IFC_TYPE, |rel| {
        use slot::IfcRelAggregates as Rel;
        (rel.ref_at(Rel::RELATING_OBJECT), rel.ref_list_at(Rel::RELATED_OBJECTS))
    }),
    ("IFCRELCONTAINEDINSPATIALSTRUCTURE", slot::IfcRelContainedInSpatialStructure::IFC_TYPE, |rel| {
        use slot::IfcRelContainedInSpatialStructure as Rel;
        (rel.ref_at(Rel::RELATING_STRUCTURE), rel.ref_list_at(Rel::RELATED_ELEMENTS))
    }),
    ("IFCRELNESTS", slot::IfcRelNests::IFC_TYPE, |rel| {
        use slot::IfcRelNests as Rel;
        (rel.ref_at(Rel::RELATING_OBJECT), rel.ref_list_at(Rel::RELATED_OBJECTS))
    }),
    ("IFCRELVOIDSELEMENT", slot::IfcRelVoidsElement::IFC_TYPE, |rel| {
        use slot::IfcRelVoidsElement as Rel;
        (rel.ref_at(Rel::RELATING_BUILDING_ELEMENT), rel.ref_at(Rel::RELATED_OPENING_ELEMENT).map(|id| vec![id]))
    }),
    ("IFCRELFILLSELEMENT", slot::IfcRelFillsElement::IFC_TYPE, |rel| {
        use slot::IfcRelFillsElement as Rel;
        (rel.ref_at(Rel::RELATING_OPENING_ELEMENT), rel.ref_at(Rel::RELATED_BUILDING_ELEMENT).map(|id| vec![id]))
    }),
    ("IFCRELDECLARES", slot::IfcRelDeclares::IFC_TYPE, |rel| {
        use slot::IfcRelDeclares as Rel;
        (rel.ref_at(Rel::RELATING_CONTEXT), rel.ref_list_at(Rel::RELATED_DEFINITIONS))
    }),
];

/// Every parent's children, over all [`RELATIONS`]. A relation that does not
/// decode, or lacks a side, contributes nothing.
fn children(decoder: &mut EntityDecoder) -> FxHashMap<u32, Vec<u32>> {
    let content = decoder.content;
    let mut scanner = EntityScanner::new(content);
    let mut children: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
    while let Some((id, kind, _, _)) = scanner.next_entity() {
        let Some((_, ifc_type, sides)) = RELATIONS.iter().find(|(keyword, ..)| keyword_eq(kind, keyword)) else {
            continue;
        };
        let Ok(relation) = decoder.decode_by_id(id) else { continue };
        // The index may hold another record under a repeated id.
        if relation.ifc_type != *ifc_type {
            continue;
        }
        if let (Some(parent), Some(related)) = sides(&relation) {
            children.entry(parent).or_default().extend(related);
        }
    }
    children
}

/// Hand each project down to everything below it. Projects go in file order and
/// an entity keeps the first that reaches it, so a cycle ends and a project is
/// never taken over by another.
fn owners(projects: &[UnitScales], children: &FxHashMap<u32, Vec<u32>>) -> FxHashMap<u32, u32> {
    let ids = || projects.iter().zip(0_u32..).filter_map(|(project, place)| Some((project.project_id?, place)));
    let mut owners: FxHashMap<u32, u32> = ids().collect();
    for (id, place) in ids() {
        let mut open = vec![id];
        open.clear();
        while let Some(parent) = open.pop() {
            for &child in children.get(&parent).into_iter().flatten() {
                owners.entry(child).or_insert_with(|| {
                    open.push(child);
                    place
                });
            }
        }
    }
    owners
}

#[cfg(test)]
#[path = "project_scopes_tests.rs"]
mod tests;

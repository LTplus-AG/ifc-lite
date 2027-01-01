// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The `IfcProject` a georeference belongs to, in a file with several
//! projects (#14634), and the plane-angle unit a rigid operation of that
//! project is read in. The TS twin is `georef-owner.ts`.

use rustc_hash::FxHashSet;

use super::georef_operation::project_plane_angle_unit_to_degrees;
use crate::decoder::EntityDecoder;
use crate::generated::IfcType;
use crate::parser::{keyword_eq, EntityScanner};
use crate::project_units::{project_unit_declaration, ProjectUnits, UnitWire};
use crate::slot;

/// The project whose `RepresentationContexts` lists `context`, or the context
/// it is a sub-context of. `None` for a file with one project.
pub(super) fn context_project(decoder: &mut EntityDecoder, projects: &[u32], context: Option<u32>) -> Option<u32> {
    if projects.len() <= 1 {
        return None;
    }
    // A visited set bounds the ParentContext walk, cycles included.
    let mut chain = FxHashSet::default();
    let mut next = context;
    while let Some(id) = next.filter(|id| chain.insert(*id)) {
        next = decoder
            .decode_by_id(id)
            .ok()
            .filter(|entity| entity.ifc_type == IfcType::IfcGeometricRepresentationSubContext)
            .and_then(|entity| entity.ref_at(slot::IfcGeometricRepresentationSubContext::PARENT_CONTEXT));
    }
    projects.iter().copied().find(|&project| {
        decoder
            .decode_by_id(project)
            .ok()
            .and_then(|entity| entity.ref_list_at(slot::IfcProject::REPRESENTATION_CONTEXTS))
            .is_some_and(|contexts| contexts.iter().any(|id| chain.contains(id)))
    })
}

/// The project of the object `IfcRelDefinesByProperties` attaches property
/// set `pset` to: the object itself when it is a project, else `owner_of` it.
pub(super) fn property_set_project(
    decoder: &mut EntityDecoder,
    projects: &[u32],
    pset: u32,
    owner_of: &dyn Fn(u32) -> Option<u32>,
) -> Option<u32> {
    if projects.len() <= 1 {
        return None;
    }
    let digits = pset.to_string();
    let content = decoder.content;
    let mut scanner = EntityScanner::new(content);
    while let Some((id, keyword, start, end)) = scanner.next_entity() {
        if !keyword_eq(keyword, "IFCRELDEFINESBYPROPERTIES") || !names_reference(&content[start..end], digits.as_bytes()) {
            continue;
        }
        let Ok(rel) = decoder.decode_by_id(id) else { continue };
        // One set, or several in an IfcPropertySetDefinitionSet.
        let sets = rel.get_refs(slot::IfcRelDefinesByProperties::RELATING_PROPERTY_DEFINITION.index());
        if !sets.is_some_and(|sets| sets.contains(&pset)) {
            continue;
        }
        for object in rel.ref_list_at(slot::IfcRelDefinesByProperties::RELATED_OBJECTS).unwrap_or_default() {
            if projects.contains(&object) {
                return Some(object);
            }
            if let Some(owner) = owner_of(object) {
                return Some(owner);
            }
        }
    }
    None
}

/// Whether `bytes` name `#digits` as a whole reference, leading zeros
/// included (`#000123` is 123, `#00` is 0).
fn names_reference(bytes: &[u8], digits: &[u8]) -> bool {
    bytes.split(|byte| *byte == b'#').skip(1).any(|rest| {
        let zeros = rest.windows(2).take_while(|pair| pair[0] == b'0' && pair[1].is_ascii_digit()).count();
        rest[zeros..].strip_prefix(digits).is_some_and(|after| !after.first().is_some_and(u8::is_ascii_digit))
    })
}

/// Whether property sets `a` and `b` belong to projects in the same length
/// unit, so the numbers of one can complete the other's: their offsets and
/// Scale are in the unit of their own project.
pub(super) fn sets_share_length_unit(
    decoder: &mut EntityDecoder,
    projects: &[u32],
    [a, b]: [u32; 2],
    owner_of: &dyn Fn(u32) -> Option<u32>,
) -> bool {
    let Some(&first) = projects.first().filter(|_| projects.len() > 1) else { return true };
    let [a, b] = [a, b].map(|set| property_set_project(decoder, projects, set, owner_of).unwrap_or(first));
    if a == b {
        return true;
    }
    let file = ProjectUnits::resolve(decoder, first).length_unit();
    let [a, b] = [a, b].map(|project| ProjectUnits::resolve(decoder, project).length_unit_or_inherit(file));
    a.unusable_factor.is_none() && b.unusable_factor.is_none() && (a.scale - b.scale).abs() <= 1e-9 * a.scale.max(b.scale)
}

/// Degrees per plane-angle unit for a rigid operation of `owner`: in the
/// owner's own unit when it declares one, else in the first project's, the
/// rule the owner's objects follow. The flag says that a later owner's unit
/// cannot be read, so nothing may be placed: a reference to no record in its
/// assignment may be that unit, and radians would be a guess.
pub(super) fn owner_plane_angle_to_degrees(decoder: &mut EntityDecoder, first: Option<u32>, owner: Option<u32>) -> (Option<f64>, bool) {
    let owner = owner.filter(|owner| Some(*owner) != first);
    let declared = owner.and_then(|owner| project_unit_declaration(decoder, owner, "PLANEANGLEUNIT"));
    if declared.is_none() {
        return (project_plane_angle_unit_to_degrees(decoder, first), false);
    }
    let degrees = project_plane_angle_unit_to_degrees(decoder, owner).filter(|_| !matches!(declared, Some(UnitWire::Unreadable { .. })));
    (degrees, degrees.is_none())
}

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
use crate::project_units::ProjectUnits;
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
    let token = format!("#{pset}");
    let content = decoder.content;
    let mut scanner = EntityScanner::new(content);
    while let Some((id, keyword, start, end)) = scanner.next_entity() {
        if !keyword_eq(keyword, "IFCRELDEFINESBYPROPERTIES") || !names_reference(&content[start..end], token.as_bytes()) {
            continue;
        }
        let Ok(rel) = decoder.decode_by_id(id) else { continue };
        if rel.get_ref(slot::IfcRelDefinesByProperties::RELATING_PROPERTY_DEFINITION.index()) != Some(pset) {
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

/// Whether `bytes` name `token` (`#id`) as a whole reference.
fn names_reference(bytes: &[u8], token: &[u8]) -> bool {
    bytes.windows(token.len()).enumerate().any(|(at, window)| {
        window == token && !bytes.get(at + token.len()).is_some_and(u8::is_ascii_digit)
    })
}

/// The project whose plane-angle unit a rigid operation of `owner` is read
/// in: the owner's own when it declares one (readable or not), else the first
/// project's, the rule the owner's objects follow.
pub(super) fn plane_angle_project(decoder: &mut EntityDecoder, first: Option<u32>, owner: Option<u32>) -> Option<u32> {
    let Some(owner) = owner.filter(|owner| Some(*owner) != first) else { return first };
    let declares = ProjectUnits::resolve(decoder, owner).resolved_for_unit_type("PLANEANGLEUNIT").is_some()
        || project_plane_angle_unit_to_degrees(decoder, Some(owner)).is_none();
    if declares { Some(owner) } else { first }
}

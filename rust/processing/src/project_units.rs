// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The projects a scan passes, and the units of a file whose projects differ in
//! them (#14634). Native and browser scans note projects through here.

use crate::types::mesh::MeshData;
use ifc_lite_core::{EntityDecoder, ProjectUnitMap};

/// Note one `IFCPROJECT` of a scan in file order.
pub fn note_project(id: u32, first: &mut Option<u32>, later: &mut Vec<u32>) {
    if first.is_none() {
        *first = Some(id);
    } else {
        later.push(id);
    }
}

/// The units of a file whose projects differ in them (#14634). `None` without
/// any work when the scan noted one project, as in every ordinary file.
/// `decoder` has to see the complete index.
pub fn units_per_project(
    content: &[u8],
    first: Option<u32>,
    later: &[u32],
    decoder: &mut EntityDecoder,
) -> Option<ProjectUnitMap> {
    if later.is_empty() {
        return None;
    }
    let projects: Vec<u32> = first.into_iter().chain(later.iter().copied()).collect();
    ProjectUnitMap::resolve(content, &projects, decoder)
}

/// [`units_per_project`] for a caller without a scan: it finds the projects
/// itself, which reads the whole file once.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub fn units_of_file(content: &[u8], decoder: &mut EntityDecoder) -> Option<ProjectUnitMap> {
    ProjectUnitMap::resolve(content, &ifc_lite_core::find_project_ids(content), decoder)
}

/// Tell the shapes of a unit group from the first project's (#14634). A mapped
/// shape is identified by its `IfcRepresentationMap` alone, a number below
/// 2^32, but elements of two projects draw one map at two sizes. The group goes
/// above that number. A direct solid's identity (bit 127) is a hash of its
/// finished mesh and already tells the sizes apart.
pub fn separate_shapes<'m>(meshes: impl Iterator<Item = &'m mut MeshData>, group: usize) {
    for shape in meshes.filter_map(|mesh| mesh.instance.as_mut()) {
        if u32::try_from(shape.rep_identity).is_ok() {
            shape.rep_identity |= (group as u128 + 1) << 32;
        }
    }
}

/// What a log says about the units of `elements`, a line each: what the file
/// leaves open, and later projects whose length unit geometry refuses
/// (#14634). Empty when every element has one usable answer.
pub fn notes(units: &ProjectUnitMap, elements: &[u32], decoder: &mut EntityDecoder) -> Vec<String> {
    let mut notes = Vec::new();
    let several = units.in_several_projects();
    let other_context = units.in_other_context(elements, decoder);
    if several + other_context > 0 {
        notes.push(format!(
            "This file has projects in different units. {several} objects belong to more than one of them \
             (the first link in the file decides); {other_context} elements draw a shape listed by another \
             project (the element's own project decides)."
        ));
    }
    for (group, scales) in units.groups().iter().enumerate() {
        if let Some(factor) = scales.length_unit_refused {
            let refused = elements.iter().filter(|&&id| units.group_of(id) == Some(group)).count();
            notes.push(format!(
                "A later project of this file has an unusable length unit (factor #{factor}), so {refused} of its \
                 elements are not drawn."
            ));
        }
    }
    notes
}

#[cfg(test)]
#[path = "project_units_tests.rs"]
mod tests;

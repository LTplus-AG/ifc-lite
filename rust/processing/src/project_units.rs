// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The projects a scan passes, and the units of a file whose projects differ in
//! them (#14634). Native and browser scans note projects through here.

use crate::types::mesh::MeshData;
use crate::MeshFrame;
pub use ifc_lite_core::ProjectUnitMap;
use ifc_lite_core::{EntityDecoder, EntityIndex};
use ifc_lite_geometry::GeometryRouter;
use std::sync::Arc;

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

/// [`units_of_file`] for a caller that holds an index of the file and no decoder.
pub fn units_of_indexed_file(content: &[u8], index: &Arc<EntityIndex>) -> Option<ProjectUnitMap> {
    units_of_file(content, &mut EntityDecoder::with_arc_index(content, Arc::clone(index)))
}

/// Metres per length unit of each object, for the data path: a unit geometry
/// refuses keeps its value here (#7678).
#[derive(Clone, Copy)]
pub(crate) struct LengthScales<'u> {
    /// The first project's.
    pub(crate) first: f64,
    /// Set where the file's projects differ in their units (#14634).
    pub(crate) projects: Option<&'u ProjectUnitMap>,
}

impl LengthScales<'_> {
    pub(crate) fn of(&self, id: u32) -> f64 {
        self.projects.and_then(|projects| projects.scales_for(id)).map_or(self.first, |scales| scales.length_unit_scale)
    }
}

/// [`MeshFrame::for_overlay`] for a reader that has the units of the file's
/// projects: they vote in their own, as in the pre-pass (#14634).
pub fn overlay_frame(
    router: &GeometryRouter,
    content: &[u8],
    units: Option<&ProjectUnitMap>,
    decoder: &mut EntityDecoder,
) -> MeshFrame {
    MeshFrame::select(None, router.detect_rtc_offset_for_projects(content, units, decoder))
}

/// Set in the identity of a direct solid, a hash of its finished mesh, which
/// already tells two sizes apart.
const DIRECT_SOLID: u128 = 1 << 127;
/// Where the identity of a mapped shape names the unit group. The id of its
/// `IfcRepresentationMap` fills the lowest 32 bits, and the 32 above it are
/// left to what else tells copies of one map apart, such as their side (#14582).
const GROUP_SHIFT: u32 = 64;

/// Tell the shapes of a unit group from the first project's (#14634): elements
/// of two projects draw one `IfcRepresentationMap` at two sizes.
pub fn separate_shapes<'m>(meshes: impl Iterator<Item = &'m mut MeshData>, group: usize) {
    for shape in meshes.filter_map(|mesh| mesh.instance.as_mut()) {
        if shape.rep_identity & DIRECT_SOLID == 0 {
            shape.rep_identity |= (group as u128 + 1) << GROUP_SHIFT;
        }
    }
}

/// What a log says about the units of `elements`, a line each: what the file
/// leaves open, and later projects whose length unit geometry refuses
/// (#14634). Empty when every element has one usable answer. A reader that draws
/// nothing passes no elements.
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
            if refused == 0 {
                continue;
            }
            notes.push(format!(
                "A later project of this file has an unusable length unit (factor #{factor}), so {refused} of its \
                 elements are not drawn."
            ));
        }
    }
    notes
}

/// Log [`notes`]. In the browser the bindings do it, on the console.
pub(crate) fn warn(units: &ProjectUnitMap, elements: &[u32], decoder: &mut EntityDecoder) {
    if cfg!(target_arch = "wasm32") {
        return;
    }
    for note in notes(units, elements, decoder) {
        tracing::warn!(target: "ifc_lite_processing::project_units", "{note}");
    }
}

#[cfg(test)]
#[path = "project_units_tests.rs"]
pub(crate) mod tests;

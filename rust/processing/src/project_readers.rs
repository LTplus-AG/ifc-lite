// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Geometry readers for files whose projects use different units (#14634).
//! `ifc-lite-geometry` reads one set of units per call; which project owns an
//! element is known here, so these are the entry points for a whole file.

use crate::project_units::{ProjectOwners, ProjectUnitPlan};
use crate::unit_routers::with_project_routers;
use ifc_lite_core::{build_entity_index, EntityDecoder, UnitScales};
use ifc_lite_geometry::{
    AlignmentAxis, AlignmentSamplingOptions, AlignmentSamplingReport, ExtractedProfile,
    SkippedProfile,
};

/// [`ifc_lite_geometry::extract_profiles`], each element in the units of its own project.
pub fn extract_profiles(content: &[u8], model_index: u32) -> Vec<ExtractedProfile> {
    extract_profiles_with_diagnostics(content, model_index).0
}

/// [`ifc_lite_geometry::extract_profiles_with_diagnostics`], each element in
/// the units of its own project. Elements of a project whose length unit
/// cannot be used give no profile, as they give no mesh.
pub fn extract_profiles_with_diagnostics(
    content: &[u8],
    model_index: u32,
) -> (Vec<ExtractedProfile>, Vec<SkippedProfile>) {
    let mut decoder = EntityDecoder::with_index(content, build_entity_index(content));
    with_project_routers(content, &mut decoder, |routers, decoder| {
        ifc_lite_geometry::extract_profiles_by_project(
            content,
            model_index,
            decoder,
            &mut |id, decoder| routers.of(id, decoder),
        )
    })
}

/// [`ifc_lite_geometry::sample_alignment_axes`], each alignment in the units
/// of its own project.
pub fn sample_alignment_axes(
    content: &[u8],
    options: AlignmentSamplingOptions,
) -> ifc_lite_geometry::Result<AlignmentSamplingReport> {
    ifc_lite_geometry::sample_alignment_axes_by_project(content, options, &|ids, decoder| {
        alignment_units(content, ids, decoder)
    })
}

/// [`ifc_lite_geometry::AlignmentAxis::from_content`], read in the units of the
/// project that owns the alignment.
pub fn alignment_axis(content: &[u8], express_id: u32) -> ifc_lite_geometry::Result<AlignmentAxis> {
    AlignmentAxis::from_content_by_project(content, express_id, &|ids, decoder| {
        alignment_units(content, ids, decoder)
    })
}

fn alignment_units(
    content: &[u8],
    ids: &[u32],
    decoder: &mut EntityDecoder,
) -> Option<Vec<UnitScales>> {
    let owners = ProjectOwners::resolve(content, decoder);
    if owners.projects().len() <= 1 {
        return None;
    }
    let first = crate::prepass::resolve_unit_scales(content, None, decoder);
    let units = ProjectUnitPlan::from_decoder(content, &first, decoder);
    // Projects of equal scale share one entry in the plan, but each states its unit itself.
    let own = |&id| UnitScales { project_id: owners.of(id), ..*units.scales_for(id) };
    Some(ids.iter().map(own).collect())
}

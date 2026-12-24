// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Source admission for planar boundaries.

use super::analytic_plan::PlanarPlan;
use super::plan::FaceGeometry;
use crate::{Result, TessellationQuality};
use ifc_lite_core::{DecodedEntity, EntityDecoder};

/// Read a planar or boundary-represented face's loops.
///
/// Per IFC 4.3 `IfcAdvancedFace`, `Bounds` is a list of `IfcFaceBound` —
/// at most one is `IfcFaceOuterBound` (the outer ring), the rest are holes.
/// The previous implementation triangulated each bound as an independent
/// polygon and concatenated, which meant a face with one outer + one hole
/// emitted a solid outer quad PLUS a reversed-winding solid quad over the
/// hole — exactly coplanar, opposite normals, overlapping in the hole's
/// footprint. With the renderer running `cullMode: 'none'` ("IFC winding
/// order varies", `packages/renderer/src/pipeline.ts`), that pair surfaced
/// as a Z-fight on the door panel's glass cutout (issue #674 follow-up).
///
/// The plan shares `triangulate_planar_face` with the FacetedBrep path: the
/// outer (or first) bound and the hole bounds are projected on one basis and
/// triangulated once.
pub(super) fn lower_planar(face: &DecodedEntity, decoder: &mut EntityDecoder,
    quality: TessellationQuality, rtc_file_units: Option<(f64, f64, f64)>) -> Result<FaceGeometry> {
    let mut plans = planar_plans(face, decoder, quality, rtc_file_units)?;
    // One region is the face as before; several are the disjoint outer bounds of one face (#9945).
    Ok(match plans.len() {
        0 => FaceGeometry::Empty,
        1 => FaceGeometry::Planar(plans.remove(0)),
        _ => FaceGeometry::PlanarRegions(plans),
    })
}

/// A planar face as one plan per region ([`super::bounds::face_regions`]); regions with no outer ring are dropped.
fn planar_plans(face: &DecodedEntity, decoder: &mut EntityDecoder, quality: TessellationQuality,
    rtc_file_units: Option<(f64, f64, f64)>) -> Result<Vec<PlanarPlan>> {
    let rtc = rtc_file_units.unwrap_or((0.0, 0.0, 0.0));
    Ok(super::bounds::face_regions(face, decoder, quality)?
        .into_iter()
        .filter_map(|bounds| bounds.outer.map(|outer| PlanarPlan { outer, hole_points: bounds.holes, rtc }))
        .collect())
}

/// A planar face as one plan per region, an empty plan for a region with no outer ring.
pub(super) fn lower_planar_regions(face: &DecodedEntity, decoder: &mut EntityDecoder,
    quality: TessellationQuality, rtc_file_units: Option<(f64, f64, f64)>) -> Result<Vec<FaceGeometry>> {
    Ok(planar_plans(face, decoder, quality, rtc_file_units)?.into_iter().map(FaceGeometry::Planar).collect())
}

#[cfg(test)]
pub(super) fn process_planar_face_rebased(face: &DecodedEntity, decoder: &mut EntityDecoder,
    quality: TessellationQuality, rtc_file_units: Option<(f64, f64, f64)>) -> Result<(Vec<f32>, Vec<u32>)> {
    lower_planar(face, decoder, quality, rtc_file_units)?.evaluate()
}

#[cfg(test)]
pub(crate) fn process_bspline_face(bspline: &DecodedEntity, decoder: &mut EntityDecoder,
    weights: Option<&[Vec<f64>]>, quality: TessellationQuality, rtc: (f64, f64, f64)) -> Result<(Vec<f32>, Vec<u32>)> {
    super::bspline_plan::lower_bspline(bspline, decoder, weights.map(<[Vec<f64>]>::to_vec), quality, rtc)?.evaluate()
}

#[cfg(test)]
#[path = "surfaces_tests.rs"]
mod tests;
